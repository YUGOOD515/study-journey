// 站内问卷：打开 / 提交 / 轻提示。后端接口见 models/feedback.py（POST /feedback）。
(() => {
  const dialog = document.getElementById("feedback-dialog");
  const form = document.getElementById("feedback-form");
  const nudge = document.getElementById("feedback-nudge");
  if (!dialog || !form) return;

  const KEY_DONE = "sj-feedback-done";   // 提交过
  const KEY_SEEN = "sj-feedback-seen";   // 打开过问卷（顶栏小点消失）
  const KEY_NUDGED = "sj-feedback-nudged"; // 轻提示出现过
  const KEY_CLIENT = "sj-client-id";
  const NUDGE_AFTER_MS = 120_000;        // 在页面上停留 2 分钟后提示

  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  const clientId = () => {
    let id = get(KEY_CLIENT);
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(16).slice(2);
      set(KEY_CLIENT, id);
    }
    return id;
  };

  const entries = () => document.querySelectorAll(".fb-entry");
  const syncEntry = () => entries().forEach((btn) => {
    btn.toggleAttribute("data-fresh", !get(KEY_SEEN) && !get(KEY_DONE));
    btn.toggleAttribute("data-done", !!get(KEY_DONE));
    const hint = btn.querySelector(".fb-entry-hint");
    if (hint && get(KEY_DONE)) hint.textContent = "再说两句";
  });

  const body = form.querySelector("[data-feedback-body]");
  const done = form.querySelector("[data-feedback-done]");
  const errorBox = form.querySelector("[data-feedback-error]");
  const submitBtn = form.querySelector("[data-feedback-submit]");

  const showError = (message, field) => {
    form.querySelectorAll("[data-invalid]").forEach((el) => el.removeAttribute("data-invalid"));
    errorBox.textContent = message || "";
    errorBox.classList.toggle("hidden", !message);
    if (!field) return;
    const q = form.querySelector(`[data-q="${field}"]`);
    if (!q) return;
    q.setAttribute("data-invalid", "");
    q.scrollIntoView({ block: "center", behavior: "smooth" });
    q.querySelector("input, textarea")?.focus({ preventScroll: true });
  };

  const open = () => {
    hideNudge();
    set(KEY_SEEN, "1");
    syncEntry();
    if (done.hidden === false) { done.hidden = true; body.hidden = false; } // 再次打开：回到问卷
    showError("");
    dialog.showModal();
  };
  const close = () => dialog.close();

  function hideNudge() {
    if (nudge && !nudge.hidden) { nudge.hidden = true; set(KEY_NUDGED, "1"); }
  }
  function maybeNudge() {
    if (!nudge || get(KEY_DONE) || get(KEY_NUDGED) || dialog.open) return;
    nudge.hidden = false;
    set(KEY_NUDGED, "1");
  }

  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-feedback-open]")) { e.preventDefault(); open(); return; }
    if (e.target.closest("[data-feedback-close]")) { close(); return; }
    if (e.target.closest("[data-nudge-dismiss]")) hideNudge();
  });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) close(); }); // 点遮罩关闭

  const radio = (name) => form.querySelector(`[name="${name}"]:checked`)?.value ?? null;
  const text = (name) => form.elements[name]?.value.trim() ?? "";

  form.addEventListener("change", (e) => {
    const q = e.target.closest("[data-q]");
    if (q?.hasAttribute("data-invalid")) { q.removeAttribute("data-invalid"); errorBox.classList.add("hidden"); }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    // 必填项先在前端拦一下，省一次往返；最终以后端校验为准
    if (!radio("grade")) return showError("请选择年级", "grade");
    if (!radio("rating")) return showError("请给一个 1–5 的评分", "rating");
    if (!radio("would_use")) return showError("请选择会不会再用", "would_use");

    const payload = {
      grade: radio("grade"),
      major: text("major"),
      rating: Number(radio("rating")),
      useful: [...form.querySelectorAll('[name="useful"]:checked')].map((el) => el.value),
      would_use: radio("would_use"),
      confusing: text("confusing"),
      wish: text("wish"),
      contact: text("contact"),
      website: form.elements.website.value,
      page: location.pathname + location.search,
      client_id: clientId(),
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "提交中…";
    try {
      const res = await fetch(form.dataset.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        set(KEY_DONE, new Date().toISOString());
        syncEntry();
        form.reset();
        showError("");
        body.hidden = true;
        done.hidden = false;
      } else {
        showError(data.error || "提交失败了，请稍后再试", data.field);
      }
    } catch {
      showError("网络好像断了，请检查后再提交（填的内容还在）");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "提交反馈";
    }
  });

  // 轻提示：第一次退出编辑模式时，或者在页面上待满 2 分钟
  const root = document.documentElement;
  let wasEditing = root.dataset.editing === "true";
  new MutationObserver(() => {
    const editing = root.dataset.editing === "true";
    if (wasEditing && !editing) setTimeout(maybeNudge, 600);
    wasEditing = editing;
  }).observe(root, { attributes: true, attributeFilter: ["data-editing"] });
  setTimeout(maybeNudge, NUDGE_AFTER_MS);

  syncEntry();
})();
