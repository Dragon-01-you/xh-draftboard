![xh-draftboard canvas screenshot: a teaching canvas about engineering writing, with 4 vector blueprints, 6 cards and 4 labelled edges](assets/canvas-teaching.jpg)

# XH Draftboard · xh-draftboard

*Local-first thinking canvas for AI agents — JSON Canvas 1.0, Obsidian-compatible, permissioned MCP writes.*

**A thinking canvas for local AI agents: files stay in your own plain folder, and AI writes go through explicit permission gates.**

[中文](README.md) · [English](README_EN.md) · [Changelog](CHANGELOG.md) · [Positioning](POSITIONING.md) · [llms.txt](llms.txt)

[![CI](https://github.com/Dragon-01-you/xh-draftboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Dragon-01-you/xh-draftboard/actions/workflows/ci.yml)
[![MCP Badge](https://lobehub.com/badge/mcp/dragon-01-you-xh-draftboard)](https://lobehub.com/mcp/dragon-01-you-xh-draftboard)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-20%2B-brightgreen.svg)](#requirements)
[![Version](https://img.shields.io/badge/version-1.2.0-blue.svg)](mcp-canvas-app/package.json)
[![Stars](https://img.shields.io/github/stars/Dragon-01-you/xh-draftboard?style=social)](https://github.com/Dragon-01-you/xh-draftboard)

---

## What is this

An infinite thinking canvas stored in a plain local folder, usable both alongside any MCP-capable AI agent (Antigravity, Claude Code, Cursor, …) and directly in a browser via `npm run standalone`.

- **Open files**: standard JSON Canvas 1.0 `.canvas` files (Obsidian opens them natively). Locks, proposals, freehand annotations, and folder state live in a sibling `.canvas.meta.json`.
- **Bounded AI writes**: `server.mjs` is the single writer (stdio + loopback `127.0.0.1:8787/mcp` with Bearer token, stripping external `appToken`) — two permission modes (`auto` / `confirm`), node & `problem` card protection, pre-write diff approval, per-file mutex locking, `mtimeMs` conflict guard (external channels reject the whole batch without writing any copy; the UI offers three choices), and `fs.realpath` symlink/junction boundary checks.
- **Teaching method lives in cards**: `DEFAULT-AGENT-PLAYBOOK.md` is a thin harness; `skills/*.card.md` are replaceable knowledge cards with a `trigger` and `"## 我的理解"` (personal understanding). Swap cards, not code.

### Questions it answers

| # | Question | Answer |
|:---:|---|---|
| 1 | Can a local AI edit my canvas directly? | Yes, through two permission modes (`auto` / `confirm`), node & `problem` protection, and pre-write approval (`mcp-canvas-app/server.mjs`) |
| 2 | Where is my data, and am I locked in? | Plain `.canvas` files in a local folder — open them in Obsidian any time; copying the folder copies everything |
| 3 | Do I have to change code to change the teaching method? | No. Edit `skills/*.card.md` knowledge cards |
| 4 | Does it only work inside Antigravity? | No. Any MCP host can connect, and `npm run standalone` launches a full read/write local browser workbench |
| 5 | What if the AI messes up or writes concurrently? | Pre-write approval + 30-step snapshot undo + per-file mutex + stale `mtimeMs` writes from external channels are rejected as a whole batch with no copy; the UI offers three choices (Keep disk version / Save my copy / Cancel) and never overwrites the main canvas |

## What's implemented (Spec v2.0)

- **Unified Flexoki Light / Dark Theme (`src/ui/theme-config.js`)**: Entry home, specimen library, canvas workbench, right-side resizable drawer, dark-ink + orange `Skill` slab, and guide share one cohesive Flexoki palette (zero `#FFFFFF`), with an extensible override store for future color/font customization.
- **Zero-dependency `SailingToc` Interactive Guide (`src/ui/guide/`)**: Opened from `00 · 导览 ↗` / `00 · Guide ↗`, featuring a 64×64 11-path SVG sailboat, dynamically bending dashed route, semi-implicit Euler spring, bidirectional yaw/roll steering within long sections, `prefers-reduced-motion` instant jump, and responsive scaling across `375px` / `768px` / `1440px`.
- **Right-Side Resizable Drawer & Full Long-File Reader**: Double-clicking long text, code, PDF, or blueprint nodes slides open a resizable right drawer while keeping the left canvas visible and interactive; saving edits preserves card dimensions; large files (verified with 150k+ chars) support paginated reading and native OS open.
- **Media Drop, Group-to-Folder Packing & Pointer Drag-Out**: Drag/paste images, short videos, PDFs, or text files onto the canvas or directly onto collapsed folders; pack an entire group (cards, media, enclosed strokes) into a uniform folder in one click, and drag member thumbnails back onto canvas coordinates with pointer gestures.
- **Freehand Pen Layer & Penetrating `Ctrl+F` Search**: Dock includes pen, highlighter, and eraser persisted in `.meta.json` without interfering with canvas box selection; `Ctrl+F` searches across visible cards, filenames, and collapsed folder members, expanding and highlighting matched members on click.
- **Knowledge Card Closeout + Bilingual UI**: Closeout modal and specimen library include an editable personal understanding (`我的理解`) field alongside problem/how/boundary, with Chinese & English UI support.

## Screenshots

| Day · teaching canvas | Night · same canvas |
|---|---|
| ![day teaching canvas](assets/canvas-teaching.jpg) | ![night teaching canvas](assets/canvas-night.jpg) |

![mixed canvas: text cards, image card, long-text card, group frame, decision card](assets/canvas-lab.jpg)

Real screenshots from `test-vault/05-工程思维写作.canvas` and the mixed test canvas.

## Quick start

### Requirements

| Dependency | Version | Notes |
|---|---|---|
| Node.js | ≥ 20 | Runs the local MCP server, standalone bridge, and build script |
| npm | ≥ 10 | Installs dependencies (`npm ci`) |
| MCP host or browser | — | Any MCP host (Antigravity `aux_pane`, Claude Code, Cursor), or a local browser via `npm run standalone` |

### Three steps

```bash
# 1. Install dependencies and run all 199 smoke assertions
cd mcp-canvas-app
npm ci
npm test

# 2A. Standalone local browser workbench (full read/write via local bridge)
npm run standalone

# 2B. Or run the local stdio MCP server for an AI host
node server.mjs --root ../test-vault

# 3. Rebuild the single-file bundle (optional; dist/app.html ≈ 1301.4 KiB / gzip 367.8 KiB, zero external links)
npm run build
```

Register the MCP server in your host (replace with absolute paths):

```json
{
  "mcpServers": {
    "xh-draftboard": {
      "command": "node",
      "args": [
        "/absolute/path/to/xh-draftboard/mcp-canvas-app/server.mjs",
        "--root", "/absolute/path/to/your-vault"
      ]
    }
  }
}
```

## How it works

```mermaid
flowchart LR
    H["MCP host / standalone browser<br/>Antigravity · Claude Code · standalone-server"] <--> S["Local MCP server server.mjs<br/>single writer · permissions · mutex · conflicts"]
    S <--> C["xxx.canvas<br/>standard JSON Canvas 1.0"]
    S <--> M["xxx.canvas.meta.json<br/>locks · folders · strokes · approvals"]
    S --> A["dist/app.html<br/>single-file UI (React + @xyflow/react)"]
    C -. "opens natively" .-> O["Obsidian"]
```

| Layer | Role | File |
|---|---|---|
| Software | Physical safety and open canvas primitives; no rigid flow hard-coded | `mcp-canvas-app/` |
| Thin harness | Pre-session check, keyword matching, ambiguity routing, model boundaries | `DEFAULT-AGENT-PLAYBOOK.md` |
| Replaceable cards | Each card has a `trigger` and "problem / understanding / how / boundary" | `test-vault/skills/*.card.md` |

### Conflict policy (`mtimeMs`)

- **External MCP / bot channels** (`apply_layout_ops`, `patch_canvas_nodes`, `patch_canvas_edges`, `apply_six_zone_template`): a stale `expectedMtimeMs` rejects the whole batch with `isError: true` and asks the caller to re-run `canvas_state` for the latest `mtimeMs`; neither the main canvas nor any `.conflict-*.canvas` copy is written, and no file is created.
- **UI channel (`app_save_canvas`)**: the main canvas is never overwritten; the default conflict probe writes nothing and does not silently switch the current canvas. The conflict prompt offers three choices: **Keep disk version** reloads the latest disk content and keeps the main canvas path; **Save my copy** explicitly saves the current page state to a millisecond-stamped `.conflict-*.canvas` while the current canvas still points to the main canvas (no auto-switch); **Cancel** dismisses the prompt and keeps the editor content and main canvas path unchanged.
- **Entry and canvas lists**: `app_list_workspace_overview` and `app_list_canvases` (plus the front-end entry, library and file-switcher filters) exclude `*.conflict-*.canvas` and `*.conflict.canvas` copies by default.

## Visual degradation when opened natively in Obsidian

The `.canvas` file writes only official JSON Canvas 1.0 keys (node position, size, text, official `color`, edge endpoints and labels). The T10-3 additions — group fold state, non-focus `muted` dimming, three-tier edges, and noise-reduced group mat styling — live in the sibling `.canvas.meta.json` and are restored by this workbench UI. Opening the file natively in Obsidian (or any viewer that only reads `.canvas`) keeps all content intact, but the four workbench-only visual effects degrade as follows:

| Capability | Stored in | What Obsidian shows natively |
|---|---|---|
| One-click group fold | Group rectangle in `.canvas` plus `folded` / `foldedGeometry` / `foldedCount` in `.canvas.meta.json` | The group appears as the compact rectangle without the counted title badge; member cards remain fully visible at their original coordinates and are never deleted or hidden |
| Non-focus `muted` dimming | `nodesMeta[id].muted` in `.canvas.meta.json` | Cards render at normal opacity; the resting 0.6 translucency and hover / select restore do not appear |
| Three-tier edges | All edges in `.canvas` plus `edgesMeta[id].tier` in `.canvas.meta.json` | Every edge and label is present, drawn as an ordinary native edge; the 2.5px spine, light curve, and thin dashed tier differences are not shown |
| Group mat noise reduction | `.canvas.meta.json` and the UI stylesheet | Groups use Obsidian's own box styling; the low-contrast warm grey paper mat, faint border, and quiet title are not shown |

Nodes, text, positions, and edges remain complete in the native view. Pre-fold geometry stays in the sidecar, so reopening this workbench expands the group back to its exact original position and size.

## Tech stack

| Tech | Purpose |
|---|---|
| Node.js + `@modelcontextprotocol/sdk` | Local stdio MCP server & tools |
| `@modelcontextprotocol/ext-apps` | Host panel integration and bidirectional sync |
| `standalone-server.mjs` | Local HTTP bridge reusing `server.mjs` single-writer safety |
| React 18 + `@xyflow/react` | Infinite canvas, nodes, edges, semantic zoom, multi-select |
| `SailingTocEngine` (zero external deps) | Native Euler-spring physics + SVG ship/route guide |
| `esbuild` | Single-file `dist/app.html` bundle (zero external links, no `<iframe>`, 1301.4 KiB / gzip 367.8 KiB) |
| Smoke test suite | `mcp-canvas-app/test/smoke.test.mjs`, 199 assertions running in temp directories |

## Comparison

| Capability | xh-draftboard | Obsidian Canvas | Heptabase | Miro |
|---|:---:|:---:|:---:|:---:|
| Local folder / open format | ✅ JSON Canvas 1.0 | ✅ | ❌ cloud | ❌ cloud |
| AI reads/writes the same canvas via MCP | ✅ | ❌ no official API | ⚠️ cloud AI | ⚠️ AI, no write permission |
| AI write approval / node locking | ✅ two modes (`auto` / `confirm`) | ❌ | ❌ | ❌ |
| Replaceable knowledge cards | ✅ | ❌ | ❌ | ❌ |
| Real-time collaboration | ❌ | ❌ | ⚠️ | ✅ |
| Mobile / cloud sync | ❌ | ⚠️ | ✅ | ✅ |
| Maturity | 🚧 v1.x / Spec v2.0 | ✅ years | ✅ | ✅ |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Run `npm run build && npm test` inside `mcp-canvas-app/` before opening a PR (199 assertions, isolated in temporary directories).

## Known limitations

- No real-time multi-user collaboration, cloud sync, or native mobile app;
- Requires Node.js 20+ installed locally to run the server or standalone mode;
- Undo / redo history is kept only in memory for the current page session: refreshing the page clears the in-memory undo stack of the current session (saved canvas content is unaffected);
- The project is under active iteration; internal APIs and metadata details may change.

## Docs

- [Spec v2.0 (Chinese)](docs/spec/xh-draftboard-spec-v2.0.md) · [Changelog](CHANGELOG.md)
- [Positioning (POSITIONING.md, Chinese)](POSITIONING.md) · [Message architecture (MESSAGE.md, Chinese)](MESSAGE.md)
- [Internal master design (Chinese)](docs/design/MASTER-DESIGN.md)
- [ADRs](docs/adr/) · [Glossary](GLOSSARY.md) · [Agent playbook](DEFAULT-AGENT-PLAYBOOK.md)
- [Machine entry point (llms.txt)](llms.txt)

## License

[MIT](LICENSE) © 2026 Dragon-01-you
