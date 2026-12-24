// 挑班：点课表上的虚线框弹出，列出这个时间的每位老师。每位写着哪几周、在哪上；点「选」就定下来，点老师看班级、课序号等。
// 宽屏贴在虚线框旁边，窄屏从底部滑出。
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Pick, SectionGroup } from "../../domain/timetable";
import { Badge, buttonClass, Icon, iconButtonClass } from "../../ui/ui";

const GAP = 8;

export function SectionPop({ id, pick, groups, title, onClose, onChoose }: {
  id: string; pick: Pick; groups: readonly SectionGroup[]; title: string;
  onClose(): void; onChoose(code: string, seq: string | null): void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [teacher, setTeacher] = useState("");
  const { code, name } = pick.row.item.course;
  const options = groups.flatMap((g) => g.options).sort((a, b) => Number(b.sameSport) - Number(a.sameSport));
  const same = options.find((o) => o.sameSport)?.section.group; // 体育专项：同项目的排前面，别的项目另起一段
  const shown = options.filter((option) => option.section.teachers.join(" ").includes(teacher.trim()));

  // 优先放在虚线框右边，放不下放左边，上下不超出窗口
  useLayoutEffect(() => {
    const pop = el.current;
    if (!pop) return;
    if (matchMedia("(max-width: 1159px)").matches) return void pop.removeAttribute("style");
    const from = document.querySelector(`[data-slot="${id}"]`) ?? document.querySelector(".tt-course.is-on");
    if (!from) return;
    const a = from.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    const right = a.right + GAP + w < innerWidth - GAP;
    Object.assign(pop.style, {
      left: `${right ? a.right + GAP : Math.max(GAP, a.left - GAP - w)}px`,
      top: `${Math.max(GAP, Math.min(a.top, innerHeight - h - GAP))}px`,
    });
  });
  useEffect(() => {
    el.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    // 点别处关掉；点另一个虚线框时由它自己换过去
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".tt-pop, [data-slot]")) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
    };
  }, []);

  if (!options.length) return null;
  return (
    <div ref={el} class="tt-pop" role="dialog" aria-label={`${name}，${title}`} tabIndex={-1}>
      <div class="tt-pop-head">
        <h2>{name}</h2>
        <p class="num">{title}，{options.length} 个班</p>
        <button type="button" class={iconButtonClass} aria-label="关闭" onClick={onClose}><Icon name="x" /></button>
      </div>
      {options.length > 6 && <input type="search" class="tt-pop-search" placeholder="搜老师" aria-label="搜老师" value={teacher} onInput={(e) => setTeacher(e.currentTarget.value)} />}
      <ul>
        {shown.map(({ section: s, chosen, mine, conflicts, sameSport }, i) => {
          const on = open === s.seq;
          const facts: [string, string][] = [
            ["上课", s.meetings.map((m) => `${m.label}${m.location ? `，${m.location}` : ""}`).join("\n") || "线上课程或时间待定"],
            ["班级", s.classes.join("、") || "不限"],
            ["课序号", `${s.seq}${s.source === "adddrop" ? "，补退选新增" : ""}`],
            ["校区", s.campus ?? ""], ["平台", s.platform ?? ""], ["限制", s.gender ? `限${s.gender}生` : ""], ["分组", s.group ?? ""],
            ["备注", [s.note, s.remark].filter(Boolean).join("；")],
          ];
          return (
            <li key={s.seq} class="tt-opt">
              {same && (i === 0 || shown[i - 1]!.sameSport !== sameSport) && <h3>{sameSport ? same : "其他项目"}</h3>}
              <div class="tt-opt-head">
                <button type="button" class="tt-opt-name" aria-expanded={on} onClick={() => setOpen(on ? null : s.seq)}>
                  <span class="flex items-center gap-1.5"><span class="truncate">{s.teacherLabel}</span>
                    {mine && <Badge tone="blue">本班</Badge>}{conflicts.length > 0 && <Badge tone="gold">撞时间</Badge>}{s.closed && <Badge>已关闭</Badge>}</span>
                  {(s.meetings.length ? s.meetings.map((m) => (s.meetings.length > 1 ? `${m.short} 节，${m.where}` : m.where)) : [s.platform ?? "线上课程或时间待定"])
                    .map((text, i) => <span key={text} class="sub num">{i === 0 && s.group && !sameSport ? `${s.group}，${text}` : text}</span>)}
                </button>
                {chosen ? <button type="button" class={buttonClass("ghost", "sm")} onClick={() => { onChoose(code, null); onClose(); }}>取消选择</button>
                  : <button type="button" class={buttonClass("secondary", "sm")} aria-label={`选${s.teacherLabel}的班`} onClick={() => { onChoose(code, s.seq); onClose(); }}>选</button>}
              </div>
              {on && (
                <dl class="num">
                  {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
                  {conflicts.length > 0 && <div class="text-gold"><dt>撞时间</dt><dd>{conflicts.join("、")}</dd></div>}
                </dl>
              )}
            </li>
          );
        })}
        {!shown.length && <li class="tt-empty">没有这位老师的班。</li>}
      </ul>
    </div>
  );
}
