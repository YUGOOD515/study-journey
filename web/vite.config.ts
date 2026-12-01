/// <reference types="vitest/config" />
import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [preact(), tailwindcss()],
  // 沿用仓库根目录的 public/：开课数据 /static/data/offerings/*.json、图标 /static/icons.svg
  publicDir: "../public",
  // 本地开发时 AI 补录的 /ai/* 交给 wrangler dev 跑的 Worker（launch.json 的 web-worker，读 web/.dev.vars）
  server: { proxy: { "/ai": "http://127.0.0.1:8787" } },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
