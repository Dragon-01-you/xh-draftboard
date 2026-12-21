# 参与贡献

欢迎提 Issue 和 PR。这个仓库不大，规矩也短。

## 本地验证

改动后在 `mcp-canvas-app/` 跑一遍：

```bash
cd mcp-canvas-app
npm ci
npm test        # 231 组断言，全程在系统临时目录跑，不会碰 test-vault/
npm run build   # 改过 src/ 或 styles.css 后必须重建 dist/app.html
```

Windows 上请保持源码、测试与文档为 LF 换行（可用 `git config core.autocrlf input`）；若系统 `TEMP` / `TMP` 不可写，先把两者指向可写目录再跑 `npm test`（PowerShell：`$env:TEMP = "D:\tmp"; $env:TMP = $env:TEMP`），跑完清理该目录内残留文件。

## 提 Issue

- 用 `.github/ISSUE_TEMPLATE/` 里的模板，写清复现步骤、期望结果、实际结果；
- 画布相关的问题请附上能复现的 `.canvas` 片段（脱敏后）。

## 提 PR

- 一个 PR 只做一件事；
- 改过 `mcp-canvas-app/src/` 必须同时提交重建后的 `dist/app.html`（CI 会校验 `git diff --exit-code -- dist/app.html`）；
- 文档与代码说明不要用仓库约定的 6 个 AI 禁用词（完整清单见 `mcp-canvas-app/test/smoke.test.mjs` 的 `bannedWords` 列表，`npm test` 会检查）；
- 除非 PR 就是在更新示例，否则不要改 `test-vault/` 里已有的画布。
