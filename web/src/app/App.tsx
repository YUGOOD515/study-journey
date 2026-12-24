// 路由：还没有数据 → 欢迎页（导入引导）；有数据 → 四年规划，/?term=6 是其中一个学期的课表（新旧界面共用）；/import 随时可以重新导入或恢复备份。
import { ClassicPlanPage } from "../classic/ClassicPlanPage";
import { Layout } from "./Layout";
import { useLook } from "./look";
import { navigate, useLocation } from "./router";
import { Recovery } from "./Recovery";
import { useStore } from "./store";
import { UpgradeDialog } from "./UpgradeDialog";
import { ImportPage } from "../pages/ImportPage";
import { PlanPage } from "../pages/PlanPage";

export function App() {
  const { loading, state, damaged, epoch, calendar } = useStore();
  const url = useLocation();
  const looks = useLook(!loading, Boolean(state) || damaged !== undefined);
  // 旧版的地址（别人收藏过的链接）还能打开
  const legacy: Record<string, string> = { "/timeline": "/", "/demo": "/", "/journey": "/" };
  const term = /^[1-8]$/.test(url.searchParams.get("term") ?? "") ? Number(url.searchParams.get("term")) : null;
  const moved = ["/timetable", "/schedule"].includes(url.pathname)
    ? `/?term=${term ?? calendar?.currentTerm ?? 1}` : legacy[url.pathname];
  if (moved && !loading) {
    queueMicrotask(() => navigate(moved, true));
    return null;
  }
  if (loading) return null;
  if (damaged !== undefined && url.pathname !== "/import") return <Recovery />;
  let page;
  if (url.pathname === "/import" || !state) page = <ImportPage welcome={!state} />;
  else page = looks.look === "classic" && !term ? <ClassicPlanPage key={epoch} /> : <PlanPage key={epoch} term={term} />;
  return (
    <>
      <Layout looks={looks}>{page}</Layout>
      {/* 导入页不弹：正从教务系统交数据回来 */}
      {looks.ask && state && url.pathname !== "/import" && <UpgradeDialog onAccept={looks.accept} onDecline={looks.decline} />}
    </>
  );
}
