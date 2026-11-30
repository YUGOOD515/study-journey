// 通用界面组件（沿用 Flask 版 templates/components/ui.html）：图标、三级按钮、徽标。
// 按钮只有三级，一个区域里最多一个 primary；图标总和文字一起出现。
import type { ComponentChildren } from "preact";

export function Icon({ name, size = 16, class: cls = "" }: { name: string; size?: number; class?: string }) {
  return (
    <svg class={`icon ${cls}`} width={size} height={size} aria-hidden="true" focusable="false">
      <use href={`/static/icons.svg#${name}`} />
    </svg>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function buttonClass(variant: Variant = "secondary", size: "sm" | "md" = "md"): string {
  const base =
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-40";
  const sizes = { sm: "h-7 px-2.5 text-xs", md: "h-8 px-3 text-sm" };
  const variants = {
    primary: "bg-blue text-surface hover:bg-blue/90",
    secondary: "border border-line bg-surface text-ink hover:border-ink-2/50 hover:bg-fill",
    ghost: "text-ink-2 hover:bg-fill hover:text-ink",
    danger: "text-danger hover:bg-danger/10",
  };
  return `${base} ${sizes[size]} ${variants[variant]}`;
}

export const iconButtonClass =
  "inline-flex size-8 items-center justify-center rounded-md text-ink-2 transition-colors duration-150 hover:bg-fill hover:text-ink disabled:pointer-events-none disabled:opacity-30";

const tones = {
  neutral: "bg-fill text-ink-2",
  blue: "bg-blue/10 text-blue",
  gold: "bg-gold/12 text-gold",
  green: "bg-green/10 text-green",
};

export function Badge({ tone = "neutral", children }: { tone?: keyof typeof tones; children: ComponentChildren }) {
  return <span class={`inline-flex items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-xs leading-5 ${tones[tone]}`}>{children}</span>;
}
