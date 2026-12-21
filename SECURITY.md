# 安全披露

## 报告方式

请不要公开提 Issue。用 GitHub 的私密报告：仓库页 **Security → Report a vulnerability**（Security Advisories）。

## 范围

这个项目在本机运行，主要风险面：

- `mcp-canvas-app/server.mjs` 的路径校验（`app_read_vault_asset` / `app_import_asset` 防 `../` 路径穿越）；
- 画布写入的权限判定（`judgeWrite`：锁定节点、问题卡保护、两档权限 `auto` / `confirm`、`actor` 仅认带宿主凭证的 `human`、改前审批、`expectedMtimeMs` 冲突拒写）；
- `dist/app.html` 的内容安全策略与外部资源（当前零外链、零 iframe）。

## 响应

收到报告后先确认能否复现，修复后在同一条 Advisory 里写清影响范围与修复版本。
