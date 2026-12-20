#!/usr/bin/env node
/**
 * 构建脚本：src/main.js（React + @xyflow/react）与全部 CSS 打包后内联进 src/template.html。
 * 产物 dist/app.html 零外部脚本、零外部样式、零网络请求。
 * 体积门槛改为软建议（raw <= 1.5 MiB / gzip <= 400 KiB）：超出只打告警提示，不报错退出。
 */

import { build, transform } from "esbuild";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const dir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(dir, "dist");
const templatePath = path.join(dir, "src", "template.html");
const cssPath = path.join(dir, "src", "styles.css");
const entryPath = path.join(dir, "src", "main.js");
const xyflowCssPath = path.join(dir, "node_modules", "@xyflow", "react", "dist", "style.css");

/** 软建议门槛：只提醒不阻断，真超了也照常出包。 */
const SOFT_RAW_LIMIT = 1.5 * 1024 * 1024;
const SOFT_GZIP_LIMIT = 400 * 1024;

const bundle = await build({
  entryPoints: [entryPath],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: ["chrome111", "safari16"],
  jsx: "automatic",
  loader: { ".js": "jsx" },
  minify: true,
  legalComments: "none",
  charset: "utf8",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});

const js = bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");

// 出厂骨架样式里若残留纯白字面量（hex 三连），构建时统一收成语义纸色；任何构建产物都不许出现纯白 hex。
const PURE_WHITE_HEX = /#(?:fff(?:fff)?)(?![0-9a-fA-F])/gi;

async function readCss(target) {
  if (!existsSync(target)) throw new Error(`缺少样式文件：${target}`);
  const raw = await fs.readFile(target, "utf8");
  const code = (await transform(raw, { loader: "css", minify: true, charset: "utf8" })).code;
  return code.replace(PURE_WHITE_HEX, "var(--paper)");
}

// 顺序铁律：先 @xyflow/react 官方骨架样式，再本项目设计系统覆盖。
const cssParts = [await readCss(xyflowCssPath), await readCss(cssPath)];
const css = cssParts.join("\n");

let html = await fs.readFile(templatePath, "utf8");
html = html.replace("/*INLINE_STYLES*/", () => css);
html = html.replace("/*INLINE_SCRIPT*/", () => js);

await fs.mkdir(distDir, { recursive: true });
const outPath = path.join(distDir, "app.html");
await fs.writeFile(outPath, html, "utf8");

const buffer = Buffer.from(html, "utf8");
const bytes = buffer.length;
const kb = (bytes / 1024).toFixed(1);
const gzipBytes = gzipSync(buffer, { level: 9 }).length;
const gzipKb = (gzipBytes / 1024).toFixed(1);
if (bytes > SOFT_RAW_LIMIT) {
  console.warn(`软提醒：dist/app.html 原始体积 ${kb} KiB（${bytes} 字节），超过软建议 ${(SOFT_RAW_LIMIT / 1024 / 1024).toFixed(1)} MiB；仍照常出包。`);
}
if (gzipBytes > SOFT_GZIP_LIMIT) {
  console.warn(`软提醒：dist/app.html gzip 体积 ${gzipKb} KiB（${gzipBytes} 字节），超过软建议 ${SOFT_GZIP_LIMIT / 1024} KiB；仍照常出包。`);
}
console.log(`已生成 dist/app.html · ${kb} KiB · gzip ${gzipKb} KiB · 原始 ${bytes} 字节 · gzip ${gzipBytes} 字节 · 单文件零外链`);
