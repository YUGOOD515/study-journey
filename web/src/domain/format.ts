// 显示用的小工具。

/** 学分显示：去掉多余的 0，3 → '3'、2.5 → '2.5'、0.25 → '0.25'（保留两位小数后去零）。 */
export function formatCredits(value: number): string {
  return value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}
