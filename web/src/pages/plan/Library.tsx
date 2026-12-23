// 课程库（移植自 templates/_workspace.html 左栏 + timeline.js 的搜索 / 折叠）：大类 › 小组 › 课程，待安排的在前、已安排的在后。
// 每类默认收起，展开了哪几类记在 sessionStorage。搜索时有匹配的类自动展开；同时在开课表里搜培养方案以外的课。
// 整个侧栏也是「待安排」的放置区；窄屏变成底部抽屉。
// 对齐线：左边色块、搜索框、分隔线、课程卡从同一条线起；右边「还差 / 已排够」和小组状态右对齐在箭头左边。
import { useMemo, useState } from "preact/hooks";
import { formatCredits } from "../../domain/format";
import type { Semester } from "../../domain/offerings";
import { courseFromOffering } from "../../domain/offerings";
import type { ModuleProgress } from "../../domain/progress";
import type { LibrarySection } from "../../domain/timeline";
import type { Course, PlanItem } from "../../domain/types";
import { Icon } from "../../ui/ui";
import { CourseCard } from "./CourseCard";

const store = {
  get<T>(key: string, fallback: T): T {
    try { return (JSON.parse(sessionStorage.getItem(key) ?? "null") as T) ?? fallback; } catch { return fallback; }
  },
  set(key: string, value: unknown) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* 无痕模式等 */ }
  },
};

export function Library({ sections, pendingTotal, searchSemester, searchIsReference, takenCodes, moduleVersion, onOpen, onAddOffer }: {
  sections: LibrarySection[];
  pendingTotal: number;
  /** 搜开课表用的学期（本学期，没发布时是往年同季的参考学期） */
  searchSemester: Semester | null;
  searchIsReference: boolean;
  takenCodes: ReadonlySet<string>;
  moduleVersion: string;
  onOpen(item: PlanItem): void;
  onAddOffer(course: Course): void;
}) {
  const [expanded, setExpanded] = useState<string[]>(() => store.get("sj-lib-open", []));
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false); // 窄屏抽屉
  const q = query.trim().toLowerCase();

  function toggle(cat: string) {
    const next = expanded.includes(cat) ? expanded.filter((c) => c !== cat) : [...expanded, cat];
    setExpanded(next);
    store.set("sj-lib-open", next);
  }

  const matches = (item: PlanItem) => !q || item.course.name.toLowerCase().includes(q) || item.course.code.toLowerCase().includes(q);
  const offers = useMemo(() => {
    if (!q || !searchSemester) return { results: [] as Course[], total: 0 };
    const results: Course[] = [];
    for (const [code, offered] of searchSemester.courses) {
      if (takenCodes.has(code) || !searchSemester.sections.has(code)) continue;
      if (offered.name.toLowerCase().includes(q) || code.includes(query.trim().toUpperCase())) results.push(courseFromOffering(offered, moduleVersion));
    }
    const raw = query.trim();
    results.sort((a, b) => Number(!a.name.startsWith(raw)) - Number(!b.name.startsWith(raw)) || a.name.localeCompare(b.name, "zh"));
    return { results: results.slice(0, 30), total: results.length };
  }, [q, searchSemester, takenCodes, moduleVersion]);

  let anyHit = false;
  const rendered = sections.map((section) => {
    const groups = [...section.groups.filter((g) => g.pending.length), ...section.groups.filter((g) => !g.pending.length)]
      .map((g) => ({ g, cards: g.cards.filter((c) => matches(c.item)) }))
      .filter(({ cards }) => !q || cards.length);
    const hit = groups.some(({ cards }) => cards.length);
    if (q && !hit) return null;
    anyHit ||= hit;
    const pending = section.groups.reduce((s, g) => s + g.pending.length, 0);
    const isOpen = q ? true : expanded.includes(section.category);
    const multi = section.groups.length > 1;
    return (
      <section key={section.category} class="lib-section" data-lib-section data-cat={section.category} data-expanded={isOpen ? "" : undefined}>
        <h3>
          <button type="button" aria-expanded={isOpen} aria-controls={`lib-${section.category}`}
            class="lib-head grid w-full grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-x-2 py-3 text-left"
            onClick={() => !q && toggle(section.category)}>
            <span class="flex min-w-0 items-center gap-[5px]">
              <span class="size-2 shrink-0 rounded-sm bg-cat" aria-hidden="true" />
              <span class="truncate text-sm font-semibold text-ink">{section.name}</span>
              {pending > 0 && <span class="lib-count num ml-1.5" title={`待安排 ${pending} 门`}>{pending}</span>}
            </span>
            {section.missing > 1e-9
              ? <span class="num text-xs font-medium text-gold">还差 {formatCredits(section.missing)} 学分</span>
              : <span class="num text-xs text-ink-2">已排够</span>}
            <Icon name="chevron-down" class="lib-caret text-ink-2" />
          </button>
        </h3>
        <div class="lib-body" id={`lib-${section.category}`}>
          <div><div class="flex flex-col gap-4 pb-4">
            {groups.map(({ g, cards }) => {
              const pendingCards = cards.filter((c) => c.item.term === null);
              const placedCards = cards.filter((c) => c.item.term !== null);
              return (
                <div key={g.name} data-lib-group>
                  {multi && (
                    <div class="grid grid-cols-[minmax(0,1fr)_auto_16px] items-baseline gap-x-2 pb-2 pl-[13px] text-xs text-ink-2">
                      <span class="font-medium text-ink">{g.name}{g.name === "经法管融通" && <span class="font-normal text-ink-2"> · 点经法管课设置学分归属</span>}</span>
                      <span class={`num ${g.missing > 1e-9 ? "font-medium text-gold" : ""}`}>
                        {g.countsTo ? `${formatCredits(g.counted)} 学分，计入${g.countsTo}` : g.missing > 1e-9 ? `还差 ${formatCredits(g.missing)}` : "已排够"}
                      </span>
                    </div>
                  )}
                  {g.modules && g.modules.length > 0 && !q && <ModuleList modules={g.modules} />}
                  {pendingCards.length > 0 ? (
                    <div class="grid gap-1.5">
                      {pendingCards.map((c) => <CourseCard key={c.item.course.code} item={c.item} warning={null} where="library" onOpen={onOpen} />)}
                    </div>
                  ) : g.missing > 1e-9 && !q ? (
                    <p class="pl-[13px] text-xs text-ink-2">
                      {g.name === "经法管融通" ? "点开已安排的经法管课，把学分归属改成「经法管融通」；或在上方搜索开课表补课"
                        : g.name === "选修" && ["general_education", "quality_education"].includes(section.category)
                        ? "在上方搜索开课表里的课程来补" : "培养方案里没有列出这类课程，可以在上方搜索开课表"}
                    </p>
                  ) : null}
                  {placedCards.length > 0 && (
                    <div class={`lib-placed ${pendingCards.length || g.missing > 1e-9 ? "mt-2" : ""}`}>
                      {placedCards.map((c) => <CourseCard key={c.item.course.code} item={c.item} warning={null} where="placed" onOpen={onOpen} />)}
                    </div>
                  )}
                </div>
              );
            })}
          </div></div>
        </div>
      </section>
    );
  });

  return (
    <aside id="library" aria-labelledby="library-title" data-open={String(open)}
      data-dropzone data-term="pending" data-accept="true" data-drop-label="松开，移回待安排"
      class="library order-2 lg:sticky lg:order-1 lg:top-4 lg:max-h-[calc(100dvh-32px)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2">
      <button type="button" aria-controls="library-body" aria-expanded={open} onClick={() => setOpen(!open)}
        class="relative flex h-14 w-full shrink-0 items-center gap-2 px-6 pt-2 text-left lg:hidden">
        <span class="absolute left-1/2 top-2 h-1 w-9 -translate-x-1/2 rounded-full bg-line" aria-hidden="true" />
        <span class="text-sm font-semibold text-ink">课程库</span>
        <span class="num min-w-0 flex-1 truncate text-xs text-ink-2">待安排 {pendingTotal} 门</span>
        <Icon name="chevron-up" size={18} class="library-caret text-ink-2" />
      </button>
      <div id="library-body" class="library-body">
        <div class="z-10 bg-bg pb-4 lg:sticky lg:top-0">
          <div class="flex h-8 items-baseline justify-between gap-2 max-lg:hidden">
            <h2 id="library-title" class="font-serif text-lg font-semibold">课程库</h2>
            <span class="num text-xs text-ink-2">待安排 <b class="font-semibold text-ink">{pendingTotal}</b> 门</span>
          </div>
          <label class="relative mt-3 block max-lg:mt-0">
            <span class="sr-only">搜索课程</span>
            <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-ink-2"><Icon name="search" /></span>
            <input type="search" value={query} onInput={(e) => setQuery(e.currentTarget.value)} placeholder="搜课程名或课程号，也能搜开课表" autocomplete="off"
              class="h-9 w-full rounded-md border border-line bg-surface pl-9 pr-3 text-sm transition-colors placeholder:text-ink-2 focus:border-blue focus:outline-none" />
          </label>
        </div>

        {q && (
          <section class="mb-8" aria-live="polite">
            <h3 class="flex items-baseline justify-between gap-2 border-b border-line pb-2 text-sm font-semibold">
              开课表里的其他课程
              <span class="text-xs font-normal text-ink-2">
                {searchSemester ? `${searchSemester.label}${offers.total > offers.results.length ? ` · 前 ${offers.results.length} 门` : ""}` : ""}
              </span>
            </h3>
            {!searchSemester ? <p class="mt-2 text-xs text-ink-2">还没有开课数据。</p>
              : !offers.results.length ? <p class="mt-2 text-xs text-ink-2">{searchSemester.label}的开课表里没有找到「{query.trim()}」。</p>
              : (
                <div class="mt-2 grid gap-2">
                  {offers.results.map((c) => (
                    <button key={c.code} type="button" data-cat={c.category} onClick={() => onAddOffer(c)}
                      class="course-card is-offer flex w-full items-start gap-2 rounded-md border border-dashed px-3 py-2 text-left"
                      aria-label={`${c.name}，${formatCredits(c.credits)} 学分，加入规划`}>
                      <span class="min-w-0 flex-1">
                        <span class="line-clamp-2 text-sm">{c.name}</span>
                        <span class="card-meta mt-1 flex flex-wrap gap-x-1.5 text-xs text-ink-2 [&>span]:whitespace-nowrap">
                          <span class="num" data-meta="credits">{formatCredits(c.credits)} 学分</span><span data-meta="extra">{c.subcategory ?? c.nature}</span>
                        </span>
                      </span>
                      <span class="flex shrink-0 items-center gap-1 text-xs font-medium text-blue"><Icon name="plus" size={14} />加入</span>
                    </button>
                  ))}
                </div>
              )}
            {searchIsReference && searchSemester && <p class="mt-2 text-xs text-ink-2">本学期的开课表还没发布，先参考{searchSemester.label}。</p>}
          </section>
        )}

        <div class="lib-sections pb-2">
          {rendered}
          {q && !anyHit && <p class="pt-3 text-xs text-ink-2">课程库里没有匹配的课程。</p>}
        </div>
      </div>
    </aside>
  );
}

/** 通识选修下面的板块：每类已经排了多少学分。学校目前各板块互相打通，所以只作参考，不算「还差」。 */
function ModuleList({ modules }: { modules: ModuleProgress[] }) {
  return (
    <div class="mb-2 pl-[13px]">
      <ul class="grid gap-x-3 gap-y-0.5 text-xs text-ink-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        {modules.map((m) => {
          const counted = m.earned + m.inProgress + m.planned;
          return (
            <li key={m.name} class="flex min-w-0 items-baseline justify-between gap-2">
              <span class="truncate" title={m.name}>{m.name}</span>
              <span class={`num shrink-0 ${counted > 0 ? "text-ink" : ""}`}>{counted > 0 ? formatCredits(counted) : "—"}</span>
            </li>
          );
        })}
      </ul>
      <p class="mt-1 text-[11px] text-ink-2">各板块目前互相打通，只看总学分。</p>
    </div>
  );
}
