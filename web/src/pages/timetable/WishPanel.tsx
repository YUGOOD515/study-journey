// 排课偏好：时间、想空出来的日子、每门课想上哪位老师。改了马上存，点按钮才重排。
import { DAY_NAMES } from "../../domain/offerings";
import { NO_WISHES, wishCost, wishMisses, type CourseRow, type WishMiss } from "../../domain/timetable";
import type { ArrangeWishes } from "../../domain/types";
import { buttonClass } from "../../ui/ui";

const MISS_TEXT: Record<WishMiss, string> = { teacher: "不是想要的老师", early: "有早八", evening: "有晚课", day: "占了想空出的日子" };

export function WishPanel({ rows, wishes = NO_WISHES, onChange, onArrange, onRestore }: {
  /** 可以重排的课（还没开始修、开课表里有班） */
  rows: readonly CourseRow[];
  wishes: ArrangeWishes | undefined;
  onChange(wishes: ArrangeWishes): void;
  onArrange(): void;
  /** 刚排过才有：换回排之前选的班 */
  onRestore: (() => void) | null;
}) {
  const teachersOf = (row: CourseRow) => [...new Set(row.sections.flatMap((s) => s.teachers))].sort((a, b) => a.localeCompare(b, "zh"));
  const withChoice = rows.map((row) => ({ row, teachers: teachersOf(row) })).filter(({ row, teachers }) =>
    teachers.some((t) => row.sections.some((s) => !s.teachers.includes(t)))); // 每个班都是同样的老师就没得选
  const missed = rows.flatMap((row) => {
    const misses = row.chosen ? wishMisses(row.chosen, wishes, row.sections) : [];
    if (!misses.length) return [];
    const possible = row.sections.some((s) => wishCost(s, wishes, row.sections) < wishCost(row.chosen!, wishes, row.sections));
    return [{ row, text: misses.map((m) => MISS_TEXT[m]).join("、"), possible }];
  });
  const setTeacher = (code: string, teacher: string) => {
    const teachers = { ...wishes.teachers };
    if (teacher) teachers[code] = teacher;
    else delete teachers[code];
    onChange({ ...wishes, teachers });
  };
  const chip = (label: string, on: boolean, toggle: () => void) => (
    <label key={label} class="fb-chip"><input type="checkbox" class="sr-only" checked={on} onChange={toggle} />{label}</label>
  );

  return (
    <div class="mt-3 border-y border-line py-3 text-sm" id="wish-panel">
      <fieldset>
        <legend class="font-medium">上课时间</legend>
        <div class="mt-2 flex flex-wrap gap-1.5">
          {chip("不要早八", wishes.noEarly, () => onChange({ ...wishes, noEarly: !wishes.noEarly }))}
          {chip("不要晚课", wishes.noEvening, () => onChange({ ...wishes, noEvening: !wishes.noEvening }))}
        </div>
      </fieldset>
      <fieldset class="mt-4">
        <legend class="font-medium">想空出来的日子</legend>
        <div class="mt-2 flex flex-wrap gap-1.5">
          {[1, 2, 3, 4, 5].map((day) => chip(`周${DAY_NAMES[day - 1]}`, wishes.freeDays.includes(day), () => onChange({
            ...wishes, freeDays: wishes.freeDays.includes(day) ? wishes.freeDays.filter((d) => d !== day) : [...wishes.freeDays, day].sort(),
          })))}
        </div>
      </fieldset>
      {withChoice.length > 0 && (
        <fieldset class="mt-4">
          <legend class="font-medium">想上谁的课</legend>
          <div class="mt-1">
            {withChoice.map(({ row, teachers }) => {
              const { code, name } = row.item.course;
              const wanted = wishes.teachers[code];
              return (
                <label key={code} class="flex items-center gap-3 py-1">
                  <span class="min-w-0 flex-1 truncate text-ink-2" title={name}>{name}</span>
                  <select class="fb-input h-8 w-32 shrink-0" value={wanted && teachers.includes(wanted) ? wanted : ""} onChange={(e) => setTeacher(code, e.currentTarget.value)}>
                    <option value="">都可以</option>
                    {teachers.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      <div class="mt-4 flex items-center gap-2">
        <button type="button" class={buttonClass("primary")} onClick={onArrange}>按偏好排课</button>
        {onRestore && <button type="button" class={buttonClass("ghost")} onClick={onRestore}>换回之前的班</button>}
      </div>
      <p class="mt-2 text-xs text-ink-2">会重新选班：先避开冲突，再看老师、时间，最后看本班</p>
      {missed.length > 0 && (
        <div class="mt-3 text-xs" aria-live="polite">
          <p class="font-medium">现在选的班里，有 {missed.length} 门没满足</p>
          <ul class="mt-1 space-y-1 text-ink-2">
            {missed.map(({ row, text, possible }) => (
              <li key={row.item.course.code}>「{row.item.course.name}」{text}，{possible ? "更合适的班和别的课冲突，可以点开这门课看看" : "这门课没有更合适的班"}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
