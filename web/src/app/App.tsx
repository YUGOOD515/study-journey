// 路由：还没有数据 → 欢迎页（导入引导）；有数据 → 四年规划 / 学期课表；/import 随时可以重新导入或恢复备份。
import { Layout } from "./Layout";
import { navigate, useLocation } from "./router";
import { Recovery } from "./Recovery";
import { useStore } from "./store";
import { ImportPage } from "../pages/ImportPage";
import { PlanPage } from "../pages/PlanPage";
import { TimetablePage } from "../pages/TimetablePage";

export function App() {
  const { loading, state, damaged, epoch } = useStore();
  const url = useLocation();
  // 旧版的地址（别人收藏过的链接）还能打开
  const legacy: Record<string, string> = { "/timeline": "/", "/demo": "/", "/journey": "/", "/schedule": "/timetable" };
  const moved = legacy[url.pathname];
  if (moved) {
    queueMicrotask(() => navigate(moved, true));
    return null;
  }
  if (loading) return null;
  if (damaged !== undefined && url.pathname !== "/import") return <Recovery />;
  let page;
  if (url.pathname === "/import" || !state) page = <ImportPage welcome={!state} />;
  else if (url.pathname === "/timetable") page = <TimetablePage />;
  else page = <PlanPage key={epoch} />;
  return <Layout>{page}</Layout>;
}
