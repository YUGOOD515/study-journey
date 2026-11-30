// 学旅「导入教务数据」书签脚本。
// 同学自己登录教务系统（jwxt.zuel.edu.cn）后，在教务页面上点书签：脚本以同学自己的身份、只读地打开
// 培养方案、成绩、学业完成情况、课表、学籍几页，把表格变成行，用 postMessage 交给学旅的 /import 页。
// 学旅拿不到账号、密码或 cookie；这里也不做任何业务判断（都在 web/src/domain/jwxt.ts 和 program.ts）。
// 学旅页面生成书签时（web/src/import/bookmarklet.ts）会去掉整行注释、填入 __STUDY_JOURNEY_ORIGIN__；书签最后调用 sjRun()。
// 读到的数据只交给同学自己浏览器里的学旅页面，存进 IndexedDB，不经过学旅的服务器。
// 不要调用教务系统里任何会写数据的地址（比如学业完成情况页的「确认」xxwcqkQr.do）。

function sjText(el) {
  return (el ? el.textContent : "").replace(/\s+/g, " ").trim();
}

function sjRows(table) {
  return table ? Array.from(table.rows, (r) => Array.from(r.cells, sjText)) : [];
}

function sjFindTable(doc, test) {
  return Array.from(doc.querySelectorAll("table")).find((t) => !t.querySelector("table") && test(sjRows(t)));
}

// docs: {program, grades, completion, timetable, student}，每个都是解析好的 Document
function sjExtract(docs) {
  // 培养方案执行表：分组行「01通识教育必修 (应修 32 / 已修 31)」+ 每门课
  const groups = [];
  const courses = [];
  let group = null;
  sjRows(docs.program.querySelector("#mxh")).slice(2).forEach((cells) => {
    if (!cells.length || cells[0] === "小计" || cells[0] === "合计") return;
    const m = cells[0].match(/^(\d+)(.+?)\s*\(应修\s*([\d.]+)\s*\/\s*已修\s*([\d.]+)\)/);
    if (m) {
      group = m[1];
      groups.push({ no: m[1], name: m[2].trim(), required: +m[3], earned: +m[4] });
      cells = cells.slice(1);
    }
    if (cells.length < 8) return;
    // 选课组, 课程编号, 课程名称, 完成情况, 课程性质, 课程属性, 学分, 8 个学时, 开设学期
    courses.push({ code: cells[1], name: cells[2], group, done: cells[3], nature: cells[4], attr: cells[5], credits: cells[6], term: cells[cells.length - 1] });
  });

  // 全部成绩：按表头取列
  const g = sjRows(docs.grades.querySelector("#dataList"));
  const head = g[0] || [];
  const col = (row, name) => row[head.indexOf(name)] || "";
  const grades = g.slice(1).filter((r) => r.length >= head.length && col(r, "课程编号")).map((r) => ({
    code: col(r, "课程编号"), name: col(r, "课程名称"), semester: col(r, "开课学期"), seq: col(r, "课序号"),
    score: col(r, "成绩"), flag: col(r, "成绩标识"), credits: col(r, "学分"), exam: col(r, "考试性质"),
    attr: col(r, "课程属性"), type: col(r, "通选课类别"),
  }));

  // 学业完成情况：一张按课程属性分段的课程表（「修读中」= 本学期在修）
  const completion = [];
  let attr = "";
  sjRows(sjFindTable(docs.completion, (rows) => rows[0] && rows[0].includes("课程编号") && rows[0].includes("总成绩")))
    .slice(1).forEach((r) => {
      if (r.length === 1) attr = r[0];
      else if (r.length >= 5 && r[0]) completion.push({ code: r[0], name: r[1], credits: r[2], attr, score: r[4] });
    });

  // 本学期课表：课序号
  const sel = docs.timetable.querySelector("#xnxq01id option[selected]") || docs.timetable.querySelector("#xnxq01id option:checked");
  const sections = [];
  ["#dataTables", "#dataTables2"].forEach((id) => {
    const rows = sjRows(docs.timetable.querySelector(id));
    const h = rows[1] || [];
    rows.slice(2).forEach((r) => {
      const code = r[h.indexOf("课程编号")];
      if (code) sections.push({ code, name: r[h.indexOf("课程名称")] || "", seq: r[h.indexOf("课序号")] || "" });
    });
  });

  // 学籍卡片：只要年级（学号前 4 位）、专业、班级；学号、姓名等不带走
  const info = {};
  docs.student.querySelectorAll("#xjkpTable td").forEach((td) => {
    const m = sjText(td).match(/^(专业|班级|学号)：(.+)$/);
    if (m) info[m[1]] = m[2];
  });
  const year = parseInt((info["学号"] || "").slice(0, 4), 10);

  return {
    v: 1,
    student: { enrollment_year: Number.isFinite(year) ? year : null, major: info["专业"] || "", class: info["班级"] || "" },
    semester: sel ? sel.value : "",
    program: { groups, courses },
    grades, completion, sections,
  };
}

function sjRun() {
  const ORIGIN = "__STUDY_JOURNEY_ORIGIN__";
  if (location.hostname !== "jwxt.zuel.edu.cn") {
    alert("学旅：请先打开并登录教务系统（jwxt.zuel.edu.cn），再在教务页面上点这个书签。");
    return;
  }
  // 窗口要在点击的当下打开，否则会被浏览器当成弹窗拦截
  const win = window.open(ORIGIN + "/import?from=jwxt", "study-journey-import");
  if (!win) {
    alert("学旅：浏览器拦截了新窗口。请允许教务网站弹出窗口，再点一次书签。");
    return;
  }
  const tip = document.createElement("div");
  tip.style.cssText = "position:fixed;z-index:2147483647;right:20px;bottom:20px;max-width:320px;padding:12px 16px;border-radius:8px;background:#1f2933;color:#fff;font:14px/1.5 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25)";
  tip.textContent = "学旅：正在读取培养方案、成绩和课表…";
  document.body.appendChild(tip);

  let message = null;
  let ready = false;
  let sent = false;
  const send = () => {
    if (!message || !ready || sent) return;
    sent = true;
    win.postMessage(message, ORIGIN);
    tip.textContent = message.type === "sj-jwxt" ? "学旅：已发送，请到学旅窗口确认导入。" : "学旅：" + message.message;
    setTimeout(() => tip.remove(), 6000);
  };
  window.addEventListener("message", (e) => {
    if (e.origin === ORIGIN && e.source === win && e.data && e.data.type === "sj-ready") {
      ready = true;
      send();
    }
  });

  const page = async (path, form) => {
    const r = await fetch("/jsxsd" + path, form
      ? { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form }
      : { credentials: "include" });
    const doc = new DOMParser().parseFromString(await r.text(), "text/html");
    if (!r.ok || doc.querySelector("#loginForm, #userAccount")) throw new Error("login");
    return doc;
  };
  Promise.all([
    page("/pyfa/topyfamx"),
    page("/kscj/cjcx_list", "kksj=&kcxz=&kcmc=&xsfs=all"),
    page("/xxwcqk/xxwcqkOnkcxz.do?ndzydm=&jx0301zxjhid=&resource=gotoXxwcqkqr"),
    page("/xskb/xskb_list.do"),
    page("/grxx/xsxx"),
  ]).then(([program, grades, completion, timetable, student]) => {
    message = { type: "sj-jwxt", payload: sjExtract({ program, grades, completion, timetable, student }) };
  }).catch((err) => {
    message = { type: "sj-jwxt-error", message: err && err.message === "login"
      ? "教务系统登录已过期，请重新登录教务系统后再点一次书签。"
      : "读取教务数据失败，请稍后再试。（" + (err && err.message) + "）" };
  }).finally(send);
}
