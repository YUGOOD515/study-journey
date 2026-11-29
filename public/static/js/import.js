// 导入页：接收书签脚本从教务页面发来的数据（postMessage，只认 jwxt.zuel.edu.cn），发给服务器预览，确认后写入。
// 数据只在内存里，不进地址栏、不进本地存储。
(() => {
  const root = document.querySelector("[data-import]");
  if (!root) return;
  const JWXT = root.dataset.jwxtOrigin;
  const status = root.querySelector("[data-import-status]");
  const result = root.querySelector("[data-import-result]");
  const steps = root.querySelector("[data-import-steps]");
  let payload = null;

  // 在学旅页面上点这个按钮没用（它只能在教务页面上运行），提示一下怎么用
  root.querySelector("[data-bookmarklet]")?.addEventListener("click", (e) => {
    e.preventDefault();
    alert("请把这个按钮拖到浏览器的书签栏，然后在教务系统的页面上点它。");
  });

  const show = (html) => {
    status.classList.add("hidden");
    result.innerHTML = html;
  };
  const error = (message) => {
    const p = document.createElement("p");
    p.textContent = message;
    show(`<section class="mt-8 rounded-lg border border-danger/30 bg-surface p-5 text-sm text-danger" role="alert"></section>`);
    result.firstElementChild.append(p);
  };

  async function preview() {
    const r = await fetch(root.dataset.previewUrl, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    show(await r.text());
    if (r.ok) steps.classList.add("hidden");
  }

  result.addEventListener("click", async (e) => {
    const button = e.target.closest("[data-import-apply]");
    if (!button || !payload) return;
    button.disabled = true;
    const r = await fetch(root.dataset.applyUrl, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.redirect) location.assign(data.redirect);
    else { button.disabled = false; error(data.error || "导入失败，请稍后再试。"); }
  });

  // 只有从教务页面点书签打开时（有 opener）才等数据
  if (!window.opener || !new URLSearchParams(location.search).has("from")) return;
  status.classList.remove("hidden");
  window.addEventListener("message", (e) => {
    if (e.origin !== JWXT || e.source !== window.opener || !e.data) return;
    if (e.data.type === "sj-jwxt" && !payload) {
      payload = e.data.payload;
      preview().catch(() => error("连接学旅失败，请稍后再试。"));
    } else if (e.data.type === "sj-jwxt-error") {
      error(String(e.data.message || "读取教务数据失败。"));
    }
  });
  // 告诉教务页面「我准备好了」；它读完数据就发过来。多发几次，防止对方还没开始监听
  let tries = 0;
  const ping = setInterval(() => {
    if (payload || ++tries > 120) {
      clearInterval(ping);
      if (!payload && !result.innerHTML) error("没有收到教务系统的数据。请回到教务页面，确认已经登录后再点一次书签。");
      return;
    }
    try { window.opener.postMessage({ type: "sj-ready" }, JWXT); } catch { /* opener 已关闭 */ }
  }, 500);
})();
