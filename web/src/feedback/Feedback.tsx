// 站内问卷（移植自 Flask 版 _feedback.html + feedback.js）：
// 顶栏「反馈」按钮、提示条里的问卷链接都能打开；导入数据后用了一会儿，右下角轻提示一次。提交给 POST /feedback（worker/index.ts）。
import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { Icon, buttonClass, iconButtonClass } from "../ui/ui";
import { GRADES, USEFUL_OPTIONS, WOULD_USE } from "./survey";

const KEY_DONE = "sj-feedback-done"; // 提交过
const KEY_SEEN = "sj-feedback-seen"; // 打开过问卷（顶栏小点消失）
const KEY_NUDGED = "sj-feedback-nudged"; // 轻提示出现过
const KEY_CLIENT = "sj-client-id";
const NUDGE_AFTER_MS = 120_000; // 导入后在页面上停留 2 分钟再提示

const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式 */ } };

// 入口按钮和弹窗不在同一棵组件里，用一个小事件总线同步
const bus = new EventTarget();
const changed = () => bus.dispatchEvent(new Event("change"));
export function openFeedback(): void {
  bus.dispatchEvent(new Event("open"));
}
function useBus(): void {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    bus.addEventListener("change", rerender);
    return () => bus.removeEventListener("change", rerender);
  }, []);
}

function clientId(): string {
  let id = get(KEY_CLIENT);
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    set(KEY_CLIENT, id);
  }
  return id;
}

/** 顶栏入口：整站顶栏唯一的实心按钮；没打开过问卷时右上角有个金色小点，填过之后变灰 */
export function FeedbackEntry() {
  useBus();
  const done = !!get(KEY_DONE);
  return (
    <button type="button" class="fb-entry" data-fresh={!done && !get(KEY_SEEN) ? "" : undefined} data-done={done ? "" : undefined}
      onClick={openFeedback}>
      <Icon name="message-square-heart" size={16} />
      <span>反馈</span>
      <span class="fb-entry-hint">{done ? "再说两句" : "1 分钟"}</span>
    </button>
  );
}

type Status = { kind: "idle" } | { kind: "sending" } | { kind: "done" } | { kind: "error"; message: string; field: string | null };

/** 问卷弹窗 + 轻提示。挂一次就行（Layout 里）；nudge 为 false 时不弹轻提示（还没导入数据时） */
export function FeedbackDialog({ nudge }: { nudge: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [nudging, setNudging] = useState(false);

  function hideNudge() {
    setNudging((on) => {
      if (on) set(KEY_NUDGED, "1");
      return false;
    });
  }

  useEffect(() => {
    const open = () => {
      hideNudge();
      set(KEY_SEEN, "1");
      changed();
      setStatus((s) => (s.kind === "sending" ? s : { kind: "idle" })); // 再次打开：回到问卷
      dialog.current?.showModal();
    };
    bus.addEventListener("open", open);
    return () => bus.removeEventListener("open", open);
  }, []);

  // 轻提示：第一次退出四年规划的编辑模式时，或者在页面上待满 2 分钟
  useEffect(() => {
    if (!nudge) return;
    const maybeNudge = () => {
      if (get(KEY_DONE) || get(KEY_NUDGED) || dialog.current?.open) return;
      set(KEY_NUDGED, "1");
      setNudging(true);
    };
    const root = document.documentElement;
    let wasEditing = root.dataset.editing === "true";
    let pending: number | undefined;
    const observer = new MutationObserver(() => {
      const editing = root.dataset.editing === "true";
      if (wasEditing && !editing) pending = window.setTimeout(maybeNudge, 600);
      wasEditing = editing;
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-editing"] });
    const timer = window.setTimeout(maybeNudge, NUDGE_AFTER_MS);
    return () => { observer.disconnect(); clearTimeout(timer); clearTimeout(pending); };
  }, [nudge]);

  // 出错的题目标红并滚过去
  useEffect(() => {
    if (status.kind !== "error" || !status.field) return;
    const q = form.current?.querySelector(`[data-q="${status.field}"]`);
    if (!q) return;
    q.scrollIntoView({ block: "center", behavior: "smooth" });
    q.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
  }, [status]);

  const close = () => dialog.current?.close();

  async function submit(e: Event) {
    e.preventDefault();
    const el = form.current!;
    const data = new FormData(el);
    const val = (name: string) => String(data.get(name) ?? "").trim();
    // 必填项先在前端拦一下，省一次往返；最终以 worker 的校验为准
    if (!val("grade")) return setStatus({ kind: "error", message: "请选择年级", field: "grade" });
    if (!val("rating")) return setStatus({ kind: "error", message: "请给一个 1–5 的评分", field: "rating" });
    if (!val("would_use")) return setStatus({ kind: "error", message: "请选择会不会再用", field: "would_use" });

    const payload = {
      grade: val("grade"), major: val("major"), rating: Number(val("rating")),
      useful: data.getAll("useful").map(String), would_use: val("would_use"),
      confusing: val("confusing"), wish: val("wish"), contact: val("contact"),
      website: String(data.get("website") ?? ""), page: location.pathname + location.search, client_id: clientId(),
    };
    setStatus({ kind: "sending" });
    try {
      const res = await fetch("/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; field?: string | null };
      if (res.ok && body.ok) {
        set(KEY_DONE, new Date().toISOString());
        changed();
        el.reset();
        setStatus({ kind: "done" });
      } else {
        setStatus({ kind: "error", message: body.error || "提交失败了，请稍后再试", field: body.field ?? null });
      }
    } catch {
      setStatus({ kind: "error", message: "网络好像断了，请检查后再提交（填的内容还在）", field: null });
    }
  }

  const invalid = (q: string) => (status.kind === "error" && status.field === q ? "" : undefined);
  // 改了标红的那道题，就把提示收起来
  const onChange = (e: Event) => {
    const q = (e.target as HTMLElement).closest("[data-q]")?.getAttribute("data-q");
    if (status.kind === "error" && q && q === status.field) setStatus({ kind: "idle" });
  };

  return (
    <>
      <dialog ref={dialog} id="feedback-dialog" aria-labelledby="feedback-title"
        class="sheet m-auto max-h-[calc(100dvh-48px)] w-[min(560px,calc(100vw-32px))] rounded-lg bg-surface p-0 text-ink shadow-xl"
        onClick={(e) => { if (e.target === dialog.current) close(); }}>
        <form ref={form} class="p-6" noValidate onSubmit={submit} onChange={onChange}>
          <div class="flex items-start justify-between gap-4">
            <div>
              <h2 id="feedback-title" class="font-serif text-lg font-semibold">学旅用得怎么样？</h2>
              <p class="mt-1 text-xs text-ink-2">大约 1 分钟。匿名填写，只有开发者能看到。</p>
            </div>
            <button type="button" class={`${iconButtonClass} -mr-2 -mt-1`} aria-label="关闭" onClick={close}><Icon name="x" /></button>
          </div>

          <div hidden={status.kind === "done"}>
            <fieldset class="fb-q" data-q="grade" data-invalid={invalid("grade")}>
              <legend class="fb-label">你现在是<span class="fb-req">必填</span></legend>
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <div class="flex flex-wrap gap-1 rounded-md bg-fill p-1">
                  {GRADES.map((g) => <label key={g} class="seg-label"><input type="radio" name="grade" value={g} class="sr-only" />{g}</label>)}
                </div>
                <input name="major" maxLength={40} placeholder="专业（可不填）" aria-label="专业" class="fb-input h-8 w-36" />
              </div>
            </fieldset>

            <fieldset class="fb-q" data-q="rating" data-invalid={invalid("rating")}>
              <legend class="fb-label">它对你选课、排课有帮助吗？<span class="fb-req">必填</span></legend>
              <div class="mt-2 flex items-center gap-3">
                <span class="text-xs text-ink-2">没帮助</span>
                <div class="flex gap-1 rounded-md bg-fill p-1">
                  {[1, 2, 3, 4, 5].map((n) => <label key={n} class="seg-label num"><input type="radio" name="rating" value={n} class="sr-only" />{n}</label>)}
                </div>
                <span class="text-xs text-ink-2">很有帮助</span>
              </div>
            </fieldset>

            <fieldset class="fb-q" data-q="useful" data-invalid={invalid("useful")}>
              <legend class="fb-label">哪些功能最有用？<span class="fb-opt">可多选</span></legend>
              <div class="mt-2 flex flex-wrap gap-2">
                {Object.entries(USEFUL_OPTIONS).map(([key, label]) => (
                  <label key={key} class="fb-chip"><input type="checkbox" name="useful" value={key} class="sr-only" />{label}</label>
                ))}
              </div>
            </fieldset>

            <fieldset class="fb-q" data-q="would_use" data-invalid={invalid("would_use")}>
              <legend class="fb-label">下次选课，你会用学旅吗？<span class="fb-req">必填</span></legend>
              <div class="mt-2 inline-flex gap-1 rounded-md bg-fill p-1">
                {WOULD_USE.map((w) => <label key={w} class="seg-label"><input type="radio" name="would_use" value={w} class="sr-only" />{w}</label>)}
              </div>
            </fieldset>

            <label class="fb-q block" data-q="confusing" data-invalid={invalid("confusing")}>
              <span class="fb-label">哪里卡住了，或者看不懂？</span>
              <textarea name="confusing" maxLength={1000} rows={3} placeholder="比如：不知道怎么从教务导入，或者怎么把课挪到别的学期" class="fb-input mt-2 w-full py-2" />
            </label>

            <label class="fb-q block" data-q="wish" data-invalid={invalid("wish")}>
              <span class="fb-label">最希望它加什么功能？</span>
              <textarea name="wish" maxLength={1000} rows={3} class="fb-input mt-2 w-full py-2" />
            </label>

            <label class="fb-q block" data-q="contact" data-invalid={invalid("contact")}>
              <span class="fb-label">愿意聊聊的话，留个微信或 QQ<span class="fb-opt">可不填</span></span>
              <input name="contact" maxLength={60} class="fb-input mt-2 h-8 w-full sm:w-64" />
            </label>

            {/* 蜜罐：人看不到，机器人会填 */}
            <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" class="absolute -left-[9999px] size-px opacity-0" />

            {status.kind === "error" && (
              <p role="alert" class="mt-5 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{status.message}</p>
            )}

            <div class="mt-6 flex items-center justify-end gap-2 border-t border-line pt-4">
              <button type="button" class={buttonClass("ghost")} onClick={close}>稍后再说</button>
              <button type="submit" class={buttonClass("primary")} disabled={status.kind === "sending"}>
                {status.kind === "sending" ? "提交中…" : "提交反馈"}
              </button>
            </div>
          </div>

          {status.kind === "done" && (
            <div class="py-8 text-center">
              <span class="mx-auto flex size-10 items-center justify-center rounded-full bg-green/10 text-green"><Icon name="check" size={20} /></span>
              <p class="mt-4 font-serif text-lg font-semibold">收到了，谢谢你！</p>
              <p class="mt-1 text-sm text-ink-2">每一条我都会看。之后想到什么，随时点顶栏的「反馈」再说。</p>
              <button type="button" class={`${buttonClass("secondary")} mt-6`} onClick={close}>关闭</button>
            </div>
          )}
        </form>
      </dialog>

      {/* 轻提示：每个浏览器只出现一次；填过就不再出现 */}
      {nudging && (
        <aside class="fb-nudge fixed right-4 z-40 w-[min(320px,calc(100vw-32px))] rounded-lg border border-line bg-surface p-4 shadow-lg" aria-label="反馈邀请">
          <div class="flex items-start gap-3">
            <span class="mt-0.5 text-blue"><Icon name="message-square-heart" size={18} /></span>
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium">用得怎么样？</p>
              <p class="mt-0.5 text-xs text-ink-2">花 1 分钟告诉我哪里好用、哪里别扭。</p>
              <div class="mt-3 flex gap-2">
                <button type="button" class={buttonClass("primary", "sm")} onClick={openFeedback}>去填写</button>
                <button type="button" class={buttonClass("ghost", "sm")} onClick={hideNudge}>不了</button>
              </div>
            </div>
          </div>
        </aside>
      )}
    </>
  );
}
