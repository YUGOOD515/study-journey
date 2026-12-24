// 把 web/dist 同步到 ./site，供发布使用。用法：node sync.mjs（在 web/ 下先 npm run build）
// 不整目录删除 site：部分环境会拒绝目录级删除（例如 WorkBuddy 的删除保护），
// 这里先覆盖同名文件，再逐个清掉 dist 里已不存在的旧文件（vite 换 hash 后的残留）。
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, "..", "dist");
const dst = join(root, "site");

if (!existsSync(join(src, "index.html"))) {
  console.error("未找到 web/dist，请先在 web/ 目录运行 npm run build");
  process.exit(1);
}
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true, force: true });

function prune(dstDir, srcDir) {
  for (const name of readdirSync(dstDir)) {
    const d = join(dstDir, name);
    const s = join(srcDir, name);
    if (!existsSync(s)) {
      rmSync(d, { recursive: true, force: true });
      continue;
    }
    const ds = statSync(d);
    const ss = statSync(s);
    if (ds.isDirectory() && ss.isDirectory()) prune(d, s);
  }
}
prune(dst, src);
console.log(`已同步 ${src} -> ${dst}`);
