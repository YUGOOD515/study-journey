// 学分概览：左边两个大数字（已修、还没安排），右边每类毕业要求一条进度条。点一类，时间轴里只亮这一类的课，选课区翻到缺的那一组。
// 右上角放整页的小工具：撤销、改动记录、课程右边显示学分还是成绩。
import { formatCredits } from "../../domain/format";
import type { CategoryProgress, Progress } from "../../domain/progress";
import type { CategoryCode } from "../../domain/types";
import type { HistoryEntry } from "../../app/history";
import { Roll } from "../../ui/motion";
import { Icon } from "../../ui/ui";

export function Overview({ progress, picked, onPick, history, onUndo, showScore, setShowScore }: {
  progress: Progress;
  picked: CategoryCode | null;
  onPick(category: CategoryCode): void;
  history: HistoryEntry[];
  onUndo(): void;
  showScore: boolean;
  setShowScore(on: boolean): void;
}) {
  const { required, earned, inProgress, planned } = progress;
  return (
    <section class="overview" aria-label="学分进度">
      <div class="stats">
        <p><Roll value={earned} class="stat" /><span class="sub">已修学分，共需 {formatCredits(required)}</span></p>
        <p><Roll value={Math.max(required - earned - inProgress - planned, 0)} class="stat" /><span class="sub">还差的学分，还没安排</span></p>
      </div>
      <div class="overview-main">
        <div class="overview-bar">
          <p class="legend">
            <span><i class="key-done" />已修</span>
            <span><i class="key-doing" />在修 <Roll value={inProgress} /></span>
            <span><i class="key-plan" />计划 <Roll value={planned} /></span>
            <span><i class="key-gap" />还差</span>
          </p>
          <div class="tools">
            <button type="button" class="tool" aria-pressed={showScore} onClick={() => setShowScore(!showScore)}>{showScore ? "看学分" : "看成绩"}</button>
            {history.length > 0 && (
              <>
                <details class="menu relative">
                  <summary class="tool list-none">改动 <span class="num">{history.length}</span></summary>
                  <div class="menu-panel right-0 w-72 py-2">
                    <ol class="max-h-72 overflow-y-auto">
                      {[...history].reverse().map((h, i) => (
                        <li key={history.length - i} class="flex items-baseline gap-2 px-3 py-1.5 text-xs">
                          <span class="min-w-0 flex-1 truncate text-ink">{h.name}</span>
                          <span class="shrink-0 text-ink-2">{h.after}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                </details>
                <button type="button" class="tool" onClick={onUndo} title="Ctrl + Z"><Icon name="undo-2" size={14} />撤销</button>
              </>
            )}
          </div>
        </div>
        <ul class="cats" data-picked={picked ? "" : undefined} style={{ "--cats": Math.min(progress.categories.length, 6) }}>
          {progress.categories.map((c) => <li key={c.code}><Category cat={c} on={picked === c.code} onPick={onPick} /></li>)}
        </ul>
      </div>
    </section>
  );
}

function Category({ cat, on, onPick }: { cat: CategoryProgress; on: boolean; onPick(category: CategoryCode): void }) {
  const width = (n: number) => ({ width: `${cat.required > 0 ? (n / cat.required) * 100 : 0}%` });
  const short = cat.missing > 1e-9;
  return (
    <button type="button" class="cat" aria-pressed={on} onClick={() => onPick(cat.code)}
      aria-label={`${cat.name}，已修 ${formatCredits(cat.earned)}，在修 ${formatCredits(cat.inProgress)}，计划 ${formatCredits(cat.planned)}，要求 ${formatCredits(cat.required)}，${short ? `还差 ${formatCredits(cat.missing)}` : "已够"}`}>
      <span class="cat-name">{cat.name}</span>
      <span class={short ? "cat-gap num" : "cat-gap is-ok"}>{short ? `还差 ${formatCredits(cat.missing)}` : "已够"}</span>
      <span class="cat-bar-track"><i class="key-done" style={width(cat.earned)} /><i class="key-doing" style={width(cat.inProgress)} /><i class="key-plan" style={width(cat.planned)} /></span>
      <span class="sub num">已修 {formatCredits(cat.earned)}，共 {formatCredits(cat.required)}</span>
    </button>
  );
}
