// 学分摘要（移植自 templates/components/progress.html）：左边是总数（一条总进度条），右边每类毕业要求一格，
// 颜色就是课程卡的类别色，兼作图例。已修实色、在修半透明、计划斜线。不套卡片框，靠大号衬线数字、间距和字重分层级。
import { formatCredits } from "../../domain/format";
import type { Progress } from "../../domain/progress";
import { Icon } from "../../ui/ui";

function Bar({ earned, doing, plan, required, cls = "h-1.5" }: { earned: number; doing: number; plan: number; required: number; cls?: string }) {
  const pct = (v: number) => `${required > 0 ? (v / required) * 100 : 0}%`;
  return (
    <div class={`flex ${cls} overflow-hidden rounded-full bg-fill`}>
      <div class="h-full bg-cat transition-[width] duration-300" style={{ width: pct(earned) }} />
      <div class="bar-in-progress h-full transition-[width] duration-300" style={{ width: pct(doing) }} />
      <div class="bar-planned h-full transition-[width] duration-300" style={{ width: pct(plan) }} />
    </div>
  );
}

export function Summary({ progress }: { progress: Progress }) {
  const { earned, inProgress: doing, planned: plan, required } = progress;
  const gap = required - earned - doing - plan;
  const cols = Math.min(progress.categories.length, 6);
  return (
    <section class="summary mt-8 grid gap-x-8 gap-y-6 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[340px_minmax(0,1fr)]" aria-label="学分进度">
      <div style={{ "--cat": "var(--ink)" }}>
        <p class="text-xs text-ink-2">已修学分</p>
        <p class="mt-1 flex items-baseline gap-2">
          <span class="num font-serif text-2xl font-semibold leading-none">{formatCredits(earned)}</span>
          <span class="num text-base text-ink-2">/ {formatCredits(required)}</span>
        </p>
        <div class="mt-3" role="img" aria-label={`毕业要求 ${formatCredits(required)} 学分，已修 ${formatCredits(earned)}，在修 ${formatCredits(doing)}，计划 ${formatCredits(plan)}`}>
          <Bar earned={earned} doing={doing} plan={plan} required={required} cls="h-2" />
        </div>
        <p class="num mt-2 flex flex-wrap gap-x-3 text-xs text-ink-2">
          <span class="flex items-center gap-1"><span class="bar-in-progress h-2 w-3 rounded-sm" aria-hidden="true" />在修 {formatCredits(doing)}</span>
          <span class="flex items-center gap-1"><span class="bar-planned h-2 w-3 rounded-sm" aria-hidden="true" />计划 {formatCredits(plan)}</span>
        </p>
        {gap > 1e-9 ? (
          <p class="mt-2 flex items-center gap-1.5 text-xs font-medium text-gold"><Icon name="triangle-alert" size={14} />还有 <span class="num">{formatCredits(gap)}</span> 学分没有安排</p>
        ) : (
          <p class="mt-2 flex items-center gap-1.5 text-xs text-green"><Icon name="check" size={14} />按现在的安排能修满</p>
        )}
      </div>
      {/* 列数跟着培养方案的大类数走（一般是 5 类） */}
      <ul class="grid gap-y-2.5 lg:grid-cols-[repeat(var(--cols),minmax(0,1fr))] lg:items-end lg:gap-x-6" style={{ "--cols": cols }}>
        {progress.categories.map((cat) => {
          const short = cat.required - cat.earned - cat.inProgress - cat.planned;
          return (
            <li key={cat.code} data-cat={cat.code}
              class="grid min-w-0 grid-cols-[80px_minmax(0,1fr)_auto] items-center gap-x-3 lg:flex lg:flex-col lg:items-stretch"
              title={`${cat.name}：已修 ${formatCredits(cat.earned)}，在修 ${formatCredits(cat.inProgress)}，计划 ${formatCredits(cat.planned)}，要求 ${formatCredits(cat.required)}`}>
              <p class="order-1 flex min-w-0 items-center gap-1.5 text-xs">
                <span class="size-2 shrink-0 rounded-sm bg-cat" aria-hidden="true" />
                <span class="truncate font-medium text-ink">{cat.name}</span>
              </p>
              <div class="order-2 lg:order-3 lg:mt-1.5"><Bar earned={cat.earned} doing={cat.inProgress} plan={cat.planned} required={cat.required} /></div>
              <p class="num order-3 text-xs lg:order-2 lg:mt-1 lg:text-sm">
                <span class="font-semibold">{formatCredits(cat.earned)}</span><span class="text-ink-2"> / {formatCredits(cat.required)}</span>
                {short > 1e-9 && <span class="font-medium text-gold lg:hidden"> · 差 {formatCredits(short)}</span>}
              </p>
              <p class={`num order-4 mt-1.5 text-xs max-lg:hidden ${short > 1e-9 ? "font-medium text-gold" : "text-ink-2"}`}>
                {short > 1e-9 ? `还差 ${formatCredits(short)}` : "已排够"}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
