// 把 web/dist 同步到 ./site，供发布使用。用法：node sync.mjs（在 web/ 下先 npm run build）
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, "..", "dist");
const dst = join(root, "site");

if (!existsSync(join(src, "index.html"))) {
  console.error("未找到 web/dist，请先在 web/ 目录运行 npm run build");
  process.exit(1);
}
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });
console.log(`已同步 ${src} -> ${dst}`);
