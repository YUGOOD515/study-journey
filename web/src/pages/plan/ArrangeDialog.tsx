// 开始自动排课：先填偏好（时间、想空出来的日子、每门课想上哪位老师），确认后按偏好排。取消不保存。
// 已经选好的班默认不动，只排还没选班的课；勾上「也重新排」才一起换。
import { useEffect, useRef, useState } from "preact/hooks";
import { DAY_NAMES } from "../../domain/offerings";
import { isSport, sportsIn } from "../../domain/sport";
import { NO_WISHES, type CourseRow } from "../../domain/timetable";
import type { ArrangeWishes } from "../../domain/types";
import { buttonClass, Icon, iconButtonClass } from "../../ui/ui";

export function ArrangeDialog({ rows, wishes: saved = NO_WISHES, sport: known, onClose, onArrange }: {
  /** 能排的课（还没开始修、开课表里有班） */
  rows: readonly CourseRow[];
  wishes: ArrangeWishes | undefined;
  /** 体育专项上什么项目；null = 不知道或不限 */
  sport: string | null;
  onClose(): void;
  /** redo = 选好的也重新选 */
  onArrange(wishes: ArrangeWishes, redo: boolean): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const placed = rows.filter((r) => r.chosen).length;
  const [wishes, setWishes] = useState(saved);
  const [redo, setRedo] = useState(placed === rows.length); // 全选好了还来排，就是想重排
  useEffect(() => { dialog.current?.showModal(); }, []);

  const sport = wishes.sport ?? known;
  const todo = rows.filter((r) => redo || !r.chosen).map((row) => {
    // 体育专项先定项目，老师只列这个项目的
    const sports = isSport(row.item.course.name) ? sportsIn(row.sections) : [];
    const mine = sport && sports.includes(sport) ? sport : "";
    const sections = mine ? row.sections.filter((s) => s.group === mine) : row.sections;
    const teachers = [...new Set(sections.flatMap((s) => s.teachers))].sort((a, b) => a.localeCompare(b, "zh"));
    // 每个班都是同样的老师就没得选
    return { row, teachers, sports, mine, choice: teachers.some((t) => sections.some((s) => !s.teachers.includes(t))) };
  }).sort((a, b) => Number(b.choice) - Number(a.choice));
  const setTeacher = (code: string, teacher: string) => {
    const { [code]: _old, ...teachers } = wishes.teachers;
    setWishes({ ...wishes, teachers: teacher ? { ...teachers, [code]: teacher } : teachers });
  };
  const chip = (label: string, on: boolean, toggle: () => void) => (
    <label key={label} class="fb-chip"><input type="checkbox" class="sr-only" checked={on} onChange={toggle} />{label}</label>
  );

  return (
    <dialog ref={dialog} class="sheet arrange" aria-labelledby="arrange-title" onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}>
      <form onSubmit={(e) => { e.preventDefault(); onArrange(wishes, redo); }}>
        <header>
          <h2 id="arrange-title">排课偏好</h2>
          <button type="button" class={iconButtonClass} aria-label="关闭" onClick={onClose}><Icon name="x" /></button>
        </header>
        <div class="arrange-body">
          <fieldset>
            <legend>上课时间</legend>
            <div class="arrange-chips">
              {chip("不要早八", wishes.noEarly, () => setWishes({ ...wishes, noEarly: !wishes.noEarly }))}
              {chip("不要晚课", wishes.noEvening, () => setWishes({ ...wishes, noEvening: !wishes.noEvening }))}
            </div>
          </fieldset>
          <fieldset>
            <legend>想空出来的日子</legend>
            <div class="arrange-chips">
              {[1, 2, 3, 4, 5].map((day) => chip(`周${DAY_NAMES[day - 1]}`, wishes.freeDays.includes(day), () => setWishes({
                ...wishes, freeDays: wishes.freeDays.includes(day) ? wishes.freeDays.filter((d) => d !== day) : [...wishes.freeDays, day].sort(),
              })))}
            </div>
          </fieldset>
          {todo.length > 0 && (
            <fieldset>
              <legend>想上谁的课</legend>
              <ul>
                {todo.map(({ row, teachers, sports, mine, choice }) => {
                  const { code, name } = row.item.course, wanted = wishes.teachers[code];
                  return (
                    <li key={code}>
                      <span title={name}>{name}</span>
                      {sports.length > 1 && (
                        <select class="fb-input arrange-sport" aria-label={`${name}的项目`} value={mine} onChange={(e) => setWishes({ ...wishes, sport: e.currentTarget.value })}>
                          <option value="">项目不限</option>
                          {sports.map((s) => <option key={s} value={s}>{s}</option>)}
                        </select>
                      )}
                      {choice ? (
                        <select class="fb-input" aria-label={`${name}想上谁的课`} value={wanted && teachers.includes(wanted) ? wanted : ""} onChange={(e) => setTeacher(code, e.currentTarget.value)}>
                          <option value="">老师都可以</option>
                          {teachers.map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                      ) : <span class="arrange-only">{teachers.length ? `只有${teachers.join("、")}` : "老师待定"}</span>}
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          )}
          {placed > 0 && (
            <label class="arrange-redo">
              <input type="checkbox" checked={redo} onChange={() => setRedo(!redo)} />
              <span>已选班的 {placed} 门也重新排</span>
            </label>
          )}
        </div>
        <footer>
          <p>先避开撞时间，再看老师和时间。</p>
          <button type="submit" class={buttonClass("primary")} disabled={!todo.length}>{todo.length ? `排这 ${todo.length} 门课` : "没有要排的课"}</button>
        </footer>
      </form>
    </dialog>
  );
}
