// 极简路由：用 History API，路径只有 /（四年规划）、/timetable（学期课表）、/import（导入）。
import { useEffect, useState } from "preact/hooks";

export function navigate(to: string, replace = false): void {
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function useLocation(): URL {
  const [url, setUrl] = useState(() => new URL(location.href));
  useEffect(() => {
    const on = () => setUrl(new URL(location.href));
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  return url;
}

/** 站内链接：拦截点击改用 navigate，按住 Ctrl / ⌘ 时照常新开标签页。 */
export function onLinkClick(e: MouseEvent): void {
  const a = (e.target as Element).closest?.("a");
  if (!a || a.target || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || a.hasAttribute("download")) return;
  e.preventDefault();
  navigate(url.pathname + url.search);
}
