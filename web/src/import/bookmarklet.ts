// 生成「导入教务数据」书签：把 bookmarklet.src.js 去掉整行注释和缩进，填入学旅自己的地址，变成 javascript: 链接。
// 移植自 src/study_journey/controllers/jwxt_import.py 的 bookmarklet()。
import source from "./bookmarklet.src.js?raw";

export const JWXT_ORIGIN = "https://jwxt.zuel.edu.cn";
export const JWXT_LOGIN = "https://jwxt.zuel.edu.cn/jsxsd/sso.jsp"; // 跳到学校统一身份认证

export function bookmarkletHref(origin: string): string {
  const code = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"))
    .join("\n")
    .replaceAll("__STUDY_JOURNEY_ORIGIN__", origin);
  return "javascript:" + encodeURIComponent(`(()=>{${code}\nsjRun();})();`);
}
