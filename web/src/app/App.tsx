// 路由：还没有数据 → 欢迎页（导入引导）；有数据 → 四年规划 / 学期课表；/import 随时可以重新导入或恢复备份。
import { Layout } from "./Layout";
import { useLocation } from "./router";
import { useStore } from "./store";
import { ImportPage } from "../pages/ImportPage";
import { PlanPage } from "../pages/PlanPage";
import { TimetablePage } from "../pages/TimetablePage";

export function App() {
  const { loading, state } = useStore();
  const url = useLocation();
  if (loading) return null;
  let page;
  if (url.pathname === "/import" || !state) page = <ImportPage welcome={!state} />;
  else if (url.pathname === "/timetable") page = <TimetablePage />;
  else page = <PlanPage />;
  return <Layout>{page}</Layout>;
}
