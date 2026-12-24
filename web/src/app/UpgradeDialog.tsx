// 改版提示框：以前用过学旅的同学第一次打开时出现一次。
// 点「开始使用新版本」换到新版；叉掉（或按 Esc）继续用旧版。不管选哪个，之后都能用页面顶部的按钮切换。点窗外不算关掉，免得误选。
import { useEffect, useRef } from "preact/hooks";
import { buttonClass, Icon, iconButtonClass } from "../ui/ui";
import previewDark from "./upgrade-dark.webp";
import previewLight from "./upgrade-light.webp";

const POINTS = [
  ["四年连成一条线", "每学期多少学分、哪一类还差多少，打开就能看到。"],
  ["选课和规划在一起", "下方列出能选的课，通识课可以按板块挑。下学期的开课表已经更新。"],
  ["随时能拖，随时能撤销", "不用先点「编辑」，把课拖到想上的学期就行。"],
] as const;

export function UpgradeDialog({ onAccept, onDecline }: { onAccept(): void; onDecline(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);

  return (
    <dialog ref={dialog} class="sheet upgrade" aria-labelledby="upgrade-title" onCancel={(e) => { e.preventDefault(); onDecline(); }}>
      <picture>
        <source srcset={previewDark} media="(prefers-color-scheme: dark)" />
        <img src={previewLight} width={1520} height={808} alt="新版四年规划页：上面是学分进度和八个学期，下面是可以选的课" />
      </picture>
      <button type="button" class={`${iconButtonClass} upgrade-close`} aria-label="关闭，继续用旧版" onClick={onDecline}><Icon name="x" size={18} /></button>
      <div class="upgrade-body">
        <h2 id="upgrade-title">学旅换新界面了</h2>
        <ul>
          {POINTS.map(([title, text]) => <li key={title}><h3>{title}</h3><p>{text}</p></li>)}
        </ul>
        <div class="upgrade-foot">
          <p>你的规划和成绩都在，不用重新导入。关掉这个窗口会继续用旧版。新旧两版随时可以在页面顶部切换。</p>
          <button type="button" class={buttonClass("primary")} autofocus onClick={onAccept}>开始使用新版本</button>
        </div>
      </div>
    </dialog>
  );
}
