// 课程卡（移植自 templates/components/course.html）。
// where: board（学期列）/ library（课程库里待安排的课，显示建议学期）/ placed（课程库里已经排好的课，整张变灰，写上在哪个学期）。
// 名称一定显示，学分、成绩可以在「卡片显示」里开关（html.hide-credits / html.hide-score，成绩默认不显示）。
// 没通过的课不特别标出来，和别的课一样，只在成绩那一格写分数（读不到分数写「不合格」）；关掉成绩显示就和别的课完全一样。
// attempt = 后来重修了的那一次：外观和普通卡片一样，只是不能拖、不能点。
import { allowedTerms, stage, stageRange } from "../../domain/calendar";
import { formatCredits } from "../../domain/format";
import type { PlanItem } from "../../domain/types";
import { Icon } from "../../ui/ui";

const SHORT_STATUS: Record<string, string> = { 已修读: "已修", 正在修读: "在修", 计划修读: "计划", 未修读: "计划" };

export function CourseCard({ item, warning, where, attempt = false, onOpen, onRemove }: {
  item: PlanItem; warning: string | null; where: "board" | "library" | "placed"; attempt?: boolean;
  onOpen(item: PlanItem): void; onRemove?(item: PlanItem): void;
}) {
  const c = item.course;
  const allowed = allowedTerms(c.offeredTerm);
  const placed = where === "placed";
  const score = item.score !== null ? formatCredits(Math.round(item.score * 10) / 10)
    : item.status === "未通过" ? "不合格" : null;
  const status = SHORT_STATUS[item.status];
  const scoreSlot = score && <span data-meta="score" class="num ml-auto">成绩 <b class="font-medium text-ink">{score}</b></span>;
  if (attempt) {
    return (
      <div class="course-card is-attempt w-full rounded-md border px-3 py-2 text-left" data-cat={c.category}
        aria-label={`${c.name}，${formatCredits(c.credits)} 学分${score ? `，成绩 ${score}` : ""}`}>
        <span class="line-clamp-2 block text-sm text-ink">{c.name}</span>
        <span class="card-meta mt-1 block overflow-hidden text-xs text-ink-2">
          <span class="card-meta-row flex flex-wrap items-center">
            <span class="num" data-meta="credits">{formatCredits(c.credits)} 学分</span>
            {c.nature !== "必修" && <span data-meta="extra">{c.nature}</span>}
            {scoreSlot}
          </span>
        </span>
      </div>
    );
  }
  const card = (
    <button type="button" class={`course-card w-full rounded-md border px-3 py-2 text-left${placed ? " is-placed" : ""}`}
      data-card data-drag data-cat={c.category} data-code={c.code} data-term={item.term ?? ""}
      style={placed ? undefined : { viewTransitionName: `c-${c.code}` }}
      aria-label={[c.name, `${formatCredits(c.credits)} 学分`, placed && item.term ? stage(item.term) : "",
        item.status === "未通过" ? "" : item.status, score ? `成绩 ${score}` : item.scorePending ? "成绩待确认" : ""].filter(Boolean).join("，")}
      onClick={() => onOpen(item)}>
      {placed ? (
        <span class="flex items-baseline gap-2">
          <span class="min-w-0 flex-1 truncate text-sm">{c.name}</span>
          <span class="shrink-0 text-xs">{item.term ? stage(item.term) : ""}{status ? ` · ${status}` : ""}</span>
        </span>
      ) : (
        <>
          <span class="line-clamp-2 block text-sm text-ink">{c.name}</span>
          <span class="card-meta mt-1 block overflow-hidden text-xs text-ink-2">
            <span class="card-meta-row flex flex-wrap items-center">
              <span class="num" data-meta="credits">{formatCredits(c.credits)} 学分</span>
              {c.nature !== "必修" && <span data-meta="extra">{c.nature}</span>}
              {!c.inProgram && <span data-meta="extra">自选</span>}
              {where === "library" && allowed.length < 8 && <span data-meta="extra">建议{stageRange(allowed)}</span>}
              {item.scorePending && <span data-meta="extra">成绩待确认</span>}
              {warning && <span data-meta="extra" class="font-medium text-gold" title={warning}>需留意</span>}
              {scoreSlot}
            </span>
          </span>
        </>
      )}
    </button>
  );
  if (where !== "board") return card;
  // 学期列里的卡片外面包一层：编辑模式下右上角出现叉叉（卡片本身是 button，叉叉不能放在里面）
  return (
    <div class="card-wrap relative">
      {card}
      <button type="button" class="card-remove when-editing" data-remove-card
        aria-label={c.inProgram ? `把「${c.name}」移出学期，放回课程库` : `删除「${c.name}」`}
        title={c.inProgram ? "移出学期，放回课程库" : "删除这门自选课"}
        onClick={() => onRemove?.(item)}>
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}
