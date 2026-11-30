/// <reference types="vitest/config" />
import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [preact(), tailwindcss()],
  // 沿用仓库根目录的 public/：开课数据 /static/data/offerings/*.json、图标 /static/icons.svg
  publicDir: "../public",
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
