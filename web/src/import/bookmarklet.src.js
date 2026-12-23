// 学旅「导入教务数据」书签脚本。
// 同学自己登录教务系统（jwxt.zuel.edu.cn）后，在教务页面上点书签：脚本以同学自己的身份、只读地打开
// 培养方案、成绩、学业完成情况、课表（本学期 + 之前每个学期 + 下学期）、学籍几页，把表格变成行，用 postMessage 交给学旅的导入页。
// 教务标签是从学旅「去教务系统登录」打开的，就直接交回原来的学旅标签，然后关掉教务标签；否则新开一个学旅导入页（见 sjConnect）。
// 消息：书签发 sj-hello / sj-start / sj-jwxt / sj-jwxt-error，学旅回 sj-ready；bv 是书签版本（旧书签没有）。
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

// 按表头取列；学校页面改版时表头写法可能不同，所以每列给几个候选名
function sjCol(head, row, names) {
  for (const name of names) {
    const i = head.indexOf(name);
    if (i >= 0) return row[i] || "";
  }
  return "";
}

// 课表页（xskb_list.do）下方的课程清单：#dataTables2 有上课时间，#dataTables 是无课表课程；第二行是表头
function sjSections(doc) {
  const sections = [];
  ["#dataTables", "#dataTables2"].forEach((id) => {
    const rows = sjRows(doc.querySelector(id));
    const h = rows[1] || [];
    rows.slice(2).forEach((r) => {
      const code = sjCol(h, r, ["课程编号", "课程号"]);
      if (code) sections.push({ code, name: sjCol(h, r, ["课程名称"]), seq: sjCol(h, r, ["课序号"]), attr: sjCol(h, r, ["课程属性"]) });
    });
  });
  return sections;
}

// 课表页学期下拉框里选中的学期，例如 2026-2027-1
function sjSemester(doc) {
  const sel = doc.querySelector("#xnxq01id option[selected]") || doc.querySelector("#xnxq01id option:checked");
  return sel ? sel.value : "";
}

// 评教没完成时，教务系统的成绩页、学业完成情况页只返回一句 alert（HTTP 200，也没有登录表单），表格是空的
function sjBlocked(html) {
  return /alert\(\s*['"][^'"]*评教[^'"]*['"]\s*\)/.test(html);
}

// docs: {program, grades, completion, timetable, student}，每个都是解析好的 Document（被评教拦截的带 sjBlocked 标记）
// history: 其他学期（之前每个学期和下学期）的课表 [{semester, codes, courses}]，用来确定成绩单上没有的课是哪个学期上的
function sjExtract(docs, history) {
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

  // 同一页下方的培养方案原文：「培养环节与学分安排」表（各类必修 / 选修学分、总学分）和「全程教学计划表」（通识选修的各个板块）。
  // 上面的执行表只列有具体课程的分组，通识选修、素质教育选修这类要求只有原文里有。原样交出单元格，怎么读在 program.ts。
  const plan = { summary: [], schedule: [] };
  docs.program.querySelectorAll("table").forEach((t) => {
    if (t.querySelector("table")) return;
    const rows = sjRows(t);
    const head = (rows[0] || []).join(" ");
    if (head.includes("课程类别") && head.includes("类型")) plan.summary = rows;
    else if (head.includes("课程号") && head.includes("先修条件")) plan.schedule.push(...rows.slice(1));
  });

  // 全部成绩：按表头取列。表格一般是 #dataList；找不到时找表头里同时有「课程编号」和「成绩」的表
  const CODE = ["课程编号", "课程号", "课程代码"];
  const gradeTable = docs.grades.querySelector("#dataList") || sjFindTable(docs.grades, (rows) =>
    rows[0] && rows[0].some((h) => CODE.includes(h)) && rows[0].some((h) => h.includes("成绩")));
  const g = sjRows(gradeTable);
  const head = g[0] || [];
  const col = (row, names) => sjCol(head, row, names);
  const grades = g.slice(1).filter((r) => col(r, CODE)).map((r) => ({
    code: col(r, CODE), name: col(r, ["课程名称"]), semester: col(r, ["开课学期", "学年学期", "学期"]),
    seq: col(r, ["课序号"]), score: col(r, ["成绩", "总成绩", "总评成绩"]), flag: col(r, ["成绩标识"]),
    credits: col(r, ["学分"]), exam: col(r, ["考试性质"]), attr: col(r, ["课程属性"]), type: col(r, ["通选课类别"]),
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
  const sections = sjSections(docs.timetable);

  // 学籍卡片：只要年级（学号前 4 位）、专业、班级；学号、姓名等不带走
  const info = {};
  docs.student.querySelectorAll("#xjkpTable td").forEach((td) => {
    const m = sjText(td).match(/^(专业|班级)：(.+)$/);
    if (m) info[m[1]] = m[2];
  });
  const year = sjYear(docs.student);

  return {
    v: 1,
    student: { enrollment_year: Number.isFinite(year) ? year : null, major: info["专业"] || "", class: info["班级"] || "" },
    semester: sjSemester(docs.timetable),
    program: { groups, courses, plan },
    grades, completion, sections, history,
    blocked: ["grades", "completion"].filter((k) => docs[k].sjBlocked),
  };
}

// 入学年份 = 学号前 4 位
function sjYear(studentDoc) {
  let year = NaN;
  studentDoc.querySelectorAll("#xjkpTable td").forEach((td) => {
    const m = sjText(td).match(/^学号：(\d{4})/);
    if (m) year = +m[1];
  });
  return Number.isFinite(year) ? year : null;
}

// 除了课表页默认显示的学期，还要读哪些学期：入学以后、默认学期之前的每个学期，再加后面一个学期（下学期课表可能已经公布，
// 但教务还没切过去）。取自课表页的学期下拉框（2024-2025-1 这样的值）
function sjOtherSemesters(timetable, year) {
  const current = sjSemester(timetable);
  const all = Array.from(timetable.querySelectorAll("#xnxq01id option"), (o) => o.value)
    .filter((v, i, list) => /^\d{4}-\d{4}-[12]$/.test(v) && list.indexOf(v) === i && +v.slice(0, 4) >= year)
    .sort();
  return all.filter((v) => v < current).concat(all.filter((v) => v > current).slice(0, 1));
}

// 教务页面右下角的悬浮框。action: {label, run} 时带一个按钮（比如「打开学旅」，需要同学再点一下，浏览器才不会拦截新窗口）
function sjTip(text, action) {
  let box = document.getElementById("sj-tip");
  if (!box) {
    box = document.createElement("div");
    box.id = "sj-tip";
    box.setAttribute("role", "status");
    box.style.cssText = "position:fixed;z-index:2147483647;right:20px;bottom:20px;display:flex;align-items:center;gap:12px;max-width:360px;padding:12px 12px 12px 16px;border-radius:10px;background:#1f2933;color:#fff;font:14px/1.5 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25)";
    document.body.appendChild(box);
  }
  box.textContent = "";
  const msg = document.createElement("span");
  msg.textContent = "学旅：" + text;
  msg.style.flex = "1";
  box.appendChild(msg);
  const button = (label, onClick, primary) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = "flex:none;border:0;border-radius:6px;padding:4px 10px;cursor:pointer;font:inherit;" + (primary ? "background:#fff;color:#1f2933;font-weight:600" : "background:transparent;color:#cbd2d9");
    b.onclick = onClick;
    box.appendChild(b);
  };
  if (action) button(action.label, action.run, true);
  button(action ? "取消" : "关闭", () => box.remove(), false);
  return box;
}

// 找到接收数据的学旅页面：
//   1. 同学在学旅里点「去教务系统登录」打开的这个标签：window.opener 就是那个学旅页面，问一声，它回 sj-ready；
//   2. 否则（自己打开的教务页面，或者学旅页面已经关了）：新开一个学旅 /import 页，它打开后会一直回 sj-ready。
// 第 2 种在没有 opener 时当场打开（点书签的同时，不会被拦截）；有 opener 但没人回应时，要同学在悬浮框里再点一下。
function sjConnect(ORIGIN) {
  return new Promise((resolve) => {
    let popup = null;
    let done = false;
    const onMessage = (e) => {
      if (done || e.origin !== ORIGIN || !e.data || e.data.type !== "sj-ready") return;
      if (e.source !== window.opener && e.source !== popup) return;
      done = true;
      removeEventListener("message", onMessage);
      resolve({ win: e.source, back: e.source === window.opener });
    };
    addEventListener("message", onMessage);
    const openNew = () => {
      popup = window.open(ORIGIN + "/import?from=jwxt", "study-journey-import");
      if (!popup) sjTip("浏览器拦截了新窗口。请允许教务网站弹出窗口，再点一次书签。");
      else sjTip("正在打开学旅…");
    };
    if (window.opener) {
      try {
        window.opener.postMessage({ type: "sj-hello" }, ORIGIN);
      } catch (_) {
        // opener 已经关了
      }
      setTimeout(() => {
        if (!done && !popup) sjTip("没找到原来的学旅页面。", { label: "打开学旅", run: openNew });
      }, 1500);
    } else {
      openNew();
    }
  });
}

function sjRun() {
  const ORIGIN = "__STUDY_JOURNEY_ORIGIN__";
  if (location.hostname !== "jwxt.zuel.edu.cn") {
    sjTip("这里还不是教务系统。请先登录教务系统（jwxt.zuel.edu.cn），进入教务页面后再点这个书签。");
    return;
  }
  if (document.querySelector("#loginForm, #userAccount")) {
    sjTip("请先登录教务系统，登录后再点一次书签。");
    return;
  }

  const page = async (path, form) => {
    const r = await fetch("/jsxsd" + path, form
      ? { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form }
      : { credentials: "include" });
    const html = await r.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (!r.ok || doc.querySelector("#loginForm, #userAccount")) throw new Error("login");
    doc.sjBlocked = sjBlocked(html);
    return doc;
  };
  // 某个学期的课表：和课表页「查询」按钮提交的表单一样（全部周次、显示无课表课程）；
  // 返回页面选中的学期对不上就当没查到，单个学期失败不影响整体导入
  const timetableOf = (semester) =>
    page("/xskb/xskb_list.do", "xnxq01id=" + encodeURIComponent(semester) + "&zc=&sfFD=1&wkbkc=1")
      .then((doc) => {
        if (sjSemester(doc) !== semester) return null;
        const courses = sjSections(doc);
        return { semester, codes: courses.map((s) => s.code), courses };
      })
      .catch(() => null);

  // 读取和找学旅页面同时进行；两边都好了再发
  sjTip("正在读取培养方案、成绩和课表…");
  const reading = Promise.all([
    page("/pyfa/topyfamx"),
    page("/kscj/cjcx_list", "kksj=&kcxz=&kcmc=&xsfs=all"),
    page("/xxwcqk/xxwcqkOnkcxz.do?ndzydm=&jx0301zxjhid=&resource=gotoXxwcqkqr"),
    page("/xskb/xskb_list.do"),
    page("/grxx/xsxx"),
  ]).then(async ([program, grades, completion, timetable, student]) => {
    const year = sjYear(student);
    sjTip("正在读取其他学期的课表…");
    const others = year ? await Promise.all(sjOtherSemesters(timetable, year).map(timetableOf)) : [];
    return { type: "sj-jwxt", bv: 3, payload: sjExtract({ program, grades, completion, timetable, student }, others.filter(Boolean)) };
  }).catch((err) => ({ type: "sj-jwxt-error", bv: 3, message: err && (err.message === "login" || err instanceof TypeError)
    ? "教务系统还没登录或登录已过期。请登录教务系统后再点一次书签。"
    : "读取教务数据失败，请稍后再试。（" + (err && err.message) + "）" }));

  sjConnect(ORIGIN).then(({ win, back }) => {
    win.postMessage({ type: "sj-start" }, ORIGIN);
    return reading.then((message) => {
      win.postMessage(message, ORIGIN);
      if (message.type !== "sj-jwxt") {
        sjTip(message.message);
        return;
      }
      if (!back) {
        sjTip("已交给学旅，请到学旅窗口确认导入。");
        return;
      }
      // 这个教务标签是学旅打开的：关掉它，浏览器会回到原来的学旅标签（那边已经在显示导入预览）
      sjTip("读取完成，正在回到学旅…");
      setTimeout(() => {
        try {
          win.focus();
        } catch (_) {
          // 有的浏览器不让切换标签，不影响
        }
        window.close();
        // 关不掉（比如同学自己在这个标签里又开过别的页面）时，留一句话
        setTimeout(() => sjTip("已交给学旅。可以关掉这个页面，回到学旅确认导入。"), 300);
      }, 600);
    });
  });
}
