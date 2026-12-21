import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
} from "@xyflow/react";
import { analyzeCanvas } from "../core/detective.js";
import { buildAnchorSeed, findOpenViewportSlot, snap8, viewportShowsAnyNode } from "../core/layout.js";
import {
  DEFAULT_FOLDER_TITLE,
  buildKnowledgeCardMarkdown,
  cardCaptionOf,
  cardTitleOf,
  cleanFolderTitle,
  createEmptyMeta,
  folderTitleFromText,
  isStackEntry,
  newId,
  normalizePermissionMode,
  normalizeViewport,
  planAddToStack,
  planClearFolder,
  planCreateFolder,
  planDeleteFolder,
  planEjectAll,
  planFolderIconSet,
  planPackGroupToFolder,
  planRemoveFromStack,
  planRenameStack,
  planStack,
  planUnpackFolderToGroup,
  planUnstack,
  pruneStackMeta,
  reconcileMeta,
  sanitizeViewport,
} from "../core/canvas-store.js";
import { FOLDER_ICONS, folderIconById, normalizeFolderIcon } from "../core/folder-icons.js";
import {
  DEFAULT_PEN_COLOR,
  DEFAULT_PEN_SIZE,
  EDGE_RECONNECT_RADIUS,
  ERASER_TOLERANCE_PX,
  CONNECTION_SNAP_RADIUS,
  eraseAnnotationsAt,
  normalizePenColor,
  stepZoom,
  strokeWidthFor,
  zoomBoundsFor,
} from "../core/canvas-tools.js";
import {
  CARD_HEIGHT_MAX,
  CARD_HEIGHT_MIN,
  applyStackMeta,
  collectStackView,
  computeAncestorSpotlight,
  detectFileStacks,
  estimateHeight,
  remapStackEdges,
  nodeTitleOf,
  sideOfHandle,
  sourceHandleId,
  targetHandleId,
  titleOf,
  toCanvas,
  toFlowEdges,
  toFlowNodes,
  zoomTierOf,
} from "./canvas-model.js";
import { classifyFolderDropError } from "../core/folder-spatial.js";
import { collectFoldedGroupView, planGroupFold } from "../core/group-fold.js";
import { fitMediaBox, isImageFileName } from "../core/media-meta.js";
import { INLINE_EMPTY_NOTICE } from "../core/inline-note.js";
import { resolveEscLayer } from "../core/interaction-grammar.js";
import { CanvasCtx } from "./api.js";
import { applyTheme, nextTheme, readTheme, subscribeTheme } from "./theme.js";
import { applyThemeConfig, clearThemeOverrides, readThemeOverrides, saveThemeOverrides } from "./theme-config.js";
import { AppearancePanel } from "./AppearancePanel.jsx";
import { ExportPanel } from "./ExportPanel.jsx";
import { CardNode } from "./CardNode.jsx";
import { MediaNode } from "./MediaNode.jsx";
import { BlueprintNode } from "./BlueprintNode.jsx";
import { FrameNode } from "./FrameNode.jsx";
import { FileStackNode } from "./FileStackNode.jsx";
import { PillEdge } from "./PillEdge.jsx";
import { StackNode } from "./StackNode.jsx";
import { ContextCapsule } from "./ContextCapsule.jsx";
import {
  canColorSelection,
  isColorableNode,
  normalizeFolderColor,
  planFolderColorCommit,
  previewFolderColor,
  readSelectedColorables,
} from "./FolderColorAdapter.js";
import { StackSheet } from "./StackSheet.jsx";
import { SheetModal } from "./SheetModal.jsx";
import { TopLeft, TopRight, BottomLeft, BottomRight } from "./Chrome.jsx";
import { ShortcutHelp } from "./ShortcutHelp.jsx";
import { Dock } from "./Dock.jsx";
import { FileMenu } from "./FileMenu.jsx";
import { DetectivePop } from "./DetectivePop.jsx";
import { AskAiBar } from "./AskAiBar.jsx";
import { CloseoutModal } from "./CloseoutModal.jsx";
import { CONFLICT_COPY, EXTERNAL_SYNC_COPY, PERMISSION_LABEL } from "./labels.js";
import { isConflictCopyPath } from "../core/conflict-policy.js";
import {
  CANVAS_SESSION_KEY,
  EXTERNAL_MTIME_TOLERANCE_MS,
  EXTERNAL_POLL_MS,
  buildCanvasUrl,
  missingCanvasNotice,
  parseInitialCanvasPath,
  planExternalSync,
} from "../core/canvas-url.js";
import { copyOf } from "./home-copy.js";
import { addDemoFolder } from "./home-demo.js";
import { HomePage } from "./HomePage.jsx";
import { LibraryPage } from "./LibraryPage.jsx";
import { motionDuration } from "./motion.js";
import {
  HARNESS_KEY,
  confirmHarnessGate,
  patchHarnessExtension,
  readHarnessExtension,
  skipHarnessGate,
  switchHarnessMode,
} from "../core/harness-shell.js";
import {
  IMPORTABLE_RE,
  importGridPositions,
  planImportBatch,
  unsupportedFormatMessage,
} from "../core/file-formats.js";

const NODE_TYPES = {
  card: CardNode,
  media: MediaNode,
  blueprint: BlueprintNode,
  frame: FrameNode,
  stack: StackNode,
  fileStack: FileStackNode,
};
const EDGE_TYPES = { pill: PillEdge };
const SAVE_DEBOUNCE_MS = 700;
/** 窄栏阈值：宿主右栏 480px 与常见窄窗统一按 560px 收窄。 */
const NARROW_MAX = 560;
const BG_PATTERN_KEY = "cmv-bg-pattern";
const VIEWPORT_KEY_PREFIX = "cmv-viewport:";
const PASTE_STEP = 32;
/** 能直接拖进工作区 assets/ 的文件白名单与批次上限统一在 file-formats.js（Node 服务端与界面同源）。 */
const MIME_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

function clone(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function baseName(canvasPath) {
  const raw = String(canvasPath || "未命名.canvas").split("/").pop() || "未命名.canvas";
  return raw.replace(/\.canvas$/i, "");
}

/** 底纹偏好：默认微点阵，存在本机，重开画布沿上次的选择。 */
function readBgPattern() {
  try {
    return localStorage.getItem(BG_PATTERN_KEY) === "plain" ? "plain" : "dots";
  } catch {
    return "dots";
  }
}

/** 视口记忆：只记非演示、非夹具的真实画布路径，重开时优先还原上次的平移与缩放。 */
function isViewportPersistable(canvasPath) {
  const path = String(canvasPath || "");
  if (!path) return false;
  if (/演示|夹具|fixture/i.test(path)) return false;
  return true;
}

function readSavedViewport(canvasPath) {
  if (!isViewportPersistable(canvasPath)) return null;
  try {
    const raw = JSON.parse(localStorage.getItem(VIEWPORT_KEY_PREFIX + canvasPath) || "null");
    // 过期的 localStorage 视口可能把全部节点甩到屏外或缩放离谱：先过合法性兜底，非法即回退全览。
    const safe = sanitizeViewport(raw);
    if (!safe) return null;
    return { x: safe.x, y: safe.y, zoom: safe.zoom };
  } catch (err) {
    return null;
  }
}

function writeSavedViewport(canvasPath, viewport) {
  if (!isViewportPersistable(canvasPath) || !viewport) return;
  try {
    localStorage.setItem(VIEWPORT_KEY_PREFIX + canvasPath, JSON.stringify({
      x: Number(viewport.x) || 0,
      y: Number(viewport.y) || 0,
      zoom: Number(viewport.zoom) || 1,
    }));
  } catch (err) {
    // 无本地存储时只是不记视口，不影响画布。
  }
}

/** 文字输入焦点判定：只有它才该吞掉画布快捷键。 */
function isTypingTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  return el.isContentEditable === true;
}

/** 空格另有语义：按钮 / 链接上也交给浏览器原生激活，不抢手型平移。 */
function consumesSpace(el) {
  if (isTypingTarget(el)) return true;
  const tag = String((el && el.tagName) || "").toLowerCase();
  return tag === "button" || tag === "a";
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读文件失败"));
    reader.readAsDataURL(file);
  });
}

/** 服务端没读回图片宽高时的浏览器兜底：本地预览 URL 量一次 naturalWidth / naturalHeight。 */
function measureImageFileDims(file) {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      reject(new Error("当前环境无法测量图片宽高"));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("读不出图片真实宽高"));
    };
    img.src = url;
  });
}

export function App({ bridge }) {
  return (
    <ReactFlowProvider>
      <Shell bridge={bridge} />
    </ReactFlowProvider>
  );
}

const LANG_KEY = "cmv-lang";

function readLang() {
  try {
    return localStorage.getItem(LANG_KEY) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

function readSessionCanvasPath() {
  try {
    return sessionStorage.getItem(CANVAS_SESSION_KEY) || "";
  } catch {
    return "";
  }
}

/** 把当前画布写进地址栏（replaceState 不占历史）并同步 sessionStorage 兜底。 */
function persistCanvasLocation(canvasPath) {
  const path = String(canvasPath || "").trim();
  try {
    const nextSearch = buildCanvasUrl(window.location.search, path);
    const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash || ""}`;
    window.history.replaceState(null, "", nextUrl);
  } catch {
    /* 地址栏不可写时仍保留会话存储兜底 */
  }
  try {
    if (path) sessionStorage.setItem(CANVAS_SESSION_KEY, path);
    else sessionStorage.removeItem(CANVAS_SESSION_KEY);
  } catch {
    /* 无会话存储只影响刷新兜底，不影响当前画布 */
  }
}

/**
 * 落页规则：夹具 / 演示 / 点名画布 / 480px 窄栏都直进第 3 页思考画布，
 * 其余桌面宽屏先停在玄关，让人从主题匣里挑。
 */
function initialPage() {
  try {
    const params = new URLSearchParams(location.search);
    if (params.get("page") === "home") return "home";
    if (params.has("fixture") || params.has("demo") || params.get("page") === "canvas" || params.has("canvas")) return "canvas";
    if (window.innerWidth <= NARROW_MAX) return "canvas";
  } catch {
    /* 读不到 URL 就按玄关落页，绝不白屏 */
  }
  return "home";
}

/** 三页外壳：page 是唯一真源，画布常驻、玄关与书匣盖在它上面。 */
function Shell({ bridge }) {
  const [page, setPage] = useState(initialPage);
  const [theme, setTheme] = useState(() => readTheme());
  const [lang, setLang] = useState(readLang);
  const [mode, setMode] = useState("boot");
  const [libraryFolder, setLibraryFolder] = useState(null);
  const [libraryNo, setLibraryNo] = useState(1);
  const wbRef = useRef(null);

  const copy = copyOf(lang);

  // 昼夜主题唯一状态源在 theme.js：挂载时同步持久化值，之后任何入口（含导览与跨标签页）变更都经订阅回流。
  useEffect(() => {
    applyTheme(readTheme(), { source: "boot" });
    return subscribeTheme((next) => setTheme(next));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      /* 存不了只影响下次默认语言，本轮照常切 */
    }
  }, [lang]);

  const toggleTheme = useCallback((event) => {
    // 始终从全局状态源取“下一档”，不读可能过期的局部 theme，避免导览切换后外部首击落空。
    const next = nextTheme();
    const reduced = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof document === "undefined" || typeof document.startViewTransition !== "function") {
      applyTheme(next, { source: "entry" });
      setTheme(next);
      return;
    }
    const root = document.documentElement;
    let x = window.innerWidth - 48;
    let y = 28;
    if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY) && (event.clientX > 0 || event.clientY > 0)) {
      x = event.clientX;
      y = event.clientY;
    } else if (event?.currentTarget && typeof event.currentTarget.getBoundingClientRect === "function") {
      const rect = event.currentTarget.getBoundingClientRect();
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height / 2;
    }
    const maxR = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    root.style.setProperty("--vt-x", `${x}px`);
    root.style.setProperty("--vt-y", `${y}px`);
    root.style.setProperty("--vt-r", `${Math.ceil(maxR)}px`);
    const vt = document.startViewTransition(() => {
      flushSync(() => {
        applyTheme(next, { source: "entry" });
        setTheme(next);
      });
    });
    if (vt) {
      // ready / updateCallbackDone 超时或中止时各自独立 reject，必须逐一兜住，避免 Uncaught TimeoutError。
      if (vt.ready && typeof vt.ready.catch === "function") vt.ready.catch(() => {});
      if (vt.updateCallbackDone && typeof vt.updateCallbackDone.catch === "function") {
        vt.updateCallbackDone.catch(() => {});
      }
      if (vt.finished && typeof vt.finished.finally === "function") {
        vt.finished.catch(() => {}).finally(() => {
          root.style.removeProperty("--vt-x");
          root.style.removeProperty("--vt-y");
          root.style.removeProperty("--vt-r");
        });
      } else if (vt.finished && typeof vt.finished.catch === "function") {
        vt.finished.catch(() => {});
      }
    } else {
      root.style.removeProperty("--vt-x");
      root.style.removeProperty("--vt-y");
      root.style.removeProperty("--vt-r");
    }
  }, []);

  const notify = useCallback((message) => {
    if (wbRef.current && typeof wbRef.current.notify === "function") wbRef.current.notify(message);
  }, []);

  async function openCanvas(canvasPath, titleText) {
    setPage("canvas");
    const api = wbRef.current;
    if (!api) return;
    if (mode === "live") {
      try {
        await api.loadCanvas(canvasPath);
      } catch (err) {
        notify(`打开画布失败：${err && err.message ? err.message : err}`);
      }
      return;
    }
    api.openStandaloneCanvas(canvasPath, titleText);
  }

  function openLibrary(folder, folderNo) {
    setLibraryFolder(folder);
    setLibraryNo(Number(folderNo) || 1);
    setPage("library");
  }

  async function createTopic(name) {
    if (mode === "live") {
      const created = await bridge.createFolderTopic(name);
      await openCanvas(created.canvasPath, created.title);
      return created;
    }
    const title = String(name).replace(/\s+/g, " ").trim();
    const folder = {
      folderId: title,
      title,
      sealedCount: 0,
      activeCount: 1,
      latestCardTitle: title,
      items: [{
        kind: "canvas",
        title,
        path: `${title}/${title}.canvas`,
        mtimeMs: Date.now(),
        serial: "01",
        serialNumber: 1,
        status: "draft",
        sealed: false,
        pairedCanvasPath: `${title}/${title}.canvas`,
        draftSummary: "刚起的单问题卡画布：先写清谁卡住、卡在什么现象。",
      }],
    };
    addDemoFolder(folder);
    await openCanvas(folder.items[0].path, title);
    return folder;
  }

  return (
    <>
      <Workbench
        bridge={bridge}
        apiRef={wbRef}
        mode={mode}
        setMode={setMode}
        page={page}
        theme={theme}
        lang={lang}
        onToggleTheme={toggleTheme}
        onNavigate={setPage}
      />
      {page === "home" ? (
        <HomePage
          bridge={bridge}
          live={mode === "live"}
          theme={theme}
          onToggleTheme={toggleTheme}
          lang={lang}
          onLang={setLang}
          onOpenLibrary={openLibrary}
          onCreateFolder={createTopic}
          onCreateCanvas={createTopic}
        />
      ) : null}
      {page === "library" ? (
        <LibraryPage
          folder={libraryFolder}
          folderNo={libraryNo}
          copy={copy}
          theme={theme}
          onToggleTheme={toggleTheme}
          lang={lang}
          onLang={setLang}
          onBack={() => setPage("home")}
          onOpenCanvas={openCanvas}
          onCreateCanvas={(payload) => {
            const api = wbRef.current;
            if (!api || typeof api.createSpecimenCanvas !== "function") return Promise.resolve();
            return api.createSpecimenCanvas(payload);
          }}
          bridge={bridge}
          live={mode === "live"}
        />
      ) : null}
    </>
  );
}

function Workbench({ bridge, apiRef, mode, setMode, page, theme, lang, onToggleTheme, onNavigate }) {
  const flowInstance = useReactFlow();
  const conflictCopy = CONFLICT_COPY[lang === "en" ? "en" : "zh"];
  const externalCopy = EXTERNAL_SYNC_COPY[lang === "en" ? "en" : "zh"];
  const fitRef = useRef(flowInstance);
  fitRef.current = flowInstance;
  const projectRef = useRef(flowInstance);
  projectRef.current = flowInstance;

  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [meta, setMeta] = useState(() => createEmptyMeta());
  const [docInfo, setDocInfo] = useState({ canvasPath: "", mtimeMs: 0 });
  const [saveState, setSaveState] = useState("synced");
  const [tool, setTool] = useState("select");
  const [zoomPct, setZoomPct] = useState(100);
  const [toast, setToast] = useState("");
  const [toastLeaving, setToastLeaving] = useState(false);
  const [toastSeq, setToastSeq] = useState(0);
  const [conflictPath, setConflictPath] = useState("");
  const [conflictBusy, setConflictBusy] = useState(false);
  const [externalChange, setExternalChange] = useState(null);
  const [externalBusy, setExternalBusy] = useState(false);
  const [bootError, setBootError] = useState("");
  const [showFiles, setShowFiles] = useState(false);
  const [canvases, setCanvases] = useState([]);
  const [showDetective, setShowDetective] = useState(false);
  const [spotlightId, setSpotlightId] = useState("");
  // 问 AI 的指针：只记 nodeId 与标题，正文由桥按 id 取，避免把整张画布塞进提示词。
  const [askFor, setAskFor] = useState(null);
  const [asking, setAsking] = useState(false);
  const [showCloseout, setShowCloseout] = useState(false);
  const [pairedCard, setPairedCard] = useState(null);
  const [narrow, setNarrow] = useState(() => (
    typeof window !== "undefined" && window.innerWidth <= NARROW_MAX
  ));
  const [ctxMenu, setCtxMenu] = useState(null);
  const [histTick, setHistTick] = useState(0);
  const [edgeEdit, setEdgeEdit] = useState(null);
  const [bgPattern, setBgPattern] = useState(readBgPattern);
  // 缩略导航图：默认收起，避免首帧压住右下角内容；用户随时可点右下角按钮展开。
  const [mapOpen, setMapOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  // 牌堆摊开与居中纸面都只是视野态：不换路由，也不重排背后画布。
  const [expandedStackId, setExpandedStackId] = useState("");
  const [sheetId, setSheetId] = useState("");
  // V05：新建后的就地改名焦点、刚建出的入场动效标记、删除文件夹确认弹窗（三动作里的删除绝不静默执行）。
  const [renamingStackId, setRenamingStackId] = useState("");
  const [createdStackId, setCreatedStackId] = useState("");
  const [confirmDeleteStack, setConfirmDeleteStack] = useState(null);
  // 搜索命中文件夹内部成员时，浮纸面滚动到对应那张并加一道柔和橙框。
  const [highlightedMemberId, setHighlightedMemberId] = useState("");
  // 自由画笔：工具态在 key 前缀之外单列，颜色取 Flexoki 低饱和色板 + 主色，粗细三档；视口同步给 SVG 叠加层。
  const [penColor, setPenColor] = useState(DEFAULT_PEN_COLOR);
  const [penSize, setPenSize] = useState(DEFAULT_PEN_SIZE);
  const [penViewport, setPenViewport] = useState({ x: 0, y: 0, zoom: 1 });
  const [penDraft, setPenDraft] = useState(null);
  // 拖动卡片时指针悬停的文件夹：合法落点 / 非法原因分开记，互斥，松手或拖离即清。
  const [dropStackId, setDropStackId] = useState("");
  const [dropInvalid, setDropInvalid] = useState(null);
  // 被拖幽灵的标签：位置用 ref 直接写 transform，1:1 跟手无缓动延迟。
  const [dragGhost, setDragGhost] = useState(null);
  const ghostRef = useRef(null);
  // 合法松手吸入：文件夹表面墨晕与缩小落向中心的幽灵动画（纯视觉，数据已在松手瞬间落好）。
  const [inhale, setInhale] = useState(null);
  const [inhaleGhost, setInhaleGhost] = useState(null);
  // V14：文件夹调色圆盘开关、预览态（只改渲染不写盘不入撤销）、短暂橙色确认角标（约 1.6s 自动消失）。
  const [colorWheelOpen, setColorWheelOpen] = useState(false);
  const [folderColorPreview, setFolderColorPreview] = useState(null);
  const [colorConfirm, setColorConfirm] = useState(null);
  // V07：外观面板开关（主题 token 覆写即时生效，可一键恢复默认 Flexoki）。
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  // V09：导出与备份面板开关（⌘/Ctrl+E），以及打开时预选的范围（画布 / 选中卡片）。
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScopeIntent, setExportScopeIntent] = useState("canvas");
  // V13：键鼠帮助面板、右上更多菜单与右下新建菜单的开关（Esc 逐层退出会先收这三层）。
  const [helpOpen, setHelpOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  // F2 让选中的单张卡片进入标题编辑：只递增序号触发对应 CardNode 的一次进入，不碰卡片数据。
  const [cardTitleEdit, setCardTitleEdit] = useState({ id: "", nonce: 0 });

  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const metaRef = useRef(meta);
  const docRef = useRef(docInfo);
  const modeRef = useRef(mode);
  const flowWrapRef = useRef(null);
  const savingRef = useRef(false);
  const saveTimer = useRef(null);
  const toastTimer = useRef(null);
  const toastExitTimer = useRef(null);
  const zoomRef = useRef(100);
  const viewportRef = useRef({ x: 0, y: 0, zoom: 1 });
  const viewportSaveTimer = useRef(null);
  // 首帧相机落位：读入画布后等节点挂载与测量完成才取景 / 还原视口；后台重载时定时器可能先醒而测量未到，
  // 保留待办并在页面可见 / 尺寸就绪时补一次，绝不把“没取景也没测好”的空视口留在旧标签页里。
  const pendingCameraRef = useRef(null);
  const cameraTimerRef = useRef(null);
  const cameraAttemptRef = useRef(0);
  const bootLoadedRef = useRef(false);
  const undoRef = useRef([]);
  const redoRef = useRef([]);
  const toolRef = useRef(tool);
  const spaceToolRef = useRef("");
  const clipboardRef = useRef([]);
  // 系统剪贴板两条通道（按键与粘贴事件）有时同时到：用时间戳去重，避免同一张素材落两份。
  const pasteBoardAtRef = useRef(0);
  const pasteHandledAtRef = useRef(0);
  const searchInputRef = useRef(null);
  const searchQueryRef = useRef("");
  const searchIndexRef = useRef(0);
  // 正在整组拖动的分组：起拖时记下框内成员，拖动期间跟着一起挪。
  const groupDragRef = useRef(null);
  // 最近一次碰过的文件夹：F2 在焦点不在文件夹本体时也能顺着它进入就地改名。
  const lastStackIdRef = useRef("");
  const expandedStackIdRef = useRef("");
  const saveStateRef = useRef("synced");
  // 外部写入轮询：互斥标记避免上一轮未回又发下一轮；被用户选择「先不覆盖」的磁盘版本先压住，避免反复提醒。
  const externalPollBusyRef = useRef(false);
  const externalMutedMtimeRef = useRef(0);
  const externalCopyRef = useRef(externalCopy);
  // 手绘笔画进行中的草稿与橡皮按压状态：用 ref 给指针事件实时读写。
  const penDraftRef = useRef(null);
  const erasingRef = useRef(false);
  // 一次橡皮按压 = 一步撤销：首段擦中时压一次历史，同一次滑动内不再重复压。
  const eraseGestureRef = useRef(null);
  const penOverlayRef = useRef(null);
  const penColorRef = useRef(penColor);
  const penSizeRef = useRef(penSize);
  // 连续点击缩放时以上一次的目标比例为基点累加，不读取过渡中间的半截比例。
  const zoomTargetRef = useRef(null);
  // 独立模式上报实时视口/选中态的防抖定时器（非独立模式不启用）。
  const uiStateTimer = useRef(null);
  const colorConfirmTimer = useRef(null);
  const colorOpenIntentRef = useRef("");
  const exportOpenRef = useRef(false);
  // V13：Esc 逐层栈要读当前各层是否打开，用 ref 避免全局键盘监听闭包拿到旧 state。
  const ctxMenuRef = useRef(null);
  const moreMenuRef = useRef(false);
  const newMenuRef = useRef(false);
  const colorWheelRef = useRef(false);
  const helpRef = useRef(false);
  const appearanceRef = useRef(false);
  const confirmDeleteStackRef = useRef(null);
  const searchOpenRef = useRef(false);
  const spotlightIdRef = useRef("");
  const renamingStackIdRef = useRef("");
  // 刚新建、还没确认名字的空文件夹：Esc 取消时连空壳一起撤掉，不留幽灵空夹。
  const freshFolderIdRef = useRef("");
  const edgeEditRef = useRef(null);
  const sheetIdRef = useRef("");

  nodesRef.current = nodes;
  edgesRef.current = edges;
  metaRef.current = meta;
  docRef.current = docInfo;
  modeRef.current = mode;
  toolRef.current = tool;
  penColorRef.current = penColor;
  penSizeRef.current = penSize;
  searchQueryRef.current = searchQuery;
  searchIndexRef.current = searchIndex;
  expandedStackIdRef.current = expandedStackId;
  saveStateRef.current = saveState;
  externalCopyRef.current = externalCopy;
  exportOpenRef.current = exportOpen;
  ctxMenuRef.current = ctxMenu;
  moreMenuRef.current = moreMenuOpen;
  newMenuRef.current = newMenuOpen;
  colorWheelRef.current = colorWheelOpen;
  helpRef.current = helpOpen;
  appearanceRef.current = appearanceOpen;
  confirmDeleteStackRef.current = confirmDeleteStack;
  searchOpenRef.current = searchOpen;
  spotlightIdRef.current = spotlightId;
  renamingStackIdRef.current = renamingStackId;
  edgeEditRef.current = edgeEdit;
  sheetIdRef.current = sheetId;

  // 宿主右侧 480px 窄栏：缩放下限与全览留白都跟着屏幕走。
  useEffect(() => {
    let wasNarrow = window.innerWidth <= NARROW_MAX;
    const onResize = () => {
      const next = window.innerWidth <= NARROW_MAX;
      setNarrow(next);
      if (next !== wasNarrow) {
        wasNarrow = next;
        // 跨过 560px 只保证窄栏收起，不再在宽屏自动弹出缩略图。
        if (next) setMapOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 底纹偏好写在根节点上：舞台那一层靠它决定要不要铺微点阵。
  useEffect(() => {
    document.documentElement.dataset.bg = bgPattern;
    try {
      localStorage.setItem(BG_PATTERN_KEY, bgPattern);
    } catch {
      /* 存不了只影响下次默认底纹，本轮照常切换 */
    }
  }, [bgPattern]);

  // 画布一挂上就把 --scale 与三档类名定住：首帧不该停在上一轮残留的缩放档位。
  useEffect(() => {
    syncZoomUi(1);
    // 只在挂载时同步一次首帧
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 窄栏一开一关就重排一次视野：不让 1280 的取景框卡在 480 的屏上裁掉两侧。
  const narrowSettled = useRef(false);
  useEffect(() => {
    if (!narrowSettled.current) {
      narrowSettled.current = true;
      return;
    }
    requestFit(160);
  }, [narrow]);

  // 旧标签页 / 后台重载后的唤醒：浏览器会挂起隐藏页的 ResizeObserver 与延时任务，
  // 回到可见或拿到画布尺寸时把还没落定的首帧相机补一次，避免节点停在等测量状态或屏外。
  useEffect(() => {
    const wakePendingCamera = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (!pendingCameraRef.current) return;
      const run = () => {
        if (!pendingCameraRef.current) return;
        cameraAttemptRef.current = 0;
        trySettlePendingCamera();
      };
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        // 双帧：先等浏览器的 ResizeObserver 回调与 React 尺寸回填落一轮。
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(run);
        });
      } else {
        run();
      }
    };
    document.addEventListener("visibilitychange", wakePendingCamera);
    window.addEventListener("pageshow", wakePendingCamera);
    window.addEventListener("focus", wakePendingCamera);
    window.addEventListener("resize", wakePendingCamera);
    return () => {
      document.removeEventListener("visibilitychange", wakePendingCamera);
      window.removeEventListener("pageshow", wakePendingCamera);
      window.removeEventListener("focus", wakePendingCamera);
      window.removeEventListener("resize", wakePendingCamera);
    };
    // 只在挂载时绑定一次，内部只读 ref 与稳定函数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function clearToastExitTimer() {
    clearTimeout(toastExitTimer.current);
    toastExitTimer.current = null;
  }

  function finishToast() {
    clearToastExitTimer();
    setToast("");
    setToastLeaving(false);
  }

  /** 吐司到点后退场：animationend 负责收尾，这里的定时器只做后台标签页兜底。 */
  function beginToastExit() {
    clearToastExitTimer();
    setToastLeaving(true);
    toastExitTimer.current = setTimeout(finishToast, 220);
  }

  function notify(message) {
    const text = String(message || "");
    clearTimeout(toastTimer.current);
    clearToastExitTimer();
    setToast(text);
    setToastLeaving(false);
    setToastSeq((seq) => seq + 1);
    // 2800ms 是提示停留时长，不是动效等待；退场由 animationend 与上面的兜底定时器收口。
    if (text) toastTimer.current = setTimeout(beginToastExit, 2800);
  }

  // V09：打开「导出与备份」面板；入口可预选范围（顶栏默认整个画布，选中胶囊预选选中卡片）。
  function openExportPanel(scope = "canvas") {
    setExportScopeIntent(scope === "selection" ? "selection" : "canvas");
    setShowFiles(false);
    setExportOpen(true);
  }

  // —— V07：外观 token 覆写。localStorage 归 theme-config.js 管；同时镜像到侧车 meta.themeOverrides，导出可带走 ——

  function syncThemeOverrides(nextOverrides, options) {
    const merged = nextOverrides && typeof nextOverrides === "object" ? nextOverrides : readThemeOverrides();
    applyThemeConfig(theme === "dark" ? "dark" : "light", merged);
    const hasAny = Boolean(merged && Object.keys(merged).length);
    setMeta((prev) => {
      const next = { ...prev };
      if (hasAny) next.themeOverrides = merged;
      else delete next.themeOverrides;
      return next;
    });
    markDirty();
    if (options && options.reset) notify("已恢复默认 Flexoki 主题，并清掉画布留存覆写");
  }

  /**
   * 缩放唯一出口：把安全夹紧后的 zoom 写进画布容器 CSS 变量 --scale，
   * 同时切三档互斥类（.zoom-mid / .zoom-far）。卡片、连线、分组框都靠这枚变量反比保清晰。
   */
  function syncZoomUi(zoom) {
    const safeZoom = Math.max(0.15, Number(zoom) || 1);
    const tier = zoomTierOf(safeZoom);
    const wrap = flowWrapRef.current;
    if (wrap) {
      wrap.style.setProperty("--scale", String(safeZoom));
      wrap.classList.toggle("zoom-mid", tier === "mid");
      wrap.classList.toggle("zoom-far", tier === "far");
    }
    const pct = Math.round(safeZoom * 100);
    if (pct !== zoomRef.current) {
      zoomRef.current = pct;
      setZoomPct(pct);
    }
    return tier;
  }

  /** 程序化取景（fitView / setViewport / setCenter）之后回读真实 zoom 与视口再同步一次。 */
  function syncZoomFromFlow() {
    const inst = fitRef.current;
    if (!inst || typeof inst.getZoom !== "function") return;
    syncZoomUi(inst.getZoom());
    if (typeof inst.getViewport === "function") {
      const vp = inst.getViewport();
      if (vp && Number.isFinite(vp.x) && Number.isFinite(vp.y) && Number.isFinite(vp.zoom)) {
        const nextViewport = { x: Number(vp.x), y: Number(vp.y), zoom: Math.min(2, Math.max(0.12, Number(vp.zoom) || 1)) };
        viewportRef.current = nextViewport;
        setPenViewport((prev) => (
          prev.x === nextViewport.x && prev.y === nextViewport.y && prev.zoom === nextViewport.zoom
            ? prev
            : nextViewport
        ));
        scheduleUiStateReport();
      }
    }
  }

  /** 画布测量落定后再回读一次：双请求动画帧确保 --scale 与三档类名绝不失同步。 */
  function syncZoomAfterPaint() {
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      syncZoomFromFlow();
      return;
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        syncZoomFromFlow();
      });
    });
  }

  /** 当前视口五元组（缩放、平移、画布容器宽高）：与 canvas_state.viewport 同形。 */
  function viewportStateNow() {
    const vp = viewportRef.current || {};
    const wrap = flowWrapRef.current;
    return {
      zoom: Math.min(2, Math.max(0.12, Number(vp.zoom) || 1)),
      x: Number.isFinite(vp.x) ? vp.x : 0,
      y: Number.isFinite(vp.y) ? vp.y : 0,
      w: wrap && Number.isFinite(wrap.clientWidth) ? Math.round(wrap.clientWidth) : 0,
      h: wrap && Number.isFinite(wrap.clientHeight) ? Math.round(wrap.clientHeight) : 0,
    };
  }

  /** 独立模式：把当前视口与选中节点上报给本地桥；非独立模式或离线时静默跳过。 */
  function reportUiStateNow() {
    if (modeRef.current !== "live") return;
    // 冲突未处理时不写主画布侧车：连 viewport / selection 也先不碰磁盘。
    if (saveStateRef.current === "conflict") return;
    const canvasPath = docRef.current.canvasPath;
    if (!canvasPath || typeof bridge.reportUiState !== "function") return;
    const selection = nodesRef.current
      .filter((node) => node && node.selected && node.id)
      .map((node) => node.id);
    bridge.reportUiState({ canvasPath, viewport: viewportStateNow(), selection }).catch(() => {});
  }

  /** 视口或选中态变了以后轻量防抖上报，不阻塞交互、不影响离线只读。 */
  function scheduleUiStateReport(delay = 280) {
    if (modeRef.current !== "live") return;
    clearTimeout(uiStateTimer.current);
    uiStateTimer.current = setTimeout(reportUiStateNow, delay);
  }

  /** 把当前视口记到本地存储：仅真实画布、仅在实时模式，演示与夹具一律不记。 */
  function saveViewportNow() {
    if (modeRef.current !== "live") return;
    writeSavedViewport(docRef.current.canvasPath, viewportRef.current);
    reportUiStateNow();
  }

  /** 相机过渡落定后回读真实缩放：React Flow 取景方法返回 Promise 时等它收口，不靠 setTimeout 硬等。 */
  function settleCamera(result) {
    const finish = () => {
      syncZoomFromFlow();
      syncZoomAfterPaint();
    };
    if (result && typeof result.then === "function") result.then(finish, finish);
    else finish();
    return result;
  }

  function snapshot() {
    return {
      nodes: clone(nodesRef.current),
      edges: clone(edgesRef.current),
      meta: clone(metaRef.current),
    };
  }

  function pushHistory() {
    const stack = undoRef.current;
    stack.push(snapshot());
    if (stack.length > 40) stack.shift();
    redoRef.current = [];
    setHistTick((n) => n + 1);
  }

  function restore(state) {
    setNodes(state.nodes);
    setEdges(state.edges);
    setMeta(state.meta);
  }

  function undo() {
    if (!undoRef.current.length) return;
    redoRef.current.push(snapshot());
    restore(undoRef.current.pop());
    setHistTick((n) => n + 1);
    markDirty();
  }

  function redo() {
    if (!redoRef.current.length) return;
    undoRef.current.push(snapshot());
    restore(redoRef.current.pop());
    setHistTick((n) => n + 1);
    markDirty();
  }

  async function saveNow() {
    if (modeRef.current !== "live") return;
    // 外部写入提醒态下暂停自动写盘，等用户明确选择同步磁盘新版或保留自己的编辑。
    if (saveStateRef.current === "external") return;
    const doc = docRef.current;
    if (!doc.canvasPath) return;
    // 并发存盘串行等待间隔（互斥轮询，不是动效等待）。
    while (savingRef.current) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    savingRef.current = true;
    setSaveState("saving");
    try {
      const metaPayload = {
        ...metaRef.current,
        viewport: viewportStateNow(),
        selection: nodesRef.current.filter((node) => node && node.selected && node.id).map((node) => node.id),
      };
      const result = await bridge.saveCanvas({
        canvasPath: doc.canvasPath,
        canvas: toCanvas(nodesRef.current, edgesRef.current),
        meta: metaPayload,
        expectedMtimeMs: doc.mtimeMs,
      });
      if (result && result.conflict) {
        // 默认冲突探测只回报冲突：不落盘、不生副本，主画布路径与当前编辑内容都留着。
        const latestMtime = Number(result.latestMtimeMs);
        if (Number.isFinite(latestMtime) && latestMtime > 0) externalMutedMtimeRef.current = latestMtime;
        setExternalChange(null);
        setConflictPath(result.conflictPath || "");
        setSaveState("conflict");
        return;
      }
      if (result && result.saved) {
        const next = { ...doc, mtimeMs: Number(result.mtimeMs) || doc.mtimeMs };
        docRef.current = next;
        setDocInfo(next);
        externalMutedMtimeRef.current = 0;
        setExternalChange(null);
        setExternalBusy(false);
        setSaveState("synced");
      }
    } catch (err) {
      setSaveState("dirty");
      notify(`写盘失败：${err && err.message ? err.message : err}`);
    } finally {
      savingRef.current = false;
    }
  }

  /** 冲突三选一之「另存我的副本」：显式带 saveConflictCopy 意图落一份副本，当前画布仍指向主画布。 */
  async function saveConflictCopy() {
    if (modeRef.current !== "live" || conflictBusy) return;
    const doc = docRef.current;
    if (!doc.canvasPath) return;
    // 存盘串行等待间隔（互斥轮询，不是动效等待）。
    while (savingRef.current) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    savingRef.current = true;
    setConflictBusy(true);
    try {
      const metaPayload = {
        ...metaRef.current,
        viewport: viewportStateNow(),
        selection: nodesRef.current.filter((node) => node && node.selected && node.id).map((node) => node.id),
      };
      const result = await bridge.saveCanvas({
        canvasPath: doc.canvasPath,
        canvas: toCanvas(nodesRef.current, edgesRef.current),
        meta: metaPayload,
        expectedMtimeMs: doc.mtimeMs,
        saveConflictCopy: true,
      });
      if (result && result.conflict) {
        const copyPath = result.conflictPath || "";
        setConflictPath(copyPath);
        setSaveState("conflict");
        notify(copyPath ? conflictCopy.saved(copyPath) : "没能另存副本：主画布未被覆盖，请稍后重试或选择保留磁盘新版");
        return;
      }
      // 另存副本绝不切换当前画布：这里不 applyLoad、不改 docRef 的 canvasPath。
      if (!result || !result.saved) notify("另存副本没有返回结果：主画布未被覆盖，请稍后重试");
    } catch (err) {
      setConflictBusy(false);
      notify(`另存副本失败：${err && err.message ? err.message : err}`);
    } finally {
      savingRef.current = false;
      setConflictBusy(false);
    }
  }

  /** 冲突三选一之「取消」：收起提示，保留当前编辑内容与主画布路径，不覆盖磁盘主画布。 */
  function cancelConflict() {
    clearTimeout(saveTimer.current);
    setConflictPath("");
    setConflictBusy(false);
    setSaveState("dirty");
    notify(conflictCopy.cancelled);
  }

  function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
    if (modeRef.current !== "live") return;
    // 存盘防抖（不是动效等待）：保留，连续编辑只落最后一次。
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveNow();
    }, delay);
  }

  function markDirty() {
    if (modeRef.current !== "live") return;
    // 外部写入提醒条还在时继续编辑：保持提醒态并暂停自动落盘，绝不拿旧基线覆盖磁盘新版。
    if (saveStateRef.current === "external") {
      clearTimeout(saveTimer.current);
      setSaveState("external");
      return;
    }
    setSaveState("dirty");
    scheduleSave();
  }

  function applyLocal(canvasObj, metaObj, canvasPath) {
    cancelPendingCamera();
    // 本地夹具与独立预览也走同一套读入迁移：旧角色、旧权限名、extensions 在这里收口。
    const cleanMeta = reconcileMeta(canvasObj, metaObj);
    metaRef.current = cleanMeta;
    setMeta(cleanMeta);
    setNodes(toFlowNodes(canvasObj, cleanMeta));
    setEdges(toFlowEdges(canvasObj, cleanMeta));
    docRef.current = { canvasPath, mtimeMs: 0 };
    setDocInfo(docRef.current);
    setPairedCard(null);
    setConflictPath("");
    setConflictBusy(false);
    setExternalChange(null);
    setExternalBusy(false);
    externalMutedMtimeRef.current = 0;
  }

  /** 独立预览里从玄关点进来的画布：单张问题卡起手，纯本地演示态，不写盘。 */
  function openStandaloneCanvas(canvasPath, titleText) {
    const path = canvasPath || `${titleText || "演示画布"}.canvas`;
    const seed = buildAnchorSeed(titleText || baseName(path), []);
    applyLocal({ nodes: seed.nodes, edges: seed.edges }, seed.meta, path);
    setMode("standalone");
    setSaveState("standalone");
    viewportRef.current = { x: 0, y: 0, zoom: 1 };
    requestHome();
  }

  function cancelPendingCamera() {
    pendingCameraRef.current = null;
    cameraAttemptRef.current = 0;
    zoomTargetRef.current = null;
    if (cameraTimerRef.current) {
      clearTimeout(cameraTimerRef.current);
      cameraTimerRef.current = null;
    }
  }

  function scheduleCameraSettle(delay = 90) {
    if (cameraTimerRef.current) {
      clearTimeout(cameraTimerRef.current);
      cameraTimerRef.current = null;
    }
    const pending = pendingCameraRef.current;
    if (!pending) return;
    cameraTimerRef.current = setTimeout(() => {
      cameraTimerRef.current = null;
      if (pendingCameraRef.current !== pending) return;
      trySettlePendingCamera();
    }, delay);
  }

  function retryCameraLater(pending) {
    if (pendingCameraRef.current !== pending) return;
    // 最多连续重试约 20 次（≈3.2 秒）：覆盖标签页刚从后台回到前台、节点测量尚在路上的窗口。
    if (cameraAttemptRef.current >= 20) return;
    cameraAttemptRef.current += 1;
    scheduleCameraSettle(160);
  }

  /** 全览取景入口：登记待办后由 trySettlePendingCamera 统一执行 fitView 并回读缩放。 */
  function requestFit(delay = 90) {
    // 等节点挂载后一次性取景（布局调度，不是动画硬等）；取景本身是瞬时态。
    pendingCameraRef.current = { kind: "fit" };
    cameraAttemptRef.current = 0;
    scheduleCameraSettle(delay);
  }

  /**
   * 首帧相机落位：等容器有尺寸、页面可见且节点测量可用后再 fitView / setViewport。
   * 后台标签页里 ResizeObserver 回调会被浏览器挂起，fitView 找不到已测节点时会 resolve(false)，
   * 这里把待办留到页面可见时（visibilitychange / pageshow / focus / resize）再补一次。
   */
  function trySettlePendingCamera() {
    const pending = pendingCameraRef.current;
    if (!pending) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const inst = fitRef.current;
    const wrap = flowWrapRef.current;
    const viewW = wrap && Number.isFinite(wrap.clientWidth) ? wrap.clientWidth : 0;
    const viewH = wrap && Number.isFinite(wrap.clientHeight) ? wrap.clientHeight : 0;
    if (!inst || viewW <= 0 || viewH <= 0) {
      retryCameraLater(pending);
      return;
    }
    if (pending.kind === "restore") {
      const safe = sanitizeViewport(pending.viewport);
      const visibleNodes = nodesRef.current.filter((node) => node && !node.hidden);
      // 记忆里的视口已把全部节点甩出屏外（或本身不合法）：不把空画布留给人，退回全览。
      if (!safe || (visibleNodes.length > 0 && !viewportShowsAnyNode(safe, visibleNodes, { w: viewW, h: viewH }))) {
        pendingCameraRef.current = { kind: "fit" };
        trySettlePendingCamera();
        return;
      }
      if (pendingCameraRef.current !== pending) return;
      pendingCameraRef.current = null;
      cameraAttemptRef.current = 0;
      inst.setViewport(safe, { duration: motionDuration(0) });
      syncZoomFromFlow();
      syncZoomAfterPaint();
      return;
    }
    // 窄栏给更小的留白：宁可整张图缩小，也不让两侧节点被裁在屏幕外。
    const padding = window.innerWidth <= NARROW_MAX ? 0.18 : 0.3;
    let result;
    try {
      result = inst.fitView({ padding, duration: motionDuration(0), maxZoom: 1 });
    } catch (err) {
      retryCameraLater(pending);
      return;
    }
    if (result && typeof result.then === "function") {
      result.then((settled) => {
        if (pendingCameraRef.current !== pending) return;
        if (!settled) {
          retryCameraLater(pending);
          return;
        }
        pendingCameraRef.current = null;
        cameraAttemptRef.current = 0;
        syncZoomFromFlow();
        syncZoomAfterPaint();
      }, () => {
        retryCameraLater(pending);
      });
      return;
    }
    pendingCameraRef.current = null;
    cameraAttemptRef.current = 0;
    syncZoomFromFlow();
    syncZoomAfterPaint();
  }

  /** 还原记忆里的视口并立刻同步 --scale 与三档类名。 */
  function restoreViewport(viewport, delay = 90) {
    const safe = sanitizeViewport(viewport);
    if (!safe) {
      requestFit(delay);
      return;
    }
    pendingCameraRef.current = { kind: "restore", viewport: safe };
    cameraAttemptRef.current = 0;
    viewportRef.current = { x: safe.x, y: safe.y, zoom: safe.zoom };
    // 等画布挂载后还原视口（布局调度，不是动画硬等）；是否真能看到节点在落位前再校验。
    scheduleCameraSettle(delay);
  }

  /** 全览：过渡由取景 Promise 收口，落定后再回读真实缩放，顶栏百分比与标题档位不失真。 */
  function fitAll() {
    cancelPendingCamera();
    const result = fitRef.current?.fitView({ padding: narrow ? 0.18 : 0.3, duration: motionDuration(260) });
    settleCamera(result);
  }

  function resetZoom() {
    cancelPendingCamera();
    const result = fitRef.current?.zoomTo(1, { duration: motionDuration(220) });
    settleCamera(result);
  }

  /**
   * 右下角缩放胶囊的放大 / 缩小：统一按同一枚步进（×1.25 / ÷1.25）走，夹在画布缩放下限与 2 倍之间。
   * 连点时以上一次的目标比例为基点继续累加，不读过渡中间的半截比例，点击跟手且每步变化清晰。
   */
  function zoomBy(direction) {
    const inst = fitRef.current;
    if (!inst || typeof inst.zoomTo !== "function") return;
    const previousTarget = zoomTargetRef.current;
    cancelPendingCamera();
    const current = typeof inst.getZoom === "function" ? Number(inst.getZoom()) || 1 : 1;
    const base = Number.isFinite(previousTarget) ? previousTarget : current;
    const next = stepZoom(base, direction, zoomBoundsFor(narrow));
    if (Math.abs(next - base) < 0.001) return;
    zoomTargetRef.current = next;
    const result = inst.zoomTo(next, { duration: motionDuration(220) });
    const finish = () => {
      if (zoomTargetRef.current === next) zoomTargetRef.current = null;
      syncZoomFromFlow();
      syncZoomAfterPaint();
    };
    if (result && typeof result.then === "function") result.then(finish, finish);
    else finish();
  }

  /**
   * 单张问题卡起手：不居中摆一块孤岛，而是把问题卡落到左上可读位，右边留白等卡片长出来。
   * 旧病是首帧整块 fitView 缩到 29%–42%，这里改成按问题卡反推平移与缩放：
   * 桌面端恒为 100%，窄栏让问题卡宽度吃掉大半屏，最小也保 78%。
   */
  function requestHome(delay = 200) {
    cancelPendingCamera();
    // 等问题卡挂载后落位（布局调度，不是动画硬等）；相机一步到位。
    setTimeout(() => {
      const inst = fitRef.current;
      if (!inst) return;
      const cards = nodesRef.current.filter((node) => node.type !== "frame" && !node.hidden);
      const anchor = cards.find((node) => {
        const entry = (metaRef.current.nodesMeta || {})[node.id] || {};
        return entry.role === "problem" || node.data?.role === "problem";
      }) || cards[0];
      if (!anchor) {
        const homeViewport = { x: 0, y: 0, zoom: 1 };
        inst.setViewport(homeViewport, { duration: motionDuration(0) });
        viewportRef.current = { ...homeViewport };
        syncZoomFromFlow();
        syncZoomAfterPaint();
        return;
      }
      const size = sizeOf(anchor);
      const isNarrow = window.innerWidth <= NARROW_MAX;
      const viewW = flowWrapRef.current ? flowWrapRef.current.clientWidth : window.innerWidth;
      // 窄栏：卡宽占满可视区减去两侧留白；宽卡也至少保 0.78，不缩成豆腐块。
      const readable = Math.max(0.78, Math.min(1, (viewW - 48) / Math.max(240, size.w)));
      const zoom = isNarrow ? Number(readable.toFixed(2)) : 1;
      const left = isNarrow ? 24 : 72;
      const top = isNarrow ? 116 : 84;
      const homeViewport = {
        x: Math.round(left - anchor.position.x * zoom),
        y: Math.round(top - anchor.position.y * zoom),
        zoom,
      };
      inst.setViewport(homeViewport, { duration: motionDuration(0) });
      viewportRef.current = { ...homeViewport };
      syncZoomFromFlow();
      syncZoomAfterPaint();
    }, delay);
  }

  function applyLoad(result, options = {}) {
    cancelPendingCamera();
    const rawCanvas = (result && result.canvas) || { nodes: [], edges: [] };
    let nextMeta = result && result.meta && typeof result.meta === "object"
      ? result.meta
      : createEmptyMeta();
    if (!nextMeta.nodesMeta) nextMeta.nodesMeta = {};
    if (!nextMeta.edgesMeta) nextMeta.edgesMeta = {};
    if (!Array.isArray(nextMeta.proposals)) nextMeta.proposals = [];

    let canvasObj = rawCanvas;
    let seeded = false;
    if (!Array.isArray(canvasObj.nodes) || canvasObj.nodes.length === 0) {
      // 起手铁律：空白画布只出 1 张偏左问题卡（problem），绝不默认铺六分区。
      const seed = buildAnchorSeed();
      canvasObj = { nodes: seed.nodes, edges: [] };
      nextMeta = seed.meta;
      seeded = true;
    }
    // 读入统一迁移：旧角色、旧权限档与 extensions 都在这层收口，后续渲染只认规范字段。
    nextMeta = reconcileMeta(canvasObj, nextMeta);

    const nextDoc = {
      canvasPath: (result && result.canvasPath) || docRef.current.canvasPath,
      mtimeMs: Number(result && result.mtimeMs) || 0,
    };
    // 换画布前先把上一张真实画布的视口记下来，回来时还能落到原处。
    if (docRef.current.canvasPath && docRef.current.canvasPath !== nextDoc.canvasPath) {
      saveViewportNow();
    }
    docRef.current = nextDoc;
    setDocInfo(nextDoc);
    // 服务端读取画布时顺手带回配对知识卡：零额外请求就能判断首收还是修订。
    if (result && Object.prototype.hasOwnProperty.call(result, "pairedCard") && result.pairedCard !== undefined) {
      const paired = result.pairedCard;
      setPairedCard(paired && paired.cardPath
        ? {
          cardPath: paired.cardPath,
          version: paired.version || "v1.0",
          versions: Array.isArray(paired.versions) ? paired.versions : [],
        }
        : null);
    }
    setMeta(nextMeta);
    setNodes(toFlowNodes(canvasObj, nextMeta));
    setEdges(toFlowEdges(canvasObj, nextMeta));
    setConflictPath("");
    setConflictBusy(false);
    setExternalChange(null);
    setExternalBusy(false);
    externalMutedMtimeRef.current = 0;
    setSaveState("synced");
    setMode("live");
    if (!options.keepHistory) {
      undoRef.current = [];
      redoRef.current = [];
      setHistTick((n) => n + 1);
    }
    // 牌堆成叠、拆叠、叠入会顺手刷一遍盘面：默认取景与视野复位会把人的上下文拉走，这类刷新显式跳过。
    if (options.skipFit) {
      syncZoomAfterPaint();
      return;
    }
    setExpandedStackId("");
    setSheetId("");
    // 重开同一张真实画布优先还原上次视口并同步 --scale；没有本地记忆时回读 .meta.json 里持久化的视口，再兜底取景。
    const savedViewport = !seeded && options.restoreViewport !== false
      ? sanitizeViewport(readSavedViewport(nextDoc.canvasPath) || nextMeta.viewport)
      : null;
    if (savedViewport) restoreViewport(savedViewport, 90);
    else requestFit();
    scheduleUiStateReport(420);
    if (seeded) {
      // 单张问题卡起手要落盘：这是新建画布的唯一默认内容。
      requestHome(120);
      // 让新建画布的本地状态先提交再落盘（调度，不是动效等待）。
      setTimeout(() => saveNow(), 60);
    }
  }

  async function loadCanvas(canvasPath) {
    const result = await bridge.loadCanvas(canvasPath);
    applyLoad(result);
    setShowFiles(false);
  }

  /**
   * 启动加载：URL 的 canvas 参数 → sessionStorage 兜底 → 默认画布。
   * 指定画布在磁盘上找不到 / 读取失败时给出明确提示，清掉无效 URL 参数后安全回退默认画布。
   */
  async function loadInitialCanvas() {
    const wanted = parseInitialCanvasPath(
      typeof location !== "undefined" ? location.search : "",
      readSessionCanvasPath(),
    );
    if (wanted) {
      let missing = false;
      if (typeof bridge.checkCanvasVersion === "function") {
        try {
          const version = await bridge.checkCanvasVersion(wanted);
          if (version && version.exists === false) missing = true;
        } catch {
          /* 版本端点不可用时交给下面的真实读取判定 */
        }
      }
      if (!missing) {
        try {
          const result = await bridge.loadCanvas(wanted);
          // mtimeMs > 0 才算磁盘上真实存在的画布；缺失文件返回 0，绝不把空壳当新画布起手保存。
          if (result && Number(result.mtimeMs) > 0) {
            bootLoadedRef.current = true;
            setBootError("");
            applyLoad(result);
            return result;
          }
          missing = true;
        } catch {
          missing = true;
        }
      }
      if (missing) {
        // 找不到画布时提示“找不到画布 xxx，已回到默认画布”，并清掉无效的 canvas 参数。
        notify(missingCanvasNotice(wanted));
        persistCanvasLocation("");
      }
    }
    const result = await bridge.loadCanvas();
    bootLoadedRef.current = true;
    setBootError("");
    applyLoad(result);
    return result;
  }

  /**
   * 独立模式轮询磁盘版本：外部写入后，干净态自动同步最新画布；
   * 有未保存改动时立刻切换为提醒态并停下自动保存，绝不静默覆盖用户编辑。
   */
  async function pollCanvasVersion() {
    if (modeRef.current !== "live") return;
    if (!bridge.httpMode || typeof bridge.checkCanvasVersion !== "function") return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (externalPollBusyRef.current || savingRef.current) return;
    const state = saveStateRef.current;
    if (state === "conflict" || state === "saving" || state === "external") return;
    const docs = docRef.current;
    const canvasPath = docs && docs.canvasPath;
    if (!canvasPath) return;
    externalPollBusyRef.current = true;
    try {
      const version = await bridge.checkCanvasVersion(canvasPath);
      if (!version) return;
      if (modeRef.current !== "live") return;
      if (docRef.current.canvasPath !== canvasPath) return;
      if (typeof document !== "undefined" && document.hidden) return;
      const plan = planExternalSync({
        saveState: saveStateRef.current,
        version,
        currentMtimeMs: docRef.current.mtimeMs,
        toleranceMs: EXTERNAL_MTIME_TOLERANCE_MS,
        mutedMtimeMs: externalMutedMtimeRef.current,
      });
      if (plan === "auto") {
        const fresh = await bridge.loadCanvas(canvasPath);
        if (modeRef.current !== "live" || docRef.current.canvasPath !== canvasPath) return;
        if (!fresh || !(Number(fresh.mtimeMs) > 0)) return;
        // 载入期间用户开始编辑：改为提醒，绝不覆盖当前改动。
        if (saveStateRef.current !== "synced") {
          clearTimeout(saveTimer.current);
          const now = saveStateRef.current;
          if (now !== "conflict" && now !== "saving") {
            setExternalChange({
              canvasPath,
              diskMtimeMs: Number(version.mtimeMs) || 0,
              diskSize: Number(version.size) || 0,
            });
            setSaveState("external");
          }
          return;
        }
        // 干净态自动同步提示：检测到外部写入，已自动同步最新画布。
        applyLoad(fresh, { keepHistory: true });
        notify(externalCopyRef.current.autoSynced);
      } else if (plan === "prompt") {
        const current = saveStateRef.current;
        if (current === "conflict" || current === "saving" || current === "external") return;
        clearTimeout(saveTimer.current);
        setExternalChange({
          canvasPath,
          diskMtimeMs: Number(version.mtimeMs) || 0,
          diskSize: Number(version.size) || 0,
        });
        setSaveState("external");
      }
    } catch {
      /* 轮询失败静默跳过：端点暂不可用不打断当前编辑 */
    } finally {
      externalPollBusyRef.current = false;
    }
  }

  function selectNode(nodeId) {
    setNodes((prev) => prev.map((node) => ({ ...node, selected: node.id === nodeId })));
    cancelPendingCamera();
    settleCamera(fitRef.current?.fitView({ nodes: [{ id: nodeId }], duration: motionDuration(260), padding: 1.6, maxZoom: 1.15 }));
  }

  function focusNodes(ids) {
    const list = (ids || []).filter(Boolean).map((id) => ({ id }));
    setNodes((prev) => prev.map((node) => ({ ...node, selected: list.some((item) => item.id === node.id) })));
    if (list.length) {
      cancelPendingCamera();
      settleCamera(fitRef.current?.fitView({ nodes: list, duration: motionDuration(260), padding: 1.2, maxZoom: 1.1 }));
    }
  }

  async function resolveProposal(proposalId, decision) {
    const proposal = (metaRef.current.proposals || []).find((item) => item.id === proposalId);
    if (!proposal) return;
    if (modeRef.current !== "live") {
      pushHistory();
      if (decision === "accept") {
        setNodes((prev) => prev.map((node) => (
          node.id === proposal.targetNodeId
            ? { ...node, data: { ...node.data, text: proposal.afterText, proposal: null } }
            : node
        )));
      } else {
        setNodes((prev) => prev.map((node) => (
          node.id === proposal.targetNodeId ? { ...node, data: { ...node.data, proposal: null } } : node
        )));
      }
      setMeta((prev) => ({ ...prev, proposals: prev.proposals.filter((item) => item.id !== proposalId) }));
      notify(decision === "accept" ? "已印入（独立预览不写盘）" : "已掀开，原卡未动");
      return;
    }
    try {
      await saveNow();
      // 印入 / 掀开写入前先记一步应用前快照：撤销能回到原卡正文与未批准状态，重做再印回来。
      pushHistory();
      const result = await bridge.applyLayoutOps({
        canvasPath: docRef.current.canvasPath,
        expectedMtimeMs: docRef.current.mtimeMs,
        actor: "human",
        ops: [{ op: "resolveProposal", proposalId, decision }],
      });
      if (result && result.saved) {
        docRef.current = { ...docRef.current, mtimeMs: Number(result.mtimeMs) || docRef.current.mtimeMs };
        setDocInfo(docRef.current);
        const fresh = await bridge.loadCanvas(docRef.current.canvasPath);
        applyLoad(fresh, { keepHistory: true });
        notify(decision === "accept" ? "提案已印入，卡片正文已落盘" : "已掀开：原卡一字未动");
      }
    } catch (err) {
      notify(`提案处理失败：${err && err.message ? err.message : err}`);
    }
  }

  async function setPermission(target) {
    const nextMode = normalizePermissionMode(target);
    if (nextMode !== target) {
      notify("权限只剩两档：自动 / 需确认");
      return;
    }
    if (normalizePermissionMode(metaRef.current.permissionMode) === nextMode) return;
    pushHistory();
    setMeta((prev) => ({ ...prev, permissionMode: nextMode }));
    if (modeRef.current !== "live") {
      notify(`权限切到「${PERMISSION_LABEL[target]}」（独立预览不写盘）`);
      return;
    }
    try {
      const result = await bridge.applyLayoutOps({
        canvasPath: docRef.current.canvasPath,
        expectedMtimeMs: docRef.current.mtimeMs,
        actor: "human",
        ops: [{ op: "setPermission", mode: nextMode }],
      });
      if (result && result.saved) {
        docRef.current = {
          ...docRef.current,
          mtimeMs: Number(result.mtimeMs) || docRef.current.mtimeMs,
        };
        setDocInfo(docRef.current);
        setMeta((prev) => ({ ...prev, permissionMode: result.permissionMode || target }));
        setSaveState("synced");
        notify(`权限切到「${PERMISSION_LABEL[result.permissionMode || target]}」`);
      }
    } catch (err) {
      notify(`切档失败：${err && err.message ? err.message : err}`);
    }
  }

  function updateText(nodeId, text) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    if (isLockedId(nodeId)) {
      notify("这张卡已锁定：先解锁再改正文");
      return;
    }
    const beforeText = String(node.data?.text ?? "");
    const nextText = String(text ?? "");
    // 数据层兜底：正文清空或只剩空白时绝不静默覆盖，保留原文本并给轻提示。
    if (!nextText.trim() && beforeText.trim()) {
      notify(INLINE_EMPTY_NOTICE);
      return;
    }
    // 字没变就不动撤销栈：一次完整编辑只压一步历史，未改动不压多余帧。
    if (nextText === beforeText) return;
    pushHistory();
    // 上游一改，直接下游立刻亮角标：不等人自己想起来「上面那行字变过」。
    const downstream = edgesRef.current
      .filter((edge) => edge.source === nodeId && edge.target !== nodeId)
      .map((edge) => edge.target);
    setNodes((prev) => prev.map((node) => {
      if (node.id === nodeId) {
        const next = { ...node, data: { ...node.data, text } };
        // 保存正文绝不重算已有节点的高度：卡片保持当前已排版的宽高，不会突然撑高压住邻居。
        // 只有缺高（从未排版过）的节点才给一个安全兜底高度。
        const currentHeight = Number(node.height || node.style?.height);
        if (!Number.isFinite(currentHeight) || currentHeight <= 0) {
          const width = Number(node.width || node.style?.width) || 360;
          const height = Math.max(CARD_HEIGHT_MIN, Math.min(CARD_HEIGHT_MAX, estimateHeight(text, width)));
          next.style = { ...node.style, height };
          next.height = height;
        }
        return next;
      }
      if (downstream.includes(node.id)) {
        return { ...node, data: { ...node.data, stale: true } };
      }
      return node;
    }));
    setMeta((prev) => {
      const nodesMeta = { ...prev.nodesMeta };
      // 本人经界面改了正文：记上 humanEdited，机器人之后不得静默覆盖。
      nodesMeta[nodeId] = { ...(nodesMeta[nodeId] || {}), humanEdited: true };
      for (const id of downstream) nodesMeta[id] = { ...(nodesMeta[id] || {}), stale: true };
      return { ...prev, nodesMeta };
    });
    markDirty();
  }

  /** 按需手动适配内容高度：只在人点「适配内容高度」时改这一张卡，保存正文从不自动撑高。 */
  function fitNodeHeight(nodeId) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    if (isLockedId(nodeId)) {
      notify("这张卡已锁定：先解锁再适配高度");
      return;
    }
    const width = Math.max(240, Math.min(760, Number(node.width || node.style?.width) || 360));
    const text = String(node.data?.text || "");
    const height = Math.max(CARD_HEIGHT_MIN, Math.min(CARD_HEIGHT_MAX, estimateHeight(text, width)));
    pushHistory();
    setNodes((prev) => prev.map((item) => (
      item.id === nodeId
        ? {
          ...item,
          height,
          style: { ...item.style, height },
          data: { ...item.data, heightLocked: true },
        }
        : item
    )));
    setMeta((prev) => ({
      ...prev,
      nodesMeta: {
        ...prev.nodesMeta,
        [nodeId]: { ...(prev.nodesMeta[nodeId] || {}), heightLocked: true },
      },
    }));
    markDirty();
    notify(`已按内容适配高度：${height}（只改这一张卡，不会压到邻居）`);
  }

  /**
   * 改标题：单行标题只落 .meta.json，.canvas 里仍是那段纯正文。
   * 老卡没有独立标题时，若首行是 # 标题行，改名后把它挪进侧车，避免同一句话念两遍。
   */
  function updateTitle(nodeId, nextTitle) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    const entry = (metaRef.current.nodesMeta || {})[nodeId] || {};
    if (entry.locked === true) {
      notify("这张卡已锁定：先解锁再改标题");
      return;
    }
    const value = String(nextTitle || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const hadTitle = Boolean(String(entry.title || "").trim());
    if (value === String(entry.title || "") && value === String(node.data?.title || "")) return;
    pushHistory();
    let text = String(node.data?.text || "");
    if (value && !hadTitle) {
      // 老卡首行在当标题念。只有明确的 # 标题行才挪进侧车，避免标题与正文念两遍；
      // 纯正文首行一个字都不删，改名后它继续留在正文里。
      const lines = text.split("\n");
      const idx = lines.findIndex((line) => line.trim());
      if (idx >= 0 && /^#+\s/.test(lines[idx].trim())) {
        text = lines.slice(idx + 1).join("\n").replace(/^\n+/, "");
      }
    }
    setNodes((prev) => prev.map((item) => (
      item.id === nodeId
        ? { ...item, data: { ...item.data, title: value, text } }
        : item
    )));
    setMeta((prev) => {
      const nodesMeta = { ...prev.nodesMeta };
      const next = { ...(nodesMeta[nodeId] || {}), humanEdited: true };
      if (value) next.title = value;
      else delete next.title;
      nodesMeta[nodeId] = next;
      return { ...prev, nodesMeta };
    });
    markDirty();
  }

  // —— V07：媒体卡标题 / 说明就地保存与替换文件（全部走锁卡守卫 + pushHistory） ——

  /** 更新媒体卡侧车 meta.title / meta.caption，并同步到当前视图节点；空值删字段。 */
  function updateMediaMeta(nodeId, patch) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node || (node.type !== "media" && node.type !== "file")) return false;
    if (isLockedId(nodeId)) {
      notify("这张卡已锁定：先解锁再改标题和说明");
      return false;
    }
    const entry = (metaRef.current.nodesMeta || {})[nodeId] || {};
    const prevTitle = cardTitleOf(node.data?.title ?? entry.title ?? "");
    const prevCaption = cardCaptionOf(node.data?.caption ?? entry.caption ?? "");
    const has = (key) => Boolean(patch) && Object.prototype.hasOwnProperty.call(patch, key);
    const nextTitle = has("title") ? cardTitleOf(patch.title) : prevTitle;
    const nextCaption = has("caption") ? cardCaptionOf(patch.caption) : prevCaption;
    if (nextTitle === prevTitle && nextCaption === prevCaption) return false;
    pushHistory();
    setNodes((prev) => prev.map((item) => (
      item.id === nodeId
        ? { ...item, data: { ...item.data, title: nextTitle, caption: nextCaption } }
        : item
    )));
    setMeta((prev) => {
      const nodesMeta = { ...prev.nodesMeta };
      const nextEntry = { ...(nodesMeta[nodeId] || {}), humanEdited: true };
      if (nextTitle) nextEntry.title = nextTitle;
      else delete nextEntry.title;
      if (nextCaption) nextEntry.caption = nextCaption;
      else delete nextEntry.caption;
      nodesMeta[nodeId] = nextEntry;
      return { ...prev, nodesMeta };
    });
    markDirty();
    return true;
  }

  /**
   * 替换媒体卡文件：选择本地文件 → app_import_asset 安全导入到 assets/ → 只换这条节点的 file。
   * 旧文件原样留在 assets/，不删不改，其他引用同一文件的卡片继续可读；整步进撤销栈。
   */
  async function replaceMediaFile(nodeId, file) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node || (node.type !== "media" && node.type !== "file")) {
      return { ok: false, reason: "not-media" };
    }
    if (isLockedId(nodeId)) {
      notify("这张卡已锁定：先解锁再换文件");
      return { ok: false, reason: "locked" };
    }
    if (!file) return { ok: false, reason: "missing-file" };
    const canWrite = modeRef.current === "live" || Boolean(bridge && bridge.httpMode);
    if (!canWrite) {
      notify("独立预览：替换文件要接上宿主或 npm run standalone 才会落盘");
      return { ok: false, reason: "readonly" };
    }
    const name = String(file.name || "");
    if (!IMPORTABLE_RE.test(name)) {
      notify(`这个文件不能替换当前卡片：${unsupportedFormatMessage([name])}`);
      return { ok: false, reason: "unsupported" };
    }
    try {
      const base64 = await fileToBase64(file);
      const imported = await bridge.importAsset({
        filename: name,
        mimeType: file.type || "",
        base64,
        canvasPath: docRef.current.canvasPath,
      });
      if (!imported || !imported.filePath) throw new Error("导入没有返回路径");
      // 导入期间节点可能被删或被锁：落盘前用最新 ref 再核对一次。
      const latest = nodesRef.current.find((item) => item.id === nodeId);
      if (!latest) return { ok: false, reason: "missing-node" };
      if (isLockedId(nodeId)) {
        notify("这张卡已锁定：先解锁再换文件");
        return { ok: false, reason: "locked" };
      }
      const prevFile = String(latest.data?.file || "");
      if (prevFile === imported.filePath) {
        notify("新文件和当前文件路径相同，未替换");
        return { ok: false, reason: "same" };
      }
      pushHistory();
      setNodes((prev) => prev.map((item) => (
        item.id === nodeId
          ? { ...item, data: { ...item.data, file: imported.filePath, bytes: imported.bytes } }
          : item
      )));
      markDirty();
      notify(`已替换为 ${imported.filePath.split("/").pop() || imported.filePath}：旧文件仍留在 assets/，可撤销`);
      return { ok: true, filePath: imported.filePath };
    } catch (err) {
      const reason = err && err.message ? err.message : String(err);
      notify(`替换失败，原文件保持不变：${reason}`);
      return { ok: false, reason };
    }
  }

  // —— V07：文件夹内置图标（白名单 8 枚，存侧车 meta.folderIcon） ——

  function setFolderIcon(stackId, iconId) {
    const entry = (metaRef.current.nodesMeta || {})[stackId] || {};
    if (entry.locked === true) {
      notify("这个文件夹已锁定：先解锁再改图标");
      return false;
    }
    const plan = planFolderIconSet(metaRef.current, { stackId, icon: iconId });
    if (!plan.ok) {
      if (plan.invalid) notify("这个图标不在内置清单里：请从 8 枚线性图标里选");
      else notify("找不到这个文件夹：可能已经被拆开或删除");
      return false;
    }
    if (!plan.changed) return false;
    pushHistory();
    setMeta(plan.meta);
    setNodes((prev) => prev.map((node) => (
      node.id === stackId ? { ...node, data: { ...node.data, folderIcon: plan.icon } } : node
    )));
    markDirty();
    notify(plan.icon ? `文件夹图标已改为「${folderIconById(plan.icon).label}」` : "文件夹已恢复标准图标");
    return true;
  }

  /**
   * 手拉四角四边改尺寸：宽高落到 snap8 网格，最小 240×120，
   * 并在元数据里记 heightLocked：从这一刻起改字不再强行把高度缩回去。
   */
  function resizeNode(nodeId, params) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    if (isLockedId(nodeId)) {
      notify("这张卡已锁定：先解锁再改大小");
      return;
    }
    const px = Number(params && params.x);
    const py = Number(params && params.y);
    const pw = Number(params && params.width);
    const ph = Number(params && params.height);
    const width = Math.max(240, snap8(Number.isFinite(pw) ? pw : (Number(node.width || node.style?.width) || 320)));
    const height = Math.max(120, Math.min(960, snap8(Number.isFinite(ph) ? ph : (Number(node.height || node.style?.height) || 200))));
    const x = snap8(Number.isFinite(px) ? px : node.position.x);
    const y = snap8(Number.isFinite(py) ? py : node.position.y);
    pushHistory();
    setNodes((prev) => prev.map((item) => (
      item.id === nodeId
        ? {
          ...item,
          position: { x, y },
          width,
          height,
          style: { ...item.style, width, height },
          data: { ...item.data, heightLocked: true },
        }
        : item
    )));
    setMeta((prev) => ({
      ...prev,
      nodesMeta: {
        ...prev.nodesMeta,
        [nodeId]: { ...(prev.nodesMeta[nodeId] || {}), heightLocked: true },
      },
    }));
    markDirty();
    notify(`已定尺寸 ${width}×${height}：之后改字不再自动缩高`);
  }

  /** 下游确认过上游改动：角标消失，随防抖一起落盘。 */
  function confirmStale(nodeId) {
    pushHistory();
    setNodes((prev) => prev.map((node) => (
      node.id === nodeId ? { ...node, data: { ...node.data, stale: false } } : node
    )));
    setMeta((prev) => ({
      ...prev,
      nodesMeta: { ...prev.nodesMeta, [nodeId]: { ...(prev.nodesMeta[nodeId] || {}), stale: false } },
    }));
    markDirty();
    notify("已确认这次上游改动");
  }

  function toggleLock(nodeId) {
    const entry = (metaRef.current.nodesMeta || {})[nodeId] || {};
    const nextLocked = !entry.locked;
    pushHistory();
    setNodes((prev) => prev.map((node) => (
      node.id === nodeId ? { ...node, data: { ...node.data, locked: nextLocked } } : node
    )));
    setMeta((prev) => ({
      ...prev,
      nodesMeta: { ...prev.nodesMeta, [nodeId]: { ...(prev.nodesMeta[nodeId] || {}), locked: nextLocked } },
    }));
    markDirty();
    notify(nextLocked ? "已锁定：AI 物理改不动这张卡" : "已解锁：AI 可以提案改它了");
  }

  /**
   * T10-3：一键折叠 / 展开整组餐垫。
   * 折叠时把分组矩形收入 .canvas.meta.json（foldedGeometry），界面只留带计数的紧凑标题条；
   * 展开时从侧车快照原样恢复分组位置与尺寸，内部节点坐标与尺寸全程不动。
   */
  function toggleGroupFold(groupId) {
    const plan = planGroupFold(nodesRef.current, metaRef.current, groupId);
    if (!plan || !plan.ok) {
      notify("找不到这个分组：可能已被删除或还在文件夹里");
      return false;
    }
    pushHistory();
    const geo = plan.nextGroupGeometry;
    setNodes((prev) => prev.map((item) => (
      item.id === groupId
        ? {
          ...item,
          position: { x: geo.x, y: geo.y },
          width: geo.width,
          height: geo.height,
          style: { ...item.style, width: geo.width, height: geo.height },
          data: { ...item.data, folded: plan.collapsed, foldedCount: plan.count },
        }
        : item
    )));
    setMeta(plan.nextMeta);
    markDirty();
    notify(plan.collapsed
      ? `已折叠整组：${plan.count} 项收成紧凑标题条，展开原样恢复位置与尺寸`
      : `已展开整组：${plan.count} 项回到原位与原尺寸`);
    return true;
  }

  /** T10-3：非焦点降权（muted）。静息半透明，悬停或选中时界面回到满清晰。 */
  function toggleMuted(nodeId) {
    const node = nodesRef.current.find((item) => item && item.id === nodeId);
    if (!node) return false;
    if (node.type === "frame") {
      notify("分组餐垫不走降权：想退后就直接折叠整组");
      return false;
    }
    const entry = (metaRef.current.nodesMeta || {})[nodeId] || {};
    const nextMuted = entry.muted !== true;
    pushHistory();
    setNodes((prev) => prev.map((item) => (
      item.id === nodeId ? { ...item, data: { ...item.data, muted: nextMuted } } : item
    )));
    setMeta((prev) => {
      const nextEntry = { ...(prev.nodesMeta[nodeId] || {}) };
      if (nextMuted) nextEntry.muted = true;
      else delete nextEntry.muted;
      return { ...prev, nodesMeta: { ...prev.nodesMeta, [nodeId]: nextEntry } };
    });
    markDirty();
    notify(nextMuted ? "已降权：静息半透明，悬停或选中恢复清晰" : "已取消降权：恢复正常显示");
    return true;
  }

  function updateEdgeLabel(edgeId, label) {
    pushHistory();
    setEdges((prev) => prev.map((edge) => (
      edge.id === edgeId ? { ...edge, data: { ...edge.data, label } } : edge
    )));
    markDirty();
  }

  // —— 卡面颜色、删卡、连线走向与删除：全部走同一条守卫（锁卡不可改不可删） ——

  function isLockedId(nodeId) {
    return ((metaRef.current.nodesMeta || {})[nodeId] || {}).locked === true;
  }

  /** 写官方 JSON Canvas 的 color 字段：空串等于把颜色拿掉。 */
  function setNodeColor(nodeId, color) {
    if (isLockedId(nodeId)) {
      notify("这张卡已锁定：先解锁再改色");
      return;
    }
    const value = String(color || "");
    pushHistory();
    setNodes((prev) => prev.map((node) => (
      node.id === nodeId ? { ...node, data: { ...node.data, color: value } } : node
    )));
    markDirty();
  }

  // —— V14：文件夹 18 色调色（T18 已泛化为普通卡 / 问题卡 / 文件夹 / 混合选择统一调色） ——
  // —— T18：统一调色（普通卡 / 问题卡 / 文件夹 / 混合选择共用底部色轮）。一次调色只压一步撤销 ——

  /** 预览态：只改渲染层，不写盘、不入撤销栈；null 表示回到已提交色。 */
  function handleFolderColorPreview(colorIds, next) {
    const ids = Array.isArray(colorIds) ? colorIds.filter(Boolean) : [];
    if (next === null || next === undefined) {
      setFolderColorPreview(null);
      return;
    }
    const value = normalizeFolderColor(next);
    if (value === null || !ids.length) return;
    setFolderColorPreview({ ids, hex: value, seq: Date.now() });
  }

  /** 提交一次调色（单击 / 恢复预设 / 整次拖拽松手）：可调色对象写官方 color，文件夹同步 meta.color，只压一步撤销。 */
  function commitFolderColor(colorIds, color) {
    const ids = Array.isArray(colorIds) ? colorIds.filter(Boolean) : [];
    const value = normalizeFolderColor(color);
    if (!ids.length || value === null) return { ok: false };
    const plan = planFolderColorCommit(nodesRef.current, metaRef.current, ids, value);
    if (!plan.ok) {
      setFolderColorPreview(null);
      if (plan.reason === "all-locked") notify("选中的对象都已锁定：先解锁再调色");
      else if (plan.reason === "no-colorable") notify("选中的对象里没有可调色的卡或文件夹");
      return { ok: false, reason: plan.reason || "" };
    }
    if (!plan.changed) {
      setFolderColorPreview(null);
      return { ok: true, changed: false, color: plan.color };
    }
    pushHistory();
    setNodes(plan.nodes);
    setMeta(plan.meta);
    setFolderColorPreview(null);
    markDirty();
    if (colorConfirmTimer.current) clearTimeout(colorConfirmTimer.current);
    const seq = Date.now();
    setColorConfirm({ ids: plan.ids, seq });
    colorConfirmTimer.current = setTimeout(() => {
      colorConfirmTimer.current = null;
      setColorConfirm((current) => (current && current.seq === seq ? null : current));
    }, 1600);
    const skippedNote = plan.locked > 0 ? `，跳过 ${plan.locked} 个锁定对象` : "";
    notify(value ? `已调色：${plan.label}${skippedNote}` : `已恢复预设：回到默认纸色${skippedNote}`);
    return { ok: true, changed: true, color: value };
  }

  /** 右键菜单「调色」：普通卡 / 问题卡 / 文件夹同一入口；若当前只选中它就直开，否则先切到仅选它再打开。 */
  function openColorWheelForFolder(nodeId) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node || !isColorableNode(node)) return;
    const picked = nodesRef.current.filter((item) => item.selected && item.type !== "frame").map((item) => item.id);
    setFolderColorPreview(null);
    setCtxMenu(null);
    if (picked.length === 1 && picked[0] === nodeId) {
      setColorWheelOpen(true);
      return;
    }
    colorOpenIntentRef.current = nodeId;
    setNodes((prev) => prev.map((item) => ({ ...item, selected: item.id === nodeId })));
    setColorWheelOpen(true);
  }

  function deleteNodes(nodeIds) {
    const ids = (nodeIds || []).filter(Boolean);
    // 文件夹不能走静默连根删：转交「删除文件夹」确认弹窗，成员回画布且一步可撤销。
    const folderIds = ids.filter((id) => isStackEntry(metaRef.current, id));
    if (folderIds.length) {
      requestDeleteFolder(folderIds[0]);
      if (folderIds.length > 1) notify("一次只确认删除一个文件夹：先处理这个，再删下一个");
      return;
    }
    const lockedIds = ids.filter((id) => isLockedId(id));
    const problemIds = ids.filter((id) => !isLockedId(id) && isProblemId(id));
    const targets = ids.filter((id) => !isLockedId(id) && !isProblemId(id));
    const skipped = ids.length - targets.length;
    if (!targets.length) {
      if (problemIds.length) notify("问题卡是画布起点：受保护，不能删除");
      else notify(skipped ? `选中的 ${skipped} 张都已锁定：先解锁再删` : "没有可删的卡");
      return;
    }
    const targetSet = new Set(targets);
    pushHistory();
    setNodes((prev) => prev.filter((node) => !targetSet.has(node.id)));
    setEdges((prev) => prev.filter((edge) => !targetSet.has(edge.source) && !targetSet.has(edge.target)));
    setMeta((prev) => {
      const nodesMeta = { ...prev.nodesMeta };
      for (const id of targets) delete nodesMeta[id];
      const edgesMeta = { ...prev.edgesMeta };
      for (const edge of edgesRef.current) {
        if (targetSet.has(edge.source) || targetSet.has(edge.target)) delete edgesMeta[edge.id];
      }
      // 删掉的可能是一张成员卡或一整叠：牌堆死链顺手清干净，绝不留悬空的成员表。
      pruneStackMeta(nodesMeta);
      return {
        ...prev,
        nodesMeta,
        edgesMeta,
        proposals: (prev.proposals || []).filter((item) => !targetSet.has(item.targetNodeId)),
      };
    });
    markDirty();
    if (skipped) {
      const kept = [
        lockedIds.length ? `${lockedIds.length} 张锁卡` : "",
        problemIds.length ? `${problemIds.length} 张问题卡` : "",
      ].filter(Boolean).join("与");
      notify(`已删 ${targets.length} 张，跳过 ${kept || `${skipped} 张受保护卡`}`);
    } else {
      notify(`已删 ${targets.length} 张卡`);
    }
  }

  function deleteNode(nodeId) {
    deleteNodes([nodeId]);
  }

  function setColorForIds(nodeIds, color) {
    const ids = (nodeIds || []).filter(Boolean);
    const targets = ids.filter((id) => !isLockedId(id));
    const skipped = ids.length - targets.length;
    if (!targets.length) {
      notify(skipped ? `选中的 ${skipped} 张都已锁定：先解锁再改色` : "没有可改色的卡");
      return;
    }
    const targetSet = new Set(targets);
    const value = String(color || "");
    pushHistory();
    setNodes((prev) => prev.map((node) => (
      targetSet.has(node.id) ? { ...node, data: { ...node.data, color: value } } : node
    )));
    markDirty();
    notify(skipped ? `已改 ${targets.length} 张，跳过 ${skipped} 张锁卡` : `已改 ${targets.length} 张的卡面颜色`);
  }

  /** 多选对齐：左对齐看 x 最小值，顶对齐看 y 最小值，都落在 snap8 网格上。 */
  function alignSelected(axis) {
    const picked = nodesRef.current.filter((node) => node.selected && node.type !== "frame");
    const targets = picked.filter((node) => !isLockedId(node.id));
    const skipped = picked.length - targets.length;
    if (targets.length < 2) {
      notify(targets.length
        ? "至少选 2 张未锁定的卡才能对齐"
        : "选中的卡都已锁定：先解锁再对齐");
      return;
    }
    const targetSet = new Set(targets.map((node) => node.id));
    pushHistory();
    if (axis === "left") {
      const minX = Math.min(...targets.map((node) => node.position.x));
      setNodes((prev) => prev.map((node) => (
        targetSet.has(node.id) ? { ...node, position: { ...node.position, x: snap8(minX) } } : node
      )));
    } else {
      const minY = Math.min(...targets.map((node) => node.position.y));
      setNodes((prev) => prev.map((node) => (
        targetSet.has(node.id) ? { ...node, position: { ...node.position, y: snap8(minY) } } : node
      )));
    }
    markDirty();
    notify(skipped ? `已对齐 ${targets.length} 张，跳过 ${skipped} 张锁卡` : `已对齐 ${targets.length} 张卡`);
  }

  // —— 牌堆：只改元数据，成员的 .canvas 坐标、宽高与连线自始至终原样不动 ——

  /** 叠标题：优先取人手写的，其次首成员首行，都没有就落一个可读的兜底。 */
  function stackTitleFor(members, wanted) {
    const custom = cleanFolderTitle(wanted);
    if (custom) return custom;
    const first = members[0];
    const text = first ? String(first.data?.text || first.data?.label || first.data?.file || "") : "";
    return folderTitleFromText(text, 26) || "未命名文件夹";
  }

  /** 目标叠当前是否锁着：叠代表或任一成员上锁，都算整叠被锁。 */
  function stackLocked(stackId) {
    const metaNow = metaRef.current.nodesMeta || {};
    const entry = metaNow[stackId] || {};
    if (entry.locked === true) return true;
    return (Array.isArray(entry.memberIds) ? entry.memberIds : []).some((id) => metaNow[id] && metaNow[id].locked === true);
  }

  /** 问题卡身份判定：元数据或节点数据里认出 problem 角色。 */
  function isProblemId(nodeId) {
    const entry = (metaRef.current.nodesMeta || {})[nodeId] || {};
    if (entry.role === "problem") return true;
    const node = nodesRef.current.find((item) => item.id === nodeId);
    return Boolean(node && node.data && node.data.role === "problem");
  }

  /** 多选拢成一叠：本地落同一套计划，一次写盘就能看到收起态的牌堆卡。 */
  function stackSelection(rawIds, wantedTitle) {
    const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).filter(Boolean))];
    const picked = ids
      .map((id) => nodesRef.current.find((node) => node.id === id))
      .filter((node) => node && node.type !== "frame" && node.type !== "stack" && node.type !== "fileStack");
    const locked = picked.filter((node) => isLockedId(node.id));
    if (locked.length) {
      notify(`选中有 ${locked.length} 张已锁定：先解锁再收成文件夹`);
      return { ok: false, reason: "locked" };
    }
    // 问题卡（problem）是画布起点：受保护，不可误进普通文件夹。
    const guarded = picked.filter((node) => isProblemId(node.id));
    if (guarded.length) {
      notify("问题卡（problem）是画布起点：受保护，不可误进普通文件夹");
      return { ok: false, reason: "problem" };
    }
    if (picked.length < 2) {
      notify(picked.length ? "收成文件夹至少要 2 张未锁定的卡" : "先选 2 张及以上非分组的卡");
      return { ok: false, reason: "few" };
    }
    if (saveState === "conflict") {
      notify("还有一次写盘冲突没处理：先重新载入再收成文件夹");
      return { ok: false, reason: "conflict" };
    }
    const canvasNow = toCanvas(nodesRef.current, edgesRef.current);
    let plan;
    try {
      plan = planStack(canvasNow, metaRef.current, {
        memberIds: picked.map((node) => node.id),
        stackTitle: wantedTitle,
      });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    pushHistory();
    const title = stackTitleFor(picked, wantedTitle);
    const ref = picked[0];
    const repSpec = plan.nodes[0] || {};
    const repW = Number(repSpec.width || ref.width || ref.style?.width) || 320;
    const repH = Number(repSpec.height || ref.height || ref.style?.height) || 200;
    const rep = {
      id: plan.stackId,
      type: "stack",
      position: {
        x: Number.isFinite(repSpec.x) ? repSpec.x : ref.position.x,
        y: Number.isFinite(repSpec.y) ? repSpec.y : ref.position.y,
      },
      style: { width: repW, height: repH },
      width: repW,
      height: repH,
      selected: false,
      data: {
        stackTitle: plan.title || title,
        memberIds: plan.memberIds,
        memberTitles: picked.map((node) => nodeTitleOf(node, meta.nodesMeta[node.id])),
        collapsed: true,
        fanLayout: "grid",
        locked: false,
        color: "",
      },
    };
    const stackedSet = new Set(plan.memberIds);
    setNodes((prev) => [
      ...prev.map((item) => (stackedSet.has(item.id) ? { ...item, selected: false } : item)),
      rep,
    ]);
    setMeta((prev) => {
      const nodesMeta = { ...prev.nodesMeta };
      for (const [id, entry] of Object.entries(plan.nodesMeta)) {
        nodesMeta[id] = { ...(nodesMeta[id] || {}), ...entry };
      }
      return { ...prev, nodesMeta };
    });
    markDirty();
    notify(modeRef.current === "live"
      ? `已收成「${plan.title || title}」：${picked.length} 张卡收进一个文件夹，原坐标与连线都留着`
      : `独立预览：已收成「${plan.title || title}」（只留视野态，不写盘）`);
    return { ok: true, stackId: plan.stackId };
  }

  /** 叠入一张卡：服务端按同一套计划校验并写盘，写盘后原地刷新盘面，不重置视野。 */
  async function addToStack(nodeId, stackId, options = {}) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node || !nodeId || !stackId || nodeId === stackId) return { ok: false, reason: "invalid" };
    if (isLockedId(nodeId) || stackLocked(stackId)) {
      notify("这张卡或这个文件夹已锁定：先解锁再收进去");
      return { ok: false, reason: "locked" };
    }
    if (isProblemId(nodeId)) {
      notify("问题卡（problem）是画布起点：受保护，不可误进普通文件夹");
      return { ok: false, reason: "problem" };
    }
    let nextMeta;
    try {
      const plan = planAddToStack(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { stackId, nodeId });
      nextMeta = plan.nodesMeta;
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    if (options.viaServer && modeRef.current === "live") {
      try {
        await saveNow();
        const result = await bridge.applyLayoutOps({
          canvasPath: docRef.current.canvasPath,
          expectedMtimeMs: docRef.current.mtimeMs,
          actor: "human",
          ops: [{ op: "addToStack", stackId, nodeId }],
        });
        if (result && result.conflict) {
          setConflictPath(result.conflictPath || "");
          setSaveState("conflict");
          return { ok: false, reason: "conflict" };
        }
        const fresh = await bridge.loadCanvas(docRef.current.canvasPath);
        applyLoad(fresh, { keepHistory: true, skipFit: true });
        return { ok: true };
      } catch (err) {
        notify(`叠入失败：${err && err.message ? err.message : err}`);
        return { ok: false, reason: "server" };
      }
    }
    if (!options.silentHistory) pushHistory();
    // 成员留在内存节点数组里、靠 applyStackMeta 隐藏与收束连线，原地保存绝不丢坐标。
    setMeta({ ...metaRef.current, nodesMeta: nextMeta });
    markDirty();
    if (!options.silentNotify) {
      notify(modeRef.current === "live"
        ? "已收进文件夹：这张卡的原坐标先记在归位参照里，移出时会回到原处"
        : "独立预览：已收进文件夹（只留视野态，不写盘）");
    }
    return { ok: true };
  }

  async function removeFromStack(nodeId, stackId, dropPos) {
    const metaNow = metaRef.current.nodesMeta || {};
    const entry = metaNow[stackId] || {};
    if (!entry.memberIds || !entry.memberIds.includes(nodeId)) return;
    if (isLockedId(nodeId) || entry.locked === true) {
      notify("这张卡或这个文件夹已锁定：先解锁再移出");
      return;
    }
    let plan;
    try {
      plan = planRemoveFromStack(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, {
        stackId,
        nodeId,
        dropPos,
      });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return;
    }
    pushHistory();
    const origin = metaNow[nodeId] && metaNow[nodeId].originPos;
    // 图形化拖出时落点优先：直接放到松手处（8px 栅格）；只有没带落点才回退旧坐标。
    const targetPos = plan.dropPos
      ? { x: snap8(plan.dropPos.x), y: snap8(plan.dropPos.y) }
      : null;
    setNodes((prev) => {
      const removed = new Set(plan.removedNodeIds || []);
      return prev
        .filter((item) => !removed.has(item.id))
        .map((item) => {
          if (item.id !== nodeId) return item;
          if (targetPos) return { ...item, position: targetPos };
          if (origin) {
            return {
              ...item,
              position: { x: origin.x, y: origin.y },
              style: { ...item.style, width: origin.width, height: origin.height },
              width: origin.width,
              height: origin.height,
            };
          }
          return item;
        });
    });
    setEdges((prev) => prev.filter((edge) => !(plan.removedNodeIds || []).includes(edge.source) && !(plan.removedNodeIds || []).includes(edge.target)));
    setMeta({ ...metaRef.current, nodesMeta: plan.nodesMeta });
    markDirty();
    if (!plan.memberIds.length) setExpandedStackId("");
    if (targetPos) {
      notify("已移出文件夹：落到你松手的位置");
    } else {
      notify(origin ? "已移出文件夹：回到它原来的坐标" : "已移出文件夹");
    }
  }

  async function unstack(stackId) {
    const entry = (metaRef.current.nodesMeta || {})[stackId];
    if (!isStackEntry(metaRef.current, stackId)) return;
    if (stackLocked(stackId)) {
      notify("这个文件夹里有锁定的卡：先解锁再拆散");
      return;
    }
    let plan;
    try {
      plan = planUnstack(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { stackId });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return;
    }
    pushHistory();
    // 拆叠只删代表卡与成员标记：原来的坐标、宽高和连线从头到尾没动过，原地无损复原。
    setNodes((prev) => prev.filter((item) => !plan.removedNodeIds.includes(item.id)));
    setEdges((prev) => prev.filter((edge) => edge.source !== stackId && edge.target !== stackId));
    setMeta({
      ...metaRef.current,
      nodesMeta: plan.nodesMeta,
      annotations: Array.isArray(plan.annotations) ? plan.annotations : metaRef.current.annotations,
    });
    setExpandedStackId("");
    setHighlightedMemberId("");
    markDirty();
    notify(`${plan.memberIds.length} 张卡与笔迹已摊回原位：原坐标与连线一条没动`);
  }

  function setStackLayout(stackId, layout) {
    const entry = (metaRef.current.nodesMeta || {})[stackId];
    if (!entry || !isStackEntry(metaRef.current, stackId)) return;
    const next = layout === "list" ? "list" : "grid";
    setMeta({
      ...metaRef.current,
      nodesMeta: { ...metaRef.current.nodesMeta, [stackId]: { ...entry, fanLayout: next } },
    });
    markDirty();
    notify(next === "grid" ? "摊开时按网格铺" : "摊开时按单列排");
  }

  /**
   * 文件夹内部吸附画布交换槽位后，把新顺序写回每个成员的 stackOrder。
   * 只改元数据并触发防抖保存，刷新后顺序不丢；成员原生坐标与宽高一个字不动。
   */
  function setStackOrder(stackId, orderIds) {
    const metaNow = metaRef.current;
    if (!isStackEntry(metaNow, stackId)) return;
    const ids = Array.isArray(orderIds) ? orderIds : [];
    if (!ids.some(Boolean)) return;
    pushHistory();
    const nodesMeta = { ...(metaNow.nodesMeta || {}) };
    // 槽位数组可含 null 空位：成员按真实槽位下标写 stackOrder，空位不影响其它成员位置。
    ids.forEach((id, index) => {
      if (!id || !nodesMeta[id]) return;
      nodesMeta[id] = { ...nodesMeta[id], stackOrder: index };
    });
    setMeta({ ...metaNow, nodesMeta });
    markDirty();
  }

  /**
 * V08：文件夹内部手拖自由坐标写进 meta.nodesMeta[stackId].memberShelfPos，重开仍保留。
 * pos 传 null 清除该成员的自由坐标（重新吸附槽位时用）；silentHistory 表示并入上一笔撤销。
 */
function setMemberShelfPos(stackId, nodeId, pos, options = {}) {
  const metaNow = metaRef.current;
  if (!isStackEntry(metaNow, stackId) || !nodeId) return;
  const entry = (metaNow.nodesMeta || {})[stackId] || {};
  const map = { ...(entry.memberShelfPos && typeof entry.memberShelfPos === "object" ? entry.memberShelfPos : {}) };
  const before = JSON.stringify(map);
  if (pos == null) {
    delete map[nodeId];
  } else {
    const x = Number(pos.x);
    const y = Number(pos.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const nextPos = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    const width = Number(pos.width);
    const height = Number(pos.height);
    if (Number.isFinite(width) && width > 0) nextPos.width = Math.round(width * 100) / 100;
    if (Number.isFinite(height) && height > 0) nextPos.height = Math.round(height * 100) / 100;
    map[nodeId] = nextPos;
  }
  if (JSON.stringify(map) === before) return;
  if (!options.silentHistory) pushHistory();
  const nextEntry = { ...entry };
  if (Object.keys(map).length) nextEntry.memberShelfPos = map;
  else delete nextEntry.memberShelfPos;
  setMeta({
    ...metaNow,
    nodesMeta: { ...(metaNow.nodesMeta || {}), [stackId]: nextEntry },
  });
  markDirty();
}

function clearInhale(stackId) {
    setInhale((prev) => (prev && (!stackId || prev.id === stackId) ? null : prev));
  }

  /** 合法松手吸入的视觉：幽灵朝文件夹中心缩小旋转淡出，文件夹表面同时走一道暖橙墨晕。 */
  function playInhale(stackId, fromX, fromY, label) {
    let toX = fromX;
    let toY = fromY;
    if (typeof document !== "undefined") {
      const folders = document.querySelectorAll(".react-flow__node-stack");
      for (const el of folders) {
        if (String(el.getAttribute("data-id") || "") !== stackId) continue;
        const rect = el.getBoundingClientRect();
        toX = rect.left + rect.width / 2;
        toY = rect.top + rect.height / 2;
        break;
      }
    }
    const seq = Date.now();
    setInhale({ id: stackId, seq });
    setInhaleGhost({ id: stackId, seq, fromX, fromY, toX, toY, label });
    // 兜底收尾：减动效下动画被关掉时也要把吸入态清干净；真机动画约 420ms 结束，这里稍晚一点。
    window.setTimeout(() => {
      setInhale((prev) => (prev && prev.seq === seq ? null : prev));
      setInhaleGhost((prev) => (prev && prev.seq === seq ? null : prev));
    }, motionDuration(420) + 80);
  }

  function expandStack(stackId) {
    if (!stackId || !isStackEntry(metaRef.current, stackId)) return;
    lastStackIdRef.current = stackId;
    // 进入文件夹就只选中它并收掉色轮 / 预览：进入与调色不再互相抢焦点，收拢后底部胶囊可直接继续操作。
    colorOpenIntentRef.current = "";
    setColorWheelOpen(false);
    setFolderColorPreview(null);
    setNodes((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        const want = item.id === stackId;
        if (Boolean(item.selected) === want) return item;
        changed = true;
        return { ...item, selected: want };
      });
      return changed ? next : prev;
    });
    setExpandedStackId((prev) => (prev === stackId ? "" : stackId));
    setHighlightedMemberId("");
  }

  function collapseStack() {
    // 收拢只收起内部画布这一层视图，不新建、不删除、不改写任何文件夹元数据；文件夹保持选中。
    setExpandedStackId("");
    setHighlightedMemberId("");
    setFolderColorPreview(null);
  }

  /**
   * 分组一键收成文件夹：卡片、图片、文件与分组范围内的手绘笔画一并收进代表卡，
   * 原分组外框退场；成员原生坐标与连线由 remapStackEdges 在渲染层收束，不丢数据。
   */
  function packGroupToFolder(groupId) {
    if (!groupId) return { ok: false, reason: "invalid" };
    if (saveState === "conflict") {
      notify("还有一次写盘冲突没处理：先重新载入再收成文件夹");
      return { ok: false, reason: "conflict" };
    }
    let plan;
    try {
      plan = planPackGroupToFolder(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { groupId });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    pushHistory();
    const repSpec = plan.nodes[0] || {};
    const repW = Number(repSpec.width || 320) || 320;
    const repH = Number(repSpec.height || 200) || 200;
    const rep = {
      id: plan.stackId,
      type: "stack",
      position: {
        x: Number.isFinite(repSpec.x) ? repSpec.x : 0,
        y: Number.isFinite(repSpec.y) ? repSpec.y : 0,
      },
      style: { width: repW, height: repH },
      width: repW,
      height: repH,
      selected: false,
      data: {
        stackTitle: plan.title,
        memberIds: plan.memberIds,
        collapsed: true,
        fanLayout: "grid",
        locked: false,
        color: "",
      },
    };
    const removed = new Set(plan.removedNodeIds || []);
    const claimed = new Set(plan.memberIds || []);
    setNodes((prev) => [
      ...prev
        .filter((item) => !removed.has(item.id))
        .map((item) => (claimed.has(item.id) ? { ...item, selected: false } : item)),
      rep,
    ]);
    // 分组外框与它身上的连线退场；成员连线原样保留，由 remapStackEdges 收束到文件夹代表。
    setEdges((prev) => prev.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)));
    setMeta({
      ...metaRef.current,
      nodesMeta: plan.nodesMeta,
      annotations: plan.annotations,
    });
    markDirty();
    notify(modeRef.current === "live"
      ? `已收成文件夹「${plan.title}」：${plan.memberIds.length} 项内容${plan.packedAnnotationIds.length ? ` + ${plan.packedAnnotationIds.length} 笔手绘` : ""}，原坐标与连线都留着`
      : `独立预览：已收成文件夹「${plan.title}」（只留视野态，不写盘）`);
    return { ok: true, stackId: plan.stackId };
  }

  // —— 持久容器 · V05：新建 / 就地改名 / 分组可逆 / 三动作分离（全部走同一撤销栈） ——

  /** 把计划里算好的归位坐标原样套回节点：误差 0px（要求 <= 1px），只动位置与宽高，不碰正文与连线。 */
  function applyMemberHomes(members) {
    if (!Array.isArray(members) || !members.length) return;
    const homeById = new Map(members.map((item) => [item.id, item]));
    setNodes((prev) => prev.map((node) => {
      const home = homeById.get(node.id);
      if (!home) return node;
      return {
        ...node,
        position: { x: home.x, y: home.y },
        style: { ...node.style, width: home.width, height: home.height },
        width: home.width,
        height: home.height,
      };
    }));
  }

  /** 新建空文件夹：0 成员也能长期存在；落点默认视野中心，建完立刻聚焦标题就地改名。 */
  function addFolder(flowPos) {
    if (saveStateRef.current === "conflict") {
      notify("还有一次写盘冲突没处理：先重新载入再新建文件夹");
      return { ok: false, reason: "conflict" };
    }
    const pos = flowPos || (projectRef.current
      ? projectRef.current.screenToFlowPosition({ x: window.innerWidth / 2 - 160, y: window.innerHeight / 2 - 100 })
      : { x: 120, y: 120 });
    const folderId = newId();
    let plan;
    try {
      plan = planCreateFolder(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, {
        folderId,
        x: snap8(pos.x),
        y: snap8(pos.y),
        width: 320,
        height: 200,
      });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    pushHistory();
    const node = plan.node;
    const rep = {
      id: node.id,
      type: "stack",
      position: { x: node.x, y: node.y },
      style: { width: node.width, height: node.height },
      width: node.width,
      height: node.height,
      selected: false,
      data: {
        stackTitle: plan.title,
        memberIds: [],
        memberTitles: [],
        collapsed: true,
        fanLayout: "grid",
        locked: false,
        color: "",
      },
    };
    setNodes((prev) => [
      ...prev.map((item) => (item.selected ? { ...item, selected: false } : item)),
      rep,
    ]);
    setMeta({ ...metaRef.current, nodesMeta: plan.nodesMeta });
    setCreatedStackId(folderId);
    setRenamingStackId(folderId);
    freshFolderIdRef.current = folderId;
    lastStackIdRef.current = folderId;
    markDirty();
    // 入场动效只跑一轮：减动效下 motionDuration 返回 0，也立刻清掉标记。
    window.setTimeout(() => {
      setCreatedStackId((prev) => (prev === folderId ? "" : prev));
    }, motionDuration(260) + 80);
    notify("已新建空文件夹：直接写名字，回车或失焦确认；拖卡进去就会收起来");
    return { ok: true, stackId: folderId };
  }

  /** 进入就地改名：锁定的文件夹先不动，焦点环走 var(--accent) 单点暖橙。 */
  function beginRenameStack(stackId) {
    if (!stackId || !isStackEntry(metaRef.current, stackId)) return false;
    const entry = (metaRef.current.nodesMeta || {})[stackId] || {};
    if (entry.locked === true) {
      notify("这个文件夹已锁定：先解锁再改名");
      return false;
    }
    if (freshFolderIdRef.current && freshFolderIdRef.current !== stackId) freshFolderIdRef.current = "";
    lastStackIdRef.current = stackId;
    setRenamingStackId(stackId);
    return true;
  }

  /** 取消就地改名：只清改名态；若是刚新建且仍空、仍是默认名的文件夹，连空壳一起撤掉。 */
  function cancelRenameStack(stackId) {
    const target = stackId || renamingStackIdRef.current;
    setRenamingStackId((prev) => (!target || prev === target ? "" : prev));
    if (!target || freshFolderIdRef.current !== target) return { ok: true, removed: false };
    freshFolderIdRef.current = "";
    const entry = (metaRef.current.nodesMeta || {})[target];
    const stillEmpty = !entry || !Array.isArray(entry.memberIds) || entry.memberIds.length === 0;
    const stillDefaultTitle = !entry || !entry.stackTitle || cleanFolderTitle(entry.stackTitle) === DEFAULT_FOLDER_TITLE;
    if (!isStackEntry(metaRef.current, target) || !stillEmpty || !stillDefaultTitle) return { ok: true, removed: false };
    setNodes((prev) => prev.filter((node) => node.id !== target));
    const nextNodesMeta = { ...(metaRef.current.nodesMeta || {}) };
    delete nextNodesMeta[target];
    metaRef.current = { ...metaRef.current, nodesMeta: nextNodesMeta };
    setMeta((prev) => {
      const nodesMeta = { ...(prev.nodesMeta || {}) };
      delete nodesMeta[target];
      return { ...prev, nodesMeta };
    });
    setCreatedStackId((prev) => (prev === target ? "" : prev));
    setExpandedStackId((prev) => (prev === target ? "" : prev));
    setHighlightedMemberId("");
    if (lastStackIdRef.current === target) lastStackIdRef.current = "";
    markDirty();
    notify("已取消新建：没有留下空文件夹");
    return { ok: true, removed: true };
  }

  /** 就地改名确认：空名自动回退「新建文件夹」；只写 meta.stackTitle，绝不往 .canvas 注入私有键。 */
  function renameStack(stackId, rawTitle) {
    setRenamingStackId((prev) => (prev === stackId ? "" : prev));
    if (freshFolderIdRef.current === stackId) freshFolderIdRef.current = "";
    if (!stackId || !isStackEntry(metaRef.current, stackId)) return { ok: false };
    let plan;
    try {
      plan = planRenameStack(metaRef.current, { stackId, title: rawTitle });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false };
    }
    const entry = (metaRef.current.nodesMeta || {})[stackId] || {};
    const oldTitle = cleanFolderTitle(entry.stackTitle) || "未命名文件夹";
    const fallbacked = !cleanFolderTitle(rawTitle);
    if (plan.title === oldTitle) {
      if (fallbacked) notify(`文件夹名不能为空：已回退「${DEFAULT_FOLDER_TITLE}」`);
      return { ok: true, title: plan.title, changed: false };
    }
    pushHistory();
    setNodes((prev) => prev.map((node) => (
      node.id === stackId ? { ...node, data: { ...node.data, stackTitle: plan.title } } : node
    )));
    setMeta({
      ...metaRef.current,
      nodesMeta: { ...metaRef.current.nodesMeta, [stackId]: { ...entry, stackTitle: plan.title } },
    });
    markDirty();
    notify(fallbacked ? `文件夹名不能为空：已回退「${DEFAULT_FOLDER_TITLE}」` : `已改名为「${plan.title}」`);
    return { ok: true, title: plan.title, changed: true };
  }

  /** 动作一 · Eject All（全部弹出回原位）：成员回 originPos（误差 <= 1px），文件夹留作显式空夹；一步可撤销。 */
  function ejectAllFromStack(stackId) {
    if (!isStackEntry(metaRef.current, stackId)) {
      notify("这个文件夹已经不在了");
      return { ok: false, reason: "missing" };
    }
    if (stackLocked(stackId)) {
      notify("这个文件夹里有锁定的卡：先解锁再全部弹出");
      return { ok: false, reason: "locked" };
    }
    let plan;
    try {
      plan = planEjectAll(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { stackId });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    if (!plan.memberIds.length) {
      notify("这个文件夹已经是空的：没有成员可全部弹出");
      return { ok: false, reason: "empty" };
    }
    pushHistory();
    applyMemberHomes(plan.members);
    setMeta({
      ...metaRef.current,
      nodesMeta: plan.nodesMeta,
      annotations: Array.isArray(plan.annotations) ? plan.annotations : metaRef.current.annotations,
    });
    setExpandedStackId("");
    setHighlightedMemberId("");
    markDirty();
    notify(`Eject All：${plan.memberIds.length} 项已回到原坐标（误差 ≤ 1px），文件夹留作空夹 · 可撤销`);
    return { ok: true, memberIds: plan.memberIds };
  }

  /** 动作二 · 清空文件夹：只移除成员归属关系，成员留在各自当前画布坐标；空夹保留、计数归 0；一步可撤销。 */
  function clearFolder(stackId) {
    if (!isStackEntry(metaRef.current, stackId)) {
      notify("这个文件夹已经不在了");
      return { ok: false, reason: "missing" };
    }
    if (stackLocked(stackId)) {
      notify("这个文件夹里有锁定的卡：先解锁再清空");
      return { ok: false, reason: "locked" };
    }
    let plan;
    try {
      plan = planClearFolder(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { stackId });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    if (!plan.memberIds.length) {
      notify("这个文件夹已经是空的：计数本来就是 0");
      return { ok: false, reason: "empty" };
    }
    pushHistory();
    setMeta({
      ...metaRef.current,
      nodesMeta: plan.nodesMeta,
      annotations: Array.isArray(plan.annotations) ? plan.annotations : metaRef.current.annotations,
    });
    setExpandedStackId("");
    setHighlightedMemberId("");
    markDirty();
    notify(`已清空文件夹：${plan.memberIds.length} 项回到画布，空夹保留（计数 0）· 可撤销`);
    return { ok: true, memberIds: plan.memberIds };
  }

  /** 动作三 · 删除文件夹第一步：先弹确认（绝不静默删除），锁定直接拦下。 */
  function requestDeleteFolder(stackId) {
    if (!stackId || !isStackEntry(metaRef.current, stackId)) return false;
    if (stackLocked(stackId)) {
      notify("这个文件夹里有锁定的卡：先解锁再删除");
      return false;
    }
    const entry = (metaRef.current.nodesMeta || {})[stackId] || {};
    const memberIds = Array.isArray(entry.memberIds)
      ? entry.memberIds.filter((id) => nodesRef.current.some((node) => node.id === id))
      : [];
    setConfirmDeleteStack({
      stackId,
      title: cleanFolderTitle(entry.stackTitle) || "未命名文件夹",
      count: memberIds.length,
    });
    return true;
  }

  function cancelDeleteFolder() {
    setConfirmDeleteStack(null);
  }

  /** 动作三 · 删除文件夹第二步（确认后）：仅移除文件夹本身，成员按 originPos 回画布；pushHistory 可一步撤销。 */
  function deleteFolderConfirmed() {
    const target = confirmDeleteStack;
    setConfirmDeleteStack(null);
    if (!target || !target.stackId) return { ok: false, reason: "cancelled" };
    const stackId = target.stackId;
    if (!isStackEntry(metaRef.current, stackId)) {
      notify("这个文件夹已经不在了");
      return { ok: false, reason: "missing" };
    }
    if (stackLocked(stackId)) {
      notify("这个文件夹里有锁定的卡：先解锁再删除");
      return { ok: false, reason: "locked" };
    }
    let plan;
    try {
      plan = planDeleteFolder(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { stackId });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    pushHistory();
    const removed = new Set(plan.removedNodeIds || [stackId]);
    const removedEdgeIds = [];
    for (const edge of edgesRef.current) {
      if (removed.has(edge.source) || removed.has(edge.target)) removedEdgeIds.push(edge.id);
    }
    applyMemberHomes(plan.members);
    setNodes((prev) => prev.filter((node) => !removed.has(node.id)));
    setEdges((prev) => prev.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)));
    const edgesMeta = { ...(metaRef.current.edgesMeta || {}) };
    for (const edgeId of removedEdgeIds) delete edgesMeta[edgeId];
    setMeta({
      ...metaRef.current,
      nodesMeta: plan.nodesMeta,
      edgesMeta,
      annotations: Array.isArray(plan.annotations) ? plan.annotations : metaRef.current.annotations,
    });
    setExpandedStackId((prev) => (prev === stackId ? "" : prev));
    setHighlightedMemberId("");
    setRenamingStackId((prev) => (prev === stackId ? "" : prev));
    markDirty();
    notify(plan.memberIds.length
      ? `已删除文件夹「${plan.title}」：${plan.memberIds.length} 项成员回到画布，按 Ctrl/⌘+Z 或点撤销可整体还原`
      : `已删除空文件夹「${plan.title}」：按 Ctrl/⌘+Z 或点撤销可整体还原`);
    return { ok: true, stackId, memberIds: plan.memberIds };
  }

  /** 分组 ↔ 文件夹双向可逆：还原成原分组框（id / 标题 / 坐标 / 尺寸 / 颜色），成员原生坐标与数量不变。 */
  function unpackFolderToGroup(stackId) {
    if (!isStackEntry(metaRef.current, stackId)) {
      notify("这个文件夹已经不在了");
      return { ok: false, reason: "missing" };
    }
    if (stackLocked(stackId)) {
      notify("这个文件夹里有锁定的卡：先解锁再还原分组");
      return { ok: false, reason: "locked" };
    }
    let plan;
    try {
      plan = planUnpackFolderToGroup(toCanvas(nodesRef.current, edgesRef.current), metaRef.current, { stackId });
    } catch (err) {
      notify(err && err.message ? err.message : String(err));
      return { ok: false, reason: "plan" };
    }
    pushHistory();
    const removed = new Set(plan.removedNodeIds || [stackId]);
    const removedEdgeIds = [];
    for (const edge of edgesRef.current) {
      if (removed.has(edge.source) || removed.has(edge.target)) removedEdgeIds.push(edge.id);
    }
    const group = plan.group;
    const groupFlow = {
      id: group.id,
      type: "frame",
      position: { x: group.x, y: group.y },
      style: { width: group.width, height: group.height },
      width: group.width,
      height: group.height,
      draggable: true,
      selectable: true,
      zIndex: 0,
      data: { label: group.label || "分组", color: group.color || "" },
    };
    applyMemberHomes(plan.members);
    setNodes((prev) => [...prev.filter((node) => !removed.has(node.id)), groupFlow]);
    setEdges((prev) => prev.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)));
    const edgesMeta = { ...(metaRef.current.edgesMeta || {}) };
    for (const edgeId of removedEdgeIds) delete edgesMeta[edgeId];
    setMeta({
      ...metaRef.current,
      nodesMeta: plan.nodesMeta,
      edgesMeta,
      annotations: Array.isArray(plan.annotations) ? plan.annotations : metaRef.current.annotations,
    });
    setExpandedStackId((prev) => (prev === stackId ? "" : prev));
    setHighlightedMemberId("");
    setRenamingStackId((prev) => (prev === stackId ? "" : prev));
    markDirty();
    notify(`已还原为分组「${group.label || "分组"}」：${plan.memberIds.length} 项成员原坐标与数量不变 · 可撤销`);
    return { ok: true, groupId: plan.groupId };
  }

  /** 指针下方的文件夹节点（热区外扩 8px）：拖动中的卡可能盖住指针，先命中元素再按矩形兜底。 */
  function stackIdUnderPointer(clientX, clientY, draggedId) {
    if (typeof document === "undefined" || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return "";
    const hit = document.elementFromPoint(clientX, clientY)?.closest?.(".react-flow__node-stack");
    if (hit) {
      const id = String(hit.getAttribute("data-id") || "");
      if (id && id !== draggedId) return id;
    }
    const stackEls = document.querySelectorAll(".react-flow__node-stack");
    for (const el of stackEls) {
      const id = String(el.getAttribute("data-id") || "");
      if (!id || id === draggedId) continue;
      const rect = el.getBoundingClientRect();
      if (clientX >= rect.left - 8 && clientX <= rect.right + 8
        && clientY >= rect.top - 8 && clientY <= rect.bottom + 8) return id;
    }
    return "";
  }

  function clearDropTargets() {
    setDropStackId((prev) => (prev ? "" : prev));
    setDropInvalid((prev) => (prev ? null : prev));
  }

  /** 指针下的可收文件夹 + 统一非法判定：返回 { stackId, entry, error }，热区外 / 已摊开返回 null。 */
  function folderDropAt(clientX, clientY, nodeId) {
    const hit = stackIdUnderPointer(clientX, clientY, nodeId);
    if (!hit) return null;
    const entry = (metaRef.current.nodesMeta || {})[hit];
    if (!entry || !isStackEntry(metaRef.current, hit) || entry.collapsed === false) return null;
    if (Array.isArray(entry.memberIds) && entry.memberIds.includes(nodeId)) return null;
    const reason = classifyFolderDropError({ nodes: nodesRef.current }, metaRef.current, { folderId: hit, nodeId });
    return { stackId: hit, entry, error: reason || "" };
  }

  /** 被拖幽灵 1:1 跟手：直接写 transform，无过渡、无缓动延迟。 */
  function moveDragGhost(clientX, clientY) {
    const el = ghostRef.current;
    if (!el) return;
    el.style.transform = `translate3d(${clientX}px, ${clientY}px, 0) translate(-50%, -50%)`;
  }

  function openSheet(nodeId) {
    if (!nodeId) return;
    setSheetId(nodeId);
  }

  function closeSheet() {
    setSheetId("");
  }

  /** 居中纸面保存：正文改动走同一个 updateText，actor 由宿主凭证认成人类。 */
  function saveSheetText(nodeId, text) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    if (String(node.data?.text ?? "") === String(text)) return;
    updateText(nodeId, text);
  }

  /**
   * 分组与临时文件摞的整组拖动：起拖时先认下随行成员，拖动期间跟着一起挪。
   * 只改坐标，不动归属与尺寸，也不写 foldedGroupId / folderId 之类的关联字段。
   */
  function handleNodeDragStart(event, node) {
    if (!node || !node.id) {
      groupDragRef.current = null;
      return;
    }
    if (node.type === "frame") {
      const box = { position: node.position, ...sizeOf(node) };
      // 锁卡不跟着走：锁卡的坐标一变，整张画布保存会被服务端按下不落盘。
      const childIds = nodesRef.current
        .filter((item) => (
          item.type !== "frame"
          && item.id !== node.id
          && !isLockedId(item.id)
          && centerInsideBox(item, box)
        ))
        .map((item) => item.id);
      groupDragRef.current = { id: node.id, childIds: new Set(childIds) };
    } else if (node.type === "fileStack") {
      // 临时文件摞整摞一起走：封面是代表，其余成员跟着同一位移；不写任何文件夹字段。
      const hiddenByFolder = collectStackView(metaRef.current).hiddenIds;
      const visible = nodesRef.current.filter((item) => !item.hidden && !hiddenByFolder.has(item.id));
      const filed = detectFileStacks(visible).find((item) => item.coverId === node.id);
      const childIds = (filed ? filed.memberIds : []).filter((id) => id !== node.id && !isLockedId(id));
      groupDragRef.current = { id: node.id, childIds: new Set(childIds) };
    } else {
      groupDragRef.current = null;
    }
    const title = node.type === "stack"
      ? (cleanFolderTitle(node.data?.stackTitle) || "文件夹")
      : (nodeTitleOf(node, (metaRef.current.nodesMeta || {})[node.id]) || "卡片");
    setDragGhost({ id: node.id, label: title });
    if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      moveDragGhost(event.clientX, event.clientY);
    }
  }

  /** 拖卡过程实时探指针下方的文件夹：合法给 dropOver、非法给 dropInvalid + 中文原因，只改视觉不改数据。 */
  function handleNodeDrag(event, node) {
    if (!node || !node.id) return;
    const cx = event && Number.isFinite(event.clientX) ? event.clientX : NaN;
    const cy = event && Number.isFinite(event.clientY) ? event.clientY : NaN;
    if (Number.isFinite(cx) && Number.isFinite(cy)) moveDragGhost(cx, cy);
    // 临时文件摞是整摞文件，不参与单卡落点判定。
    if (node.type === "fileStack") {
      clearDropTargets();
      return;
    }
    const hit = folderDropAt(cx, cy, node.id);
    if (!hit) {
      clearDropTargets();
      return;
    }
    if (hit.error) {
      setDropStackId((prev) => (prev ? "" : prev));
      setDropInvalid((prev) => (
        prev && prev.id === hit.stackId && prev.reason === hit.error ? prev : { id: hit.stackId, reason: hit.error }
      ));
      return;
    }
    if (stackLocked(hit.stackId)) {
      setDropStackId((prev) => (prev ? "" : prev));
      setDropInvalid((prev) => (prev ? null : prev));
      return;
    }
    setDropInvalid((prev) => (prev ? null : prev));
    setDropStackId((prev) => (prev === hit.stackId ? prev : hit.stackId));
  }

  /** 拖放叠入：合法落点才触发「幽灵与目标交融」吸入；4 类非法对象松手不改任何数据。 */
  function handleNodeDragStop(event, node) {
    const group = groupDragRef.current;
    groupDragRef.current = null;
    clearDropTargets();
    setDragGhost((prev) => (prev ? null : prev));
    const cx = event && Number.isFinite(event.clientX) ? event.clientX : NaN;
    const cy = event && Number.isFinite(event.clientY) ? event.clientY : NaN;
    if (node && (node.type === "frame" || node.type === "fileStack") && group && group.id === node.id) {
      // 整组 / 整摞拖完：代表与随行成员都记 humanEdited，坐标随防抖写盘。
      setMeta((prev) => {
        const nodesMeta = { ...prev.nodesMeta };
        for (const id of [node.id, ...group.childIds]) {
          nodesMeta[id] = { ...(nodesMeta[id] || {}), humanEdited: true };
        }
        return { ...prev, nodesMeta };
      });
      markDirty();
    }
    if (!node || !node.id || node.type === "stack" || node.type === "frame" || node.type === "fileStack") return;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    const hit = folderDropAt(cx, cy, node.id);
    if (!hit || hit.error || stackLocked(hit.stackId)) return;
    const label = nodeTitleOf(node, (metaRef.current.nodesMeta || {})[node.id]) || "卡片";
    // 数据先落：addToStack 内部 pushHistory 把这次吸入记入撤销栈（一步可撤回成员与原生坐标）。
    Promise.resolve(addToStack(node.id, hit.stackId, { silentNotify: true })).then((out) => {
      if (!out || !out.ok) return;
      notify("已吸入 · 幽灵与目标交融");
      playInhale(hit.stackId, cx, cy, label);
    });
  }


  function toggleEdgeRoute(edgeId) {
    const edge = edgesRef.current.find((item) => item.id === edgeId);
    if (!edge) return;
    const nextRoute = ((edge.data && edge.data.route) || "ortho") === "curve" ? "ortho" : "curve";
    pushHistory();
    setEdges((prev) => prev.map((item) => (
      item.id === edgeId ? { ...item, data: { ...item.data, route: nextRoute } } : item
    )));
    setMeta((prev) => ({
      ...prev,
      edgesMeta: { ...prev.edgesMeta, [edgeId]: { ...(prev.edgesMeta[edgeId] || {}), route: nextRoute } },
    }));
    markDirty();
    notify(nextRoute === "curve" ? "这条连线改走弧线" : "这条连线改走折线");
  }

  function deleteEdge(edgeId) {
    if (!edgesRef.current.some((item) => item.id === edgeId)) return;
    pushHistory();
    setEdges((prev) => prev.filter((item) => item.id !== edgeId));
    setMeta((prev) => {
      const edgesMeta = { ...prev.edgesMeta };
      delete edgesMeta[edgeId];
      return { ...prev, edgesMeta };
    });
    markDirty();
    notify("已删掉这条连线");
  }

  /** 右键菜单喊改关系标签：给目标连线发一个一次性暗号，PillEdge 就地开写。 */
  function beginEdgeLabelEdit(edgeId) {
    setEdgeEdit({ id: edgeId, nonce: Date.now() });
  }

  async function readAsset(filePath, options) {
    if (modeRef.current !== "live" && !(bridge && bridge.httpMode)) return null;
    try {
      return await bridge.readVaultAsset(filePath, options);
    } catch {
      return null;
    }
  }

  /** V08：只读 MCP 工具 describe_asset（文件名 / 尺寸 / 日期 / 7 色参考色板）的界面通道。 */
  async function describeAsset(filePath) {
    if (modeRef.current !== "live" && !(bridge && bridge.httpMode)) return null;
    if (!filePath || typeof bridge.describeAsset !== "function") return null;
    try {
      return await bridge.describeAsset(filePath);
    } catch {
      return null;
    }
  }

  /** 系统默认阅读器兜底：PDF 或代码文件在纸面窗里看不全时，交回本机程序打开。 */
  async function openVaultFile(filePath) {
    try {
      const res = await bridge.openVaultFile(filePath);
      if (res && res.filePath) {
        notify(res.opened
          ? `已用系统默认程序打开 ${res.filePath}`
          : `当前环境不自动弹窗：${res.filePath}`);
      }
      return res;
    } catch (err) {
      notify(`打开文件失败：${err && err.message ? err.message : err}`);
      return null;
    }
  }

  function addCard(flowPos, role = "claim", options = {}) {
    const id = newId();
    const width = role === "problem" ? 380 : 320;
    const height = role === "problem" ? 200 : 180;
    // 工具坞 + / 右键新建 / 空白双击都走同一套视口安全区空位查找：连续新建自动分散，不叠卡也不被底坞挡住。
    const slot = findOpenViewportSlot({
      viewport: viewportStateNow(),
      nodes: nodesRef.current,
      preferred: flowPos || null,
      width,
      height,
    });
    const pos = { x: snap8(slot.x), y: snap8(slot.y) };
    pushHistory();
    const created = {
      id,
      type: "card",
      position: { x: snap8(pos.x), y: snap8(pos.y) },
      style: { width, height },
      data: {
        text: "",
        role,
        locked: false,
        proposal: null,
        autoFocus: options.autoFocus || undefined,
      },
    };
    // 同步占位到 ref：同一轮连点新建时，下一张卡也能看到上一张刚算出的落点。
    nodesRef.current = [...nodesRef.current, created];
    setNodes((prev) => [...prev, created]);
    setMeta((prev) => ({
      ...prev,
      nodesMeta: { ...prev.nodesMeta, [id]: { role, locked: false, archiveTier: "open" } },
    }));
    markDirty();
    // 绝不调用 selectNode：新卡就在光标处原地出现并聚焦输入框，绝不把视口拉飞或放大到 115%。
  }

  function addGroup(flowPos) {
    const id = newId();
    const pos = flowPos || { x: 80, y: 80 };
    pushHistory();
    setNodes((prev) => [...prev, {
      id,
      type: "frame",
      position: { x: snap8(pos.x), y: snap8(pos.y) },
      style: { width: 520, height: 420 },
      data: { label: "新分组" },
    }]);
    setMeta((prev) => ({
      ...prev,
      nodesMeta: { ...prev.nodesMeta, [id]: { archiveTier: "open" } },
    }));
    markDirty();
    notify("分组容器已放好：往里拖卡，拖框时空心处整组一起走");
  }

  /** 拖入外部文件统一入口：落在文件夹上时导入完直接收进该文件夹；返回新节点 { id, node }。 */
  async function importDropped(file, flowPos, options = {}) {
    const canWrite = modeRef.current === "live" || Boolean(bridge && bridge.httpMode);
    if (!canWrite) {
      notify("独立预览：拖入素材要接上宿主或 npm run standalone 才会落盘");
      return null;
    }
    const stackId = options && options.stackId ? String(options.stackId) : "";
    try {
      const base64 = await fileToBase64(file);
      const imported = await bridge.importAsset({
        filename: file.name,
        mimeType: file.type || "",
        base64,
        canvasPath: docRef.current.canvasPath,
      });
      if (!imported || !imported.filePath) throw new Error("导入没有返回路径");
      // 长内容改文件形态：.md / .txt / 代码 / 数据 / 日志与图片、短视频、PDF 一样统一落成文件卡，
      // 原文件完整留在 assets/，不再截前 900 字伪装成一张短文本卡；双击由右侧栏分段只读。
      if (["pdf", "image", "video", "text"].includes(imported.kind)) {
        const id = newId();
        const isPdfKind = imported.kind === "pdf";
        const created = {
          id,
          type: "media",
          position: { x: snap8(flowPos.x), y: snap8(flowPos.y) },
          style: { width: 360, height: isPdfKind ? 240 : 260 },
          width: 360,
          height: isPdfKind ? 240 : 260,
          data: {
            file: imported.filePath,
            role: "material",
            display: "frameless-media",
            bytes: imported.bytes,
            locked: false,
          },
        };
        pushHistory();
        // 同步改 ref 再落 state：多文件连拖与立即叠入都要读到刚建出的节点。
        const nextNodes = [...nodesRef.current, created];
        const nextMeta = {
          ...metaRef.current,
          nodesMeta: {
            ...metaRef.current.nodesMeta,
            [id]: { role: "material", display: "frameless-media", archiveTier: "open" },
          },
        };
        nodesRef.current = nextNodes;
        metaRef.current = nextMeta;
        setNodes(nextNodes);
        setMeta(nextMeta);
        markDirty();
        let collected = false;
        if (stackId) {
          const res = await addToStack(id, stackId, { silentHistory: true, silentNotify: true });
          collected = Boolean(res && res.ok);
        }
        notify(collected
          ? `已导入 ${imported.filePath} 并收进文件夹`
          : imported.kind === "text"
            ? `已导入文件卡 ${imported.filePath}（双击在右侧栏只读全文）`
            : `已导入 ${imported.filePath}`);
        return { id, node: created };
      }
      markDirty();
      notify(imported.kind === "text"
        ? `已导入文件卡 ${imported.filePath}（双击在右侧栏只读全文）`
        : `已导入 ${imported.filePath}`);
      return null;
    } catch (err) {
      // 导入失败（如超过大小上限）：明确说出原因，绝不生成半截假卡。
      const reason = err && err.message ? err.message : String(err);
      notify(`导入失败，未生成文件卡：${reason}`);
      return null;
    }
  }

  /**
   * 多文件拖入 / 粘贴统一入口：先过格式与批次上限（file-formats.js），
   * 再按可见网格槽位落点，行距列距都大于临时文件摞阈值，避免刚拖进来的 PDF 被成摞藏住。
   */
  async function importMediaFiles(files, startPos, options = {}) {
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) return [];
    const plan = planImportBatch(list);
    if (plan.blocking) {
      notify(plan.message);
      return [];
    }
    if (plan.message) notify(plan.message);
    const accepted = plan.accepted;
    if (!accepted.length) return [];
    const origin = startPos || { x: 160, y: 160 };
    const slots = importGridPositions(accepted.length, origin);
    const created = [];
    for (let i = 0; i < accepted.length; i += 1) {
      const made = await importDropped(accepted[i], slots[i], options);
      if (made && made.id) created.push(made);
    }
    return created;
  }

  /**
   * T10-2 待补真图占位卡：拖入或粘贴图片到占位卡上 → 安全导入 assets/ →
   * 保留原节点 id、位置与所有连线，只换 file 并按新图真实宽高比更新节点尺寸；
   * 占位标记与三字段从侧车清掉，整步进撤销栈。
   */
  async function replacePlaceholderWithFiles(nodeId, files) {
    const list = Array.from(files || []).filter(Boolean);
    const node = nodesRef.current.find((item) => item.id === nodeId);
    const entry = nodeId ? (metaRef.current.nodesMeta || {})[nodeId] : null;
    if (!node || !entry || entry.placeholder !== true) return { ok: false, reason: "not-placeholder" };
    if (isLockedId(nodeId)) {
      notify("这张占位卡已锁定：先解锁再换真图");
      return { ok: false, reason: "locked" };
    }
    if (!list.length) return { ok: false, reason: "missing-file" };
    const images = list.filter((file) => {
      const name = String((file && file.name) || "");
      return isImageFileName(name) || /^image\//i.test(String((file && file.type) || ""));
    });
    if (!images.length) {
      notify("占位卡只收图片：请拖入 PNG / JPEG / WebP / GIF / SVG");
      return { ok: false, reason: "unsupported" };
    }
    const canWrite = modeRef.current === "live" || Boolean(bridge && bridge.httpMode);
    if (!canWrite) {
      notify("独立预览：换成真图要接上宿主或 npm run standalone 才会落盘");
      return { ok: false, reason: "readonly" };
    }
    const file = images[0];
    const rawName = String(file.name || "");
    const mime = String(file.type || "");
    const guessedExt = (mime.split("/")[1] || "png").split("+")[0].replace(/^jpeg$/i, "jpg");
    const filename = /\.[A-Za-z0-9]+$/.test(rawName) ? rawName : `占位替换-${Date.now()}.${guessedExt}`;
    try {
      const base64 = await fileToBase64(file);
      const imported = await bridge.importAsset({
        filename,
        mimeType: mime,
        base64,
        canvasPath: docRef.current.canvasPath,
      });
      if (!imported || !imported.filePath) throw new Error("导入没有返回路径");
      // 导入期间占位卡可能已被删、被换或被锁：落盘前用最新 ref 再核对一次。
      const latest = nodesRef.current.find((item) => item.id === nodeId);
      const latestEntry = (metaRef.current.nodesMeta || {})[nodeId] || {};
      if (!latest) return { ok: false, reason: "missing-node" };
      if (latestEntry.placeholder !== true) return { ok: false, reason: "not-placeholder" };
      if (isLockedId(nodeId)) {
        notify("这张占位卡已锁定：先解锁再换真图");
        return { ok: false, reason: "locked" };
      }
      let naturalWidth = Number(imported.width);
      let naturalHeight = Number(imported.height);
      if (!(naturalWidth > 0 && naturalHeight > 0)) {
        const measured = await measureImageFileDims(file).catch(() => null);
        if (measured && measured.width > 0 && measured.height > 0) {
          naturalWidth = measured.width;
          naturalHeight = measured.height;
        }
      }
      const box = fitMediaBox(naturalWidth, naturalHeight);
      const hasNatural = !box.fallback;
      const width = hasNatural ? box.width : (Math.round(Number(latest.width || latest.style?.width)) || 360);
      const height = hasNatural ? box.height : (Math.round(Number(latest.height || latest.style?.height)) || 300);
      pushHistory();
      const nextNodes = nodesRef.current.map((item) => (
        item.id === nodeId
          ? {
              ...item,
              width,
              height,
              style: { ...item.style, width, height },
              data: {
                ...item.data,
                file: imported.filePath,
                bytes: imported.bytes,
                placeholder: false,
                placeholderFields: null,
                reservedWidth: hasNatural ? naturalWidth : width,
                reservedHeight: hasNatural ? naturalHeight : height,
              },
            }
          : item
      ));
      const nextEntry = { ...latestEntry, humanEdited: true };
      delete nextEntry.placeholder;
      delete nextEntry.placeholderFields;
      if (hasNatural) {
        nextEntry.mediaWidth = Math.round(naturalWidth * 100) / 100;
        nextEntry.mediaHeight = Math.round(naturalHeight * 100) / 100;
      }
      const nextMeta = {
        ...metaRef.current,
        nodesMeta: { ...metaRef.current.nodesMeta, [nodeId]: nextEntry },
      };
      nodesRef.current = nextNodes;
      metaRef.current = nextMeta;
      setNodes(nextNodes);
      setMeta(nextMeta);
      markDirty();
      notify(`已把占位卡原地换成真图 ${imported.filePath.split("/").pop() || imported.filePath}（位置与连线不变，可撤销）`);
      if (images.length > 1) {
        const origin = {
          x: (Number(latest.position?.x) || 0) + 384,
          y: (Number(latest.position?.y) || 0),
        };
        importMediaFiles(images.slice(1), origin);
      }
      return { ok: true, nodeId, filePath: imported.filePath, width, height };
    } catch (err) {
      const reason = err && err.message ? err.message : String(err);
      notify(`换真图失败，占位卡保持不变：${reason}`);
      return { ok: false, reason };
    }
  }

  /** 剪贴板文件没有文件名时补一个能判类型的名字（截图 / 复制的短视频）。 */
  function nameClipboardFile(file, index) {
    const rawName = String((file && file.name) || "");
    if (rawName && /\.[A-Za-z0-9]+$/.test(rawName)) return file;
    const type = String((file && file.type) || "");
    const guessed = MIME_EXT[type]
      || (type.startsWith("image/") ? type.split("/")[1].split("+")[0] || "png" : "")
      || (type.startsWith("video/") ? "mp4" : "bin");
    const ext = guessed === "jpeg" ? "jpg" : guessed;
    return new File([file], `剪贴板素材-${Date.now()}-${index + 1}.${ext}`, { type });
  }

  // —— 前沿决策与聚光灯 ——

  function sizeOf(node) {
    return {
      w: Number(node.width || node.style?.width) || 0,
      h: Number(node.height || node.style?.height) || 0,
    };
  }

  /** 画在分组框里的子卡：按中心点判定，与存储层同一口径。 */
  function centerInsideBox(node, box) {
    const size = sizeOf(node);
    const cx = node.position.x + size.w / 2;
    const cy = node.position.y + size.h / 2;
    return cx >= box.position.x && cx <= box.position.x + box.w
      && cy >= box.position.y && cy <= box.position.y + box.h;
  }

  async function decideFrontier(nodeId) {
    const entry = (metaRef.current.nodesMeta || {})[nodeId] || {};
    if (entry.locked === true) {
      notify("这张卡已经拍过板并锁上了：要重选先解锁");
      return;
    }

    if (modeRef.current !== "live") {
      pushHistory();
      const nextMeta = clone(metaRef.current);
      nextMeta.nodesMeta = {
        ...nextMeta.nodesMeta,
        [nodeId]: { ...(nextMeta.nodesMeta[nodeId] || {}), frontierStatus: "decided", locked: true },
      };
      const unlocked = [];
      for (const [id, item] of Object.entries(nextMeta.nodesMeta)) {
        if (id === nodeId || !item || item.frontierStatus !== "blocked") continue;
        const deps = Array.isArray(item.dependsOn) ? item.dependsOn : [];
        if (!deps.length) continue;
        if (!deps.every((dep) => (nextMeta.nodesMeta[dep] || {}).locked === true)) continue;
        nextMeta.nodesMeta[id] = { ...item, frontierStatus: "frontier" };
        unlocked.push(id);
      }
      setMeta(nextMeta);
      setNodes((prev) => prev.map((node) => {
        if (node.id === nodeId) {
          return { ...node, data: { ...node.data, frontierStatus: "decided", locked: true } };
        }
        if (unlocked.includes(node.id)) {
          return { ...node, data: { ...node.data, frontierStatus: "frontier" } };
        }
        return node;
      }));
      notify(unlocked.length
        ? `已拍板并锁定；下游 ${unlocked.length} 张升为待定（独立预览不写盘）`
        : "已拍板并锁定（独立预览不写盘）");
      return;
    }

    try {
      await saveNow();
      const result = await bridge.applyLayoutOps({
        canvasPath: docRef.current.canvasPath,
        expectedMtimeMs: docRef.current.mtimeMs,
        actor: "human",
        ops: [{ op: "decideFrontier", nodeId }],
      });
      if (result && result.saved) {
        docRef.current = { ...docRef.current, mtimeMs: Number(result.mtimeMs) || docRef.current.mtimeMs };
        setDocInfo(docRef.current);
        const fresh = await bridge.loadCanvas(docRef.current.canvasPath);
        applyLoad(fresh, { keepHistory: true });
        const unlocked = (result.diff && result.diff.unlockedFrontier) || [];
        notify(unlocked.length ? `已拍板并加锁；下游 ${unlocked.length} 张升为待定` : "已拍板并加锁");
      } else if (result && result.conflict) {
        setConflictPath(result.conflictPath || "");
        setSaveState("conflict");
      }
    } catch (err) {
      notify(`拍板失败：${err && err.message ? err.message : err}`);
    }
  }

  /** 否决一条分支：只改状态标，卡留在原处；id、坐标与连线一个不动。 */
  async function rejectBranch(nodeId) {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;

    if (modeRef.current !== "live") {
      pushHistory();
      setNodes((prev) => prev.map((item) => (
        item.id === nodeId
          ? { ...item, data: { ...item.data, frontierStatus: "rejected" } }
          : item
      )));
      setMeta((prev) => ({
        ...prev,
        nodesMeta: {
          ...prev.nodesMeta,
          [nodeId]: { ...(prev.nodesMeta[nodeId] || {}), frontierStatus: "rejected" },
        },
      }));
      notify("已否掉这条分支：卡留在原处，状态标改成「已否决」");
      return;
    }

    try {
      await saveNow();
      const result = await bridge.applyLayoutOps({
        canvasPath: docRef.current.canvasPath,
        expectedMtimeMs: docRef.current.mtimeMs,
        actor: "human",
        ops: [{ op: "rejectBranch", nodeId }],
      });
      if (result && result.saved) {
        docRef.current = { ...docRef.current, mtimeMs: Number(result.mtimeMs) || docRef.current.mtimeMs };
        setDocInfo(docRef.current);
        const fresh = await bridge.loadCanvas(docRef.current.canvasPath);
        applyLoad(fresh, { keepHistory: true });
        notify("已否掉这条分支：卡留在原处，节点 id 一个没删");
      } else if (result && result.conflict) {
        setConflictPath(result.conflictPath || "");
        setSaveState("conflict");
      }
    } catch (err) {
      notify(`否掉分支失败：${err && err.message ? err.message : err}`);
    }
  }

  function startSpotlight(nodeId) {
    setCtxMenu(null);
    setSpotlightId(nodeId);
  }

  function spotlightTextOf(spot) {
    if (!spot) return null;
    const blocks = [];
    for (const nodeId of spot.chainIds) {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      if (!node) continue;
      const text = String(node.data?.text || node.data?.label || node.data?.file || "").trim();
      if (text) blocks.push(text);
    }
    if (!blocks.length) return null;
    const head = `聚光：只带上游链路（${spot.chainIds.length} 张卡，${spot.steps} 步上游）`;
    return { head, text: [head, "", ...blocks].join("\n\n"), titles: spot.chainTitles };
  }

  async function sendSpotlightContext() {
    const payload = spotlightTextOf(spotlight);
    if (!payload) return;
    try {
      const sent = await bridge.sendSelectionToContext(payload.text, {
        mode: "spotlight",
        nodeIds: spotlight.chainIds,
        titles: payload.titles,
      });
      notify(sent
        ? `已带入 AI 上下文：${payload.titles.join(" → ")}`
        : `独立预览：本该只发送这 ${payload.titles.length} 张 —— ${payload.titles.join(" → ")}`);
    } catch (err) {
      notify(`带入上下文失败：${err && err.message ? err.message : err}`);
    }
  }

  async function askSpotlightAi() {
    const payload = spotlightTextOf(spotlight);
    if (!payload) return;
    try {
      const sent = await bridge.askAiAboutSelection(
        `${payload.text}\n\n请只就这条链路追问我：哪一步还没经真实运行验证？`,
      );
      notify(sent
        ? "已带着这条上游链路去问 AI"
        : `独立预览：本该带上这 ${payload.titles.length} 张去问 —— ${payload.titles.join(" → ")}`);
    } catch (err) {
      notify(`问 AI 失败：${err && err.message ? err.message : err}`);
    }
  }

  /** 打开问 AI 浮条：优先用传进来的卡，其次用当前唯一选中的卡。 */
  function openAskAi(nodeId) {
    const picked = nodeId
      || (nodesRef.current.find((node) => node.selected && node.type !== "frame") || {}).id;
    const node = picked ? nodesRef.current.find((item) => item.id === picked) : null;
    if (!node || node.type === "frame") {
      notify("先选中一张卡，再问 AI");
      return;
    }
    setAskFor({
      nodeId: node.id,
      nodeTitle: nodeTitleOf(node, (metaRef.current.nodesMeta || {})[node.id]) || "空白卡",
    });
  }

  /** 回答落卡：源卡右侧放一张草稿卡，正文=问题标题+回答，走同一套 nodesMeta 与写盘路径。 */
  function landAnswerCard(sourceId, question, answer, modelLabel) {
    const src = nodesRef.current.find((node) => node.id === sourceId);
    const srcWidth = Number(src?.width || src?.style?.width) || 320;
    const x = src ? snap8(src.position.x + srcWidth + 72) : 160;
    const y = src ? snap8(src.position.y) : 160;
    const heading = String(question).replace(/\s+/g, " ").trim().slice(0, 60);
    const srcTitle = src ? nodeTitleOf(src, (metaRef.current.nodesMeta || {})[sourceId]) || "空白卡" : "空白卡";
    const footer = src ? `\n\n> 来自「${srcTitle}」` : "";
    const id = newId();
    pushHistory();
    setNodes((prev) => [
      ...prev.map((node) => (node.selected ? { ...node, selected: false } : node)),
      {
        id,
        type: "card",
        position: { x, y },
        style: { width: 380, height: 240 },
        selected: true,
        data: { text: `### ${heading}\n\n${answer}${footer}`, role: "claim", locked: false, proposal: null },
      },
    ]);
    setMeta((prev) => ({
      ...prev,
      nodesMeta: {
        ...prev.nodesMeta,
        [id]: { role: "claim", archiveTier: "open", locked: false, origin: { kind: "ai", ref: sourceId }, humanEdited: true },
      },
    }));
    markDirty();
    // 等新卡挂载后一次性取景（布局调度，不是动画硬等）；过渡落定由取景 Promise 回读。
    setTimeout(() => {
      cancelPendingCamera();
      settleCamera(fitRef.current?.fitView({ nodes: [{ id: sourceId }, { id }], duration: motionDuration(260), padding: 1.4, maxZoom: 1 }));
    }, 80);
    notify(`回答已落成右侧草稿卡（${modelLabel}${modeRef.current === "live" ? "，已写盘" : "，独立预览不写盘"}）`);
  }

  async function submitAskAi(question) {
    if (!askFor || asking) return;
    const text = String(question || "").trim();
    if (!text) return;
    const target = nodesRef.current.find((node) => node.id === askFor.nodeId);
    const nodeText = String(target?.data?.text || target?.data?.label || "");
    setAsking(true);
    try {
      const reply = await bridge.askAi({
        nodeId: askFor.nodeId,
        nodeTitle: askFor.nodeTitle,
        question: text,
        canvasPath: docRef.current.canvasPath,
      });
      if (!reply || !reply.answer) {
        // 真宿主里没有本地桥：退回原来的「发消息给宿主」通道，绝不假装有回答。
        const sent = await bridge.askAiAboutSelection(`${nodeText}\n\n问题：${text}`);
        notify(sent ? "已把这张卡与问题发给宿主 AI" : "当前环境没有接上 AI 通道");
        return;
      }
      landAnswerCard(askFor.nodeId, text, reply.answer, reply.model || "本地回答");
      setAskFor(null);
    } catch (err) {
      notify(`问 AI 失败：${err && err.message ? err.message : err}`);
    } finally {
      setAsking(false);
    }
  }

  async function submitCloseout(payload) {
    const canvasPath = docRef.current.canvasPath;
    const withUnderstanding = {
      ...payload,
      understanding: String((payload && payload.understanding) || "").trim(),
    };
    if (modeRef.current === "live") {
      try {
        const result = await bridge.saveKnowledgeCard({ canvasPath, ...withUnderstanding });
        if (result && result.cardPath) {
          const nextCard = {
            cardPath: result.cardPath,
            version: result.version || "v1.0",
            versions: Array.isArray(result.versions) ? result.versions : [],
          };
          setPairedCard(nextCard);
          const nextDoc = { ...docRef.current, cardVersion: nextCard.version };
          docRef.current = nextDoc;
          setDocInfo(nextDoc);
          setMeta((prev) => ({
            ...prev,
            verifiedAt: result.verifiedAt,
            knowledgeCardPath: result.cardPath,
          }));
          setShowCloseout(false);
          notify(result.archivedVersionPath
            ? `已归档 ${result.cardPath}（${nextCard.version}）；上一版已只读保留`
            : `已归档 ${result.cardPath}（${nextCard.version}）`);
        }
      } catch (err) {
        notify(`收口失败：${err && err.message ? err.message : err}`);
      }
      return;
    }

    const archivedAt = new Date().toISOString();
    const markdown = buildKnowledgeCardMarkdown({ ...withUnderstanding, sourceCanvas: canvasPath, archivedAt });
    const safeTitle = withUnderstanding.title
      .replace(/[\\/:*?"<>|\s]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "知识卡";
    try {
      await bridge.downloadFile(`${safeTitle}.card.md`, markdown, "text/markdown");
      setMeta((prev) => ({
        ...prev,
        verifiedAt: archivedAt,
        knowledgeCardPath: `${safeTitle}.card.md`,
      }));
      setShowCloseout(false);
      notify(`独立预览：已导出 ${safeTitle}.card.md（没写进工作区）`);
    } catch (err) {
      notify(`导出失败：${err && err.message ? err.message : err}`);
    }
  }

  /** 版本回退：服务端先把当前主卡归档，再以新版本号写回目标历史版的内容。 */
  async function rollbackCloseout(targetVersion) {
    const canvasPath = docRef.current.canvasPath;
    if (modeRef.current !== "live") {
      notify("独立预览里没有历史快照：接上工作区之后才能回退");
      return;
    }
    try {
      const result = await bridge.rollbackKnowledgeCard({ canvasPath, targetVersion });
      if (result && result.cardPath) {
        const nextCard = {
          cardPath: result.cardPath,
          version: result.version || "v1.0",
          versions: Array.isArray(result.versions) ? result.versions : [],
        };
        setPairedCard(nextCard);
        const nextDoc = { ...docRef.current, cardVersion: nextCard.version };
        docRef.current = nextDoc;
        setDocInfo(nextDoc);
        setMeta((prev) => ({ ...prev, knowledgeCardPath: result.cardPath }));
        notify(`已回退到 ${targetVersion}：主卡现为 ${nextCard.version}，历史快照都保留`);
      }
    } catch (err) {
      notify(`回退失败：${err && err.message ? err.message : err}`);
    }
  }

  async function exportCanvas() {
    try {
      const canvasObj = toCanvas(nodesRef.current, edgesRef.current);
      const name = `${baseName(docRef.current.canvasPath)}.canvas`;
      await bridge.downloadFile(name, `${JSON.stringify(canvasObj, null, 2)}\n`);
      notify(`已导出 ${name}`);
    } catch (err) {
      notify(`导出失败：${err && err.message ? err.message : err}`);
    }
  }

  async function openFolder() {
    try {
      await bridge.openVaultFolder();
    } catch (err) {
      notify(`打开文件夹失败：${err && err.message ? err.message : err}`);
    }
  }

  async function createCanvas(rawName, options = {}) {
    const name = String(rawName || "").replace(/\.canvas$/i, "").trim();
    if (!name) return;
    const dir = String(options.dir || "").replace(/^\/+|\/+$/g, "");
    const canvasPath = dir ? `${dir}/${name}.canvas` : `${name}.canvas`;
    const summary = String(options.summary || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const seed = [
      `### ${String(options.title || name).trim()}`,
      "",
      summary ? `- 从这张标本卡来：${summary}` : "- 现在卡住的具体现象：",
      "- 做到什么程度算解决：",
    ].join("\n");
    try {
      await bridge.applyLayoutOps({
        canvasPath,
        actor: "human",
        ops: [{
          op: "addCard",
          id: newId(),
          role: "problem",
          x: 80,
          y: 80,
          width: 380,
          height: 180,
          text: seed,
        }],
      });
      const fresh = await bridge.loadCanvas(canvasPath);
      applyLoad(fresh);
      setShowFiles(false);
      notify(`已新建 ${canvasPath}`);
    } catch (err) {
      notify(`新建失败：${err && err.message ? err.message : err}`);
    }
  }

  /** 第 2 页用标本卡开画布：联机就落一张真画布，独立预览只起一张本地问题卡。 */
  async function createSpecimenCanvas(payload = {}) {
    const name = String(payload.name || payload.title || "").replace(/\.canvas$/i, "").trim();
    if (!name) return;
    const dir = String(payload.dir || "").replace(/^\/+|\/+$/g, "");
    const canvasPath = dir ? `${dir}/${name}.canvas` : `${name}.canvas`;
    if (modeRef.current !== "live") {
      onNavigate("canvas");
      openStandaloneCanvas(canvasPath, payload.title || name);
      notify(`独立预览：已按这张卡起一张「${payload.title || name}」画布（不写盘）`);
      return;
    }
    await createCanvas(name, payload);
    onNavigate("canvas");
  }

  async function openFiles() {    setShowFiles((open) => !open);
    if (modeRef.current !== "live") return;
    try {
      const result = await bridge.listCanvases();
      const list = (result && result.canvases) || [];
      // 冲突副本不进切换清单，主画布清单只认真实画布。
      setCanvases(list.filter((item) => item && !isConflictCopyPath(item.path)));
    } catch (err) {
      notify(`列画布失败：${err && err.message ? err.message : err}`);
    }
  }

  /** 外部写入提醒条之「同步磁盘新版」：保留当前画布路径与历史栈，重载磁盘最新内容。 */
  async function syncExternalLatest() {
    if (modeRef.current !== "live" || externalBusy) return;
    clearTimeout(saveTimer.current);
    setExternalBusy(true);
    try {
      const fresh = await bridge.loadCanvas(docRef.current.canvasPath);
      applyLoad(fresh, { keepHistory: true });
      notify(externalCopy.autoSynced);
    } catch (err) {
      notify(externalCopy.syncFailed(err && err.message ? err.message : err));
    } finally {
      setExternalBusy(false);
    }
  }

  /** 外部写入提醒条之「保留我的编辑（先不覆盖）」：收起提醒、保留当前内容与旧写盘基线，暂不覆盖磁盘。 */
  function keepExternalMine() {
    const diskMtime = Number(externalChange && externalChange.diskMtimeMs);
    if (Number.isFinite(diskMtime) && diskMtime > 0) externalMutedMtimeRef.current = diskMtime;
    clearTimeout(saveTimer.current);
    setExternalChange(null);
    setExternalBusy(false);
    setSaveState("dirty");
    notify(externalCopy.keptMine);
  }

  /** 冲突三选一之「保留磁盘新版」：重载磁盘最新内容，主画布路径保持不变。 */
  async function reloadLatest() {
    if (modeRef.current !== "live") return;
    clearTimeout(saveTimer.current);
    try {
      const fresh = await bridge.loadCanvas(docRef.current.canvasPath);
      applyLoad(fresh, { keepHistory: true });
      notify("已保留磁盘新版：已重载磁盘最新内容，当前画布仍是主画布");
    } catch (err) {
      notify(`重载失败：${err && err.message ? err.message : err}`);
    }
  }

  function applyToolResult(params) {
    const sc = (params && params.structuredContent) || {};
    const hasCanvas = sc.canvas && Array.isArray(sc.canvas.nodes);
    const raw = sc.initialData || (hasCanvas ? sc : null);
    if (raw) {
      applyLoad({
        canvasPath: sc.canvasPath || raw.canvasPath,
        canvas: raw.canvas || raw,
        meta: raw.meta || sc.meta,
        mtimeMs: raw.mtimeMs == null ? sc.mtimeMs : raw.mtimeMs,
        pairedCard: Object.prototype.hasOwnProperty.call(sc, "pairedCard") ? sc.pairedCard : undefined,
      });
      return;
    }
    const touched = Array.isArray(sc.aiHighlightIds) && sc.aiHighlightIds.length;
    if (touched || sc.saved || typeof sc.mtimeMs === "number") {
      (async () => {
        try {
          const fresh = await bridge.loadCanvas(sc.canvasPath || docRef.current.canvasPath);
          applyLoad(fresh, { keepHistory: true });
          if (touched) {
            focusNodes(sc.aiHighlightIds);
            notify(`AI 刚动过 ${sc.aiHighlightIds.length} 张卡，已刷新并定位`);
          }
        } catch (err) {
          notify(`刷新失败：${err && err.message ? err.message : err}`);
        }
      })();
    }
  }

  // —— 画布交互 ——
  function onNodesChange(changes) {
    const list = Array.isArray(changes) ? changes : [];
    // 锁定卡 Delete / Backspace 原地拦截：命中的 remove 变更当场滤掉，绝不先假删再报错。
    const isBlockedRemove = (change) => (
      change && change.type === "remove" && (isLockedId(change.id) || stackLocked(change.id))
    );
    const blocked = list.filter(isBlockedRemove);
    if (blocked.length) notify("已锁定卡片不能删除：先解锁");
    let safeChanges = blocked.length ? list.filter((change) => !isBlockedRemove(change)) : list;
    if (!safeChanges.length) return;
    // 问题卡受保护：键盘 Delete / Backspace 同样不误删画布起点。
    const problemRemoves = safeChanges.filter((change) => (
      change && change.type === "remove" && isProblemId(change.id)
    ));
    if (problemRemoves.length) notify("问题卡是画布起点：受保护，不能删除");
    if (problemRemoves.length) {
      safeChanges = safeChanges.filter((change) => !problemRemoves.includes(change));
      if (!safeChanges.length) return;
    }
    // 文件夹不能静默连根删：键盘 Delete 转入确认弹窗，确认后一步可撤销。
    const folderRemoves = safeChanges.filter((change) => (
      change && change.type === "remove" && isStackEntry(metaRef.current, change.id)
    ));
    if (folderRemoves.length) {
      requestDeleteFolder(folderRemoves[0].id);
      return;
    }
    const group = groupDragRef.current;
    setNodes((prev) => {
      const next = applyNodeChanges(safeChanges, prev);
      if (!group || !group.childIds.size) return next;
      // 框选时分组与成员会一起被选中，画布引擎已按选中集挪过一次：这里只补没被挪的成员。
      const moved = new Set(safeChanges.filter((change) => change.type === "position" && change.position).map((change) => change.id));
      const move = safeChanges.find((change) => change.type === "position" && change.id === group.id && change.position);
      if (!move) return next;
      const before = prev.find((item) => item.id === group.id);
      if (!before) return next;
      const dx = move.position.x - before.position.x;
      const dy = move.position.y - before.position.y;
      if (!dx && !dy) return next;
      return next.map((item) => (
        group.childIds.has(item.id) && !moved.has(item.id)
          ? { ...item, position: { x: item.position.x + dx, y: item.position.y + dy } }
          : item
      ));
    });
    const finished = safeChanges
      .filter((change) => change.type === "position" && change.dragging === false)
      .map((change) => change.id)
      .filter(Boolean);
    if (finished.length) {
      // 新拖动过的卡记上 humanEdited：机器人之后不能静默覆盖它的位置。
      setMeta((prev) => {
        const nodesMeta = { ...prev.nodesMeta };
        for (const id of finished) nodesMeta[id] = { ...(nodesMeta[id] || {}), humanEdited: true };
        return { ...prev, nodesMeta };
      });
    }
    const dirty = safeChanges.some((change) => (
      change.type === "remove"
      || (change.type === "position" && change.dragging === false)
    ));
    if (dirty) markDirty();
  }

  /**
   * 节点点击（引用旧 #11 / Issue #36）：按住 Shift / Ctrl / ⌘ 点卡片时保底累加多选。
   * React Flow 内部仍按自己的 multiSelectionActive 处理一次；这里按「点击前选中集」再校正一遍，
   * 选中变多选、再点摘掉单张，绝不因内部状态不同步退回单选。
   */
  function onNodeClick(event, node) {
    if (!event || !node || !node.id) return;
    const additive = Boolean(event.shiftKey || event.ctrlKey || event.metaKey);
    if (!additive) return;
    const id = node.id;
    if (node.selected) {
      setNodes((prev) => prev.map((item) => (
        item.id === id && item.selected ? { ...item, selected: false } : item
      )));
      return;
    }
    const keep = new Set(
      nodesRef.current.filter((item) => item && item.selected && item.id).map((item) => item.id),
    );
    keep.add(id);
    setNodes((prev) => prev.map((item) => (
      keep.has(item.id) && !item.selected ? { ...item, selected: true } : item
    )));
  }

  function onEdgesChange(changes) {
    setEdges((prev) => applyEdgeChanges(changes, prev));
    if (changes.some((change) => change.type === "remove")) markDirty();
  }

  function onConnect(connection) {
    if (!connection || !connection.source || !connection.target) return;
    const id = newId();
    pushHistory();
    setEdges((prev) => [...prev, {
      id,
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle || sourceHandleId(sideOfHandle(connection.sourceHandle, "right")),
      targetHandle: connection.targetHandle || targetHandleId(sideOfHandle(connection.targetHandle, "left")),
      type: "pill",
      markerEnd: "url(#cmv-arrow)",
      data: { label: "关系", route: "ortho", strength: "solid" },
    }]);
    markDirty();
  }

  /** 拖已有连线的端点换绑到另一张卡：id 与关系标签原样保留，只改两端。 */
  function onReconnect(oldEdge, connection) {
    if (!oldEdge || !connection || !connection.source || !connection.target) return;
    pushHistory();
    setEdges((prev) => prev.map((edge) => (
      edge.id === oldEdge.id
        ? {
          ...edge,
          source: connection.source,
          target: connection.target,
          sourceHandle: connection.sourceHandle || edge.sourceHandle,
          targetHandle: connection.targetHandle || edge.targetHandle,
        }
        : edge
    )));
    markDirty();
    notify("已把这条连线换接到新的一端");
  }

  // —— 站内剪贴板：复制、再制、粘贴与剪贴板图片入 assets/ ——

  function copySelection() {
    const picked = nodesRef.current.filter((node) => node.selected && node.type !== "frame");
    if (!picked.length) {
      notify("先选中卡片，再按 Ctrl+C");
      return false;
    }
    const metaMap = metaRef.current.nodesMeta || {};
    clipboardRef.current = picked.map((node) => ({
      type: node.type,
      x: node.position.x,
      y: node.position.y,
      width: Number(node.width || node.style?.width) || 320,
      height: Number(node.height || node.style?.height) || 200,
      data: clone(node.data || {}),
      meta: {
        role: (metaMap[node.id] || {}).role,
        display: (metaMap[node.id] || {}).display,
        title: (metaMap[node.id] || {}).title,
        color: node.data?.color || "",
        heightLocked: (metaMap[node.id] || {}).heightLocked === true,
      },
    }));
    notify(`已复制 ${picked.length} 张卡`);
    return true;
  }

  /** 错峰落点：从起点按 32px 斜向找空位，避开已有卡与本轮刚贴出的卡。 */
  function freeSlotFor(startX, startY, width, height, placed) {
    let x = snap8(startX);
    let y = snap8(startY);
    const busy = (px, py) => {
      const overlaps = (node) => (
        Math.abs(node.position.x - px) < width + 16
        && Math.abs(node.position.y - py) < height + 16
      );
      if (nodesRef.current.some((node) => node.type !== "frame" && overlaps(node))) return true;
      return placed.some((rect) => Math.abs(rect.x - px) < width + 16 && Math.abs(rect.y - py) < height + 16);
    };
    for (let tries = 0; tries < 40; tries += 1) {
      if (!busy(x, y)) break;
      x = snap8(x + PASTE_STEP);
      y = snap8(y + PASTE_STEP);
    }
    return { x, y };
  }

  function pasteFromClipboard(dx = PASTE_STEP, dy = PASTE_STEP) {
    const items = clipboardRef.current;
    if (!items.length) {
      notify("站内剪贴板还空着：先选中卡片按 Ctrl+C");
      return false;
    }
    pushHistory();
    const placed = [];
    const created = items.map((item) => {
      const slot = freeSlotFor(item.x + dx, item.y + dy, item.width, item.height, placed);
      placed.push({ x: slot.x, y: slot.y });
      const role = item.meta.role || "claim";
      const display = item.meta.display || "";
      const data = {
        ...item.data,
        role,
        ...(display ? { display } : {}),
        locked: false,
        proposal: null,
        stale: false,
        heightLocked: item.meta.heightLocked === true,
        color: item.meta.color || item.data.color || "",
      };
      return {
        id: newId(),
        type: item.type,
        position: slot,
        style: { width: item.width, height: item.height },
        data,
        role,
        display,
        heightLocked: data.heightLocked,
      };
    });
    setNodes((prev) => [...prev, ...created.map((item) => ({
      id: item.id,
      type: item.type,
      position: item.position,
      style: item.style,
      data: item.data,
    }))]);
    setMeta((prev) => {
      const nodesMeta = { ...prev.nodesMeta };
      for (const item of created) {
        nodesMeta[item.id] = { role: item.role, archiveTier: "open", heightLocked: item.heightLocked };
        if (item.display) nodesMeta[item.id].display = item.display;
        // 标题跟着一起复制：粘出来的卡不该把标题丢回正文首行。
        if (item.meta.title) nodesMeta[item.id].title = item.meta.title;
      }
      return { ...prev, nodesMeta };
    });
    markDirty();
    notify(`已粘贴 ${created.length} 张卡：错峰 ${PASTE_STEP}px 并避开已有卡片`);
    return true;
  }

  function duplicateSelection() {
    const picked = nodesRef.current.filter((node) => node.selected && node.type !== "frame");
    if (picked.length) {
      copySelection();
      pasteFromClipboard(PASTE_STEP, PASTE_STEP);
      return;
    }
    pasteFromClipboard(PASTE_STEP, PASTE_STEP);
  }

  /** 系统剪贴板里的图片或短视频：有就直接落进 assets/ 成一张无框图卡。 */
  async function readClipboardImageFiles() {
    if (typeof navigator === "undefined" || !navigator.clipboard || typeof navigator.clipboard.read !== "function") {
      return [];
    }
    try {
      const items = await navigator.clipboard.read();
      const files = [];
      for (const item of items) {
        const type = (item.types || []).find((mime) => /^(image|video)\//i.test(String(mime)));
        if (!type) continue;
        const blob = await item.getType(type);
        const ext = MIME_EXT[type] || (String(type).split("/")[1] || "png").split("+")[0] || "png";
        const name = `剪贴板素材-${Date.now()}-${files.length + 1}.${ext === "jpeg" ? "jpg" : ext}`;
        files.push(new File([blob], name, { type }));
      }
      return files;
    } catch {
      return [];
    }
  }

  async function pasteBoard() {
    const center = projectRef.current
      ? projectRef.current.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
      : { x: 160, y: 160 };
    pasteBoardAtRef.current = Date.now();
    const files = await readClipboardImageFiles();
    // 按下快捷键后粘贴事件已经接走素材时，这条异步通道不再重复落一遍。
    if (Date.now() - pasteHandledAtRef.current < 600) return;
    if (files.length) {
      const canWrite = modeRef.current === "live" || Boolean(bridge && bridge.httpMode);
      if (!canWrite) {
        notify("独立预览：剪贴板素材要接上宿主或 npm run standalone 才会落进 assets/");
        return;
      }
      await importMediaFiles(files, center);
      return;
    }
    pasteFromClipboard();
  }

  // —— 画布内检索：Ctrl/Cmd+F 打开顶部紧凑搜索条 ——

  /** 单张节点可被搜到的全部文本：标题、正文、文件名、分组标签与备注。 */
  function searchHayOf(node) {
    if (!node) return "";
    const entry = (metaRef.current.nodesMeta || {})[node.id] || {};
    return [
      nodeTitleOf(node, entry),
      node.data?.text || "",
      node.data?.label || "",
      node.data?.file || "",
      node.data?.caption || "",
      node.data?.stackTitle || "",
      entry.title || "",
      entry.stackTitle || "",
      entry.remark || "",
    ].join(" ").toLowerCase();
  }

  /** 穿透整张画布与折叠文件夹内部的结构化命中：记录所属 stackId 与文件夹标题。 */
  function searchMatchItemsOf(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return [];
    const nodesMeta = metaRef.current.nodesMeta || {};
    const items = [];
    for (const node of nodesRef.current) {
      if (!searchHayOf(node).includes(q)) continue;
      const entry = nodesMeta[node.id] || {};
      const ownerEntry = entry.stackId ? nodesMeta[entry.stackId] : null;
      const folded = Boolean(entry.stackId && ownerEntry
        && (isStackEntry({ nodesMeta }, entry.stackId) || ownerEntry.container === "folder" || ownerEntry.role === "stack")
        && ownerEntry.collapsed !== false);
      items.push({
        nodeId: node.id,
        stackId: folded ? entry.stackId : "",
        label: nodeTitleOf(node, entry) || node.data?.stackTitle || entry.stackTitle || node.data?.caption || "空白卡",
        inFolderLabel: folded ? (cleanFolderTitle(ownerEntry.stackTitle) || "未命名文件夹") : "",
      });
    }
    // 文件夹本身排前面，成员逐条跟在后面，读起来有层次。
    return items.sort((a, b) => Number(Boolean(a.stackId)) - Number(Boolean(b.stackId)));
  }

  function searchMatchesOf(query) {
    return searchMatchItemsOf(query).map((item) => item.nodeId);
  }

  function focusSearchHit(hit) {
    const nodeId = typeof hit === "string" ? hit : (hit && hit.nodeId) || "";
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    const size = sizeOf(node);
    const inst = fitRef.current;
    const nodesMeta = metaRef.current.nodesMeta || {};
    const entry = nodesMeta[nodeId] || {};
    const ownerId = (typeof hit === "object" && hit && hit.stackId) || entry.stackId || "";
    const ownerEntry = ownerId ? nodesMeta[ownerId] : null;
    const ownerNode = ownerId ? nodesRef.current.find((item) => item.id === ownerId) : null;
    if (ownerId && ownerEntry && (isStackEntry({ nodesMeta }, ownerId) || ownerEntry.container === "folder" || ownerEntry.role === "stack") && ownerNode) {
      // 命中折叠文件夹内部成员：先展开文件夹并高亮该卡，再把背景画布居中到文件夹代表。
      colorOpenIntentRef.current = "";
      setColorWheelOpen(false);
      setFolderColorPreview(null);
      setExpandedStackId(ownerId);
      setHighlightedMemberId(nodeId);
      setNodes((prev) => prev.map((item) => ({ ...item, selected: item.id === ownerId })));
      if (inst) {
        const ownerSize = sizeOf(ownerNode);
        const ownerZoom = Math.max(0.6, Math.min(1, typeof inst.getZoom === "function" ? inst.getZoom() : 1));
        settleCamera(inst.setCenter(ownerNode.position.x + ownerSize.w / 2, ownerNode.position.y + ownerSize.h / 2, {
          zoom: ownerZoom,
          duration: motionDuration(220),
        }));
      }
      return;
    }
    const current = inst && typeof inst.getZoom === "function" ? inst.getZoom() : 1;
    // 命中卡一律拉到可读比例再居中：远景下跳过去也看得清字。
    const zoom = Math.max(0.85, Math.min(1.2, current || 1));
    setExpandedStackId((prev) => (prev ? "" : prev));
    setHighlightedMemberId("");
    setNodes((prev) => prev.map((item) => ({ ...item, selected: item.id === nodeId })));
    if (inst) {
      settleCamera(inst.setCenter(node.position.x + size.w / 2, node.position.y + size.h / 2, { zoom, duration: motionDuration(220) }));
    }
  }

  function stepSearch(delta) {
    const hits = searchMatchItemsOf(searchQueryRef.current);
    if (!hits.length) return;
    // 用 ref 取当前游标：全局键盘监听只闭包一次，不能读初次渲染的 state。
    const next = (searchIndexRef.current + delta + hits.length) % hits.length;
    searchIndexRef.current = next;
    setSearchIndex(next);
    focusSearchHit(hits[next]);
  }

  function openSearch() {
    setSearchOpen(true);
    searchIndexRef.current = 0;
    setSearchIndex(0);
    // 等搜索框挂载后聚焦并全选（焦点调度，不是动效等待）。
    setTimeout(() => {
      const input = searchInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    }, 40);
  }

  function onMove(_, viewport) {
    if (viewport) {
      const zoom = Math.min(2, Math.max(0.12, Number(viewport.zoom) || 1));
      const nextViewport = { x: Number(viewport.x) || 0, y: Number(viewport.y) || 0, zoom };
      viewportRef.current = nextViewport;
      // 手绘叠加层跟着 React Flow 视口实时平移缩放：值没变就不触发重渲染。
      setPenViewport((prev) => (
        prev.x === nextViewport.x && prev.y === nextViewport.y && prev.zoom === nextViewport.zoom
          ? prev
          : nextViewport
      ));
      // 视口存盘防抖（不是动效硬等）：保留 260ms，避免拖动期间反复写 localStorage。
      clearTimeout(viewportSaveTimer.current);
      viewportSaveTimer.current = setTimeout(saveViewportNow, 260);
    }
    syncZoomUi(viewport && viewport.zoom);
  }

  /** 屏幕坐标 → 流坐标：优先用 React Flow 实例换算，缩放平移后也落在指尖。 */
  function screenToFlowPoint(clientX, clientY) {
    const inst = projectRef.current;
    if (inst && typeof inst.screenToFlowPosition === "function") {
      return inst.screenToFlowPosition({ x: clientX, y: clientY });
    }
    const rect = flowWrapRef.current ? flowWrapRef.current.getBoundingClientRect() : null;
    const vp = viewportRef.current;
    const left = rect ? rect.left : 0;
    const top = rect ? rect.top : 0;
    return { x: (clientX - left - vp.x) / vp.zoom, y: (clientY - top - vp.y) / vp.zoom };
  }

  function strokePointsAttr(points) {
    return (Array.isArray(points) ? points : [])
      .map((p) => `${Number(p[0]).toFixed(1)},${Number(p[1]).toFixed(1)}`)
      .join(" ");
  }

  /**
   * 橡皮：指针经过的可见笔画（不在文件夹里的）按 14/zoom 加半个线宽做局部擦除。
   * 命中的折线段被挖掉，剩余连续段拆成独立笔画；一次按压只压一步撤销，整段擦完才移除。
   */
  function eraseStrokesAt(pt) {
    const zoom = viewportRef.current.zoom || 1;
    const tolerance = ERASER_TOLERANCE_PX / zoom;
    const annotations = Array.isArray(metaRef.current.annotations) ? metaRef.current.annotations : [];
    const result = eraseAnnotationsAt(annotations, pt, tolerance, () => newId());
    if (!result.changed) return false;
    const gesture = eraseGestureRef.current;
    if (!gesture || !gesture.pushed) {
      pushHistory();
      if (gesture) gesture.pushed = true;
    }
    const nextMeta = { ...metaRef.current, annotations: result.annotations };
    metaRef.current = nextMeta;
    setMeta(nextMeta);
    markDirty();
    return true;
  }

  function onPenPointerDown(event) {
    if (tool !== "pen" && tool !== "highlighter" && tool !== "eraser") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const pt = screenToFlowPoint(event.clientX, event.clientY);
    try {
      if (penOverlayRef.current && typeof penOverlayRef.current.setPointerCapture === "function" && event.pointerId != null) {
        penOverlayRef.current.setPointerCapture(event.pointerId);
      }
    } catch {
      /* 个别环境不支持指针捕获：不影响画线 */
    }
    if (tool === "eraser") {
      erasingRef.current = true;
      eraseGestureRef.current = { pushed: false };
      eraseStrokesAt(pt);
      return;
    }
    const isHighlighter = tool === "highlighter";
    const draft = {
      tool,
      color: normalizePenColor(penColorRef.current || DEFAULT_PEN_COLOR),
      width: strokeWidthFor(tool, penSizeRef.current),
      opacity: isHighlighter ? 0.34 : 1,
      points: [[pt.x, pt.y]],
    };
    penDraftRef.current = draft;
    setPenDraft(draft);
  }

  function onPenPointerMove(event) {
    if (tool !== "pen" && tool !== "highlighter" && tool !== "eraser") return;
    if (tool === "eraser") {
      if (!erasingRef.current) return;
      event.preventDefault();
      eraseStrokesAt(screenToFlowPoint(event.clientX, event.clientY));
      return;
    }
    const draft = penDraftRef.current;
    if (!draft) return;
    event.preventDefault();
    const pt = screenToFlowPoint(event.clientX, event.clientY);
    const last = draft.points[draft.points.length - 1];
    // 2px 采样门槛：路径轻量，落盘也干净。
    if (last && Math.hypot(pt.x - last[0], pt.y - last[1]) <= 2) return;
    draft.points.push([pt.x, pt.y]);
    setPenDraft({ ...draft, points: draft.points.slice() });
  }

  function finishPenStroke() {
    erasingRef.current = false;
    eraseGestureRef.current = null;
    const draft = penDraftRef.current;
    penDraftRef.current = null;
    setPenDraft(null);
    if (!draft || draft.points.length < 2) return;
    const ann = {
      id: newId(),
      tool: draft.tool,
      color: draft.color,
      width: draft.width,
      opacity: draft.opacity,
      points: draft.points.map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]),
    };
    pushHistory();
    const source = Array.isArray(metaRef.current.annotations) ? metaRef.current.annotations : [];
    const nextMeta = { ...metaRef.current, annotations: [...source, ann] };
    metaRef.current = nextMeta;
    setMeta(nextMeta);
    markDirty();
  }

  function onPenPointerUp(event) {
    if (tool !== "pen" && tool !== "highlighter" && tool !== "eraser") return;
    if (event && event.preventDefault) event.preventDefault();
    finishPenStroke();
    try {
      if (penOverlayRef.current && typeof penOverlayRef.current.releasePointerCapture === "function" && event.pointerId != null) {
        penOverlayRef.current.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* 指针已释放 */
    }
  }

  function onPaneContextMenu(event) {
    event.preventDefault();
    const pos = projectRef.current
      ? projectRef.current.screenToFlowPosition({ x: event.clientX, y: event.clientY })
      : { x: 120, y: 120 };
    setCtxMenu({ mode: "pane", x: event.clientX, y: event.clientY, flow: pos });
  }

  function onNodeContextMenu(event, node) {
    event.preventDefault();
    openNodeMenuAt(node, event.clientX, event.clientY);
  }

  /** 统一节点右键菜单（画布右键与底部聚焦胶囊「更多」共用同一份结构）。 */
  function openNodeMenuAt(node, x, y) {
    const picked = nodesRef.current.filter((item) => item.selected && item.type !== "frame");
    const multi = node.selected && picked.length >= 2;
    const entry = (metaRef.current.nodesMeta || {})[node.id] || {};
    if (node.type === "stack") lastStackIdRef.current = node.id;
    setCtxMenu({
      mode: multi ? "multi" : "card",
      x,
      y,
      nodeId: node.id,
      kind: node.type,
      frontier: node.data && node.data.frontierStatus === "frontier",
      stale: Boolean(node.data && node.data.stale),
      locked: Boolean((entry && entry.locked === true) || (node.data && node.data.locked)),
      muted: entry.muted === true,
      folded: entry.folded === true,
      folderIcon: normalizeFolderIcon(entry.folderIcon || node.data?.folderIcon || ""),
      count: picked.length,
      canUnpackGroup: node.type === "stack" && entry.packedFromGroup === true && Boolean(entry.originGroup),
    });
  }

  /** T16：多选「更多」菜单入口；只收对齐与批量删除，不再重复胶囊上的「收成文件夹 / 改色」。 */
  function openMultiMenuAt(x, y) {
    setCtxMenu({ mode: "multi", x, y });
  }

  function onEdgeContextMenu(event, edge) {
    event.preventDefault();
    setCtxMenu({
      mode: "edge",
      x: event.clientX,
      y: event.clientY,
      edgeId: edge.id,
      edgeRoute: (edge.data && edge.data.route) || "ortho",
    });
  }

  function onFlowDoubleClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!String(target.className || "").includes("react-flow__pane")) return;
    const pos = projectRef.current
      ? projectRef.current.screenToFlowPosition({ x: event.clientX, y: event.clientY })
      : { x: 120, y: 120 };
    // 空白处双击：在光标流坐标原地生成新卡并直接聚焦标题输入，视野一分不动。
    addCard(pos, "claim", { autoFocus: "title" });
  }

  // —— 启动与宿主消息 ——
  useEffect(() => {
    let cancelled = false;
    bridge.onToolInput = (args) => {
      // 宿主点名某张画布：直接落到第 3 页，不让人再点一次。
      if (args && args.canvasPath) {
        onNavigate("canvas");
        notify(`正在打开 ${args.canvasPath}`);
      }
    };
    bridge.onToolResult = (params) => applyToolResult(params);
    bridge.onStatus = (message) => {
      if (message && !message.includes("已连接宿主")) notify(message);
    };
    bridge.onHostContext = () => {
      /* 宿主给的主题只作参考：本机手动选过的昼夜优先级更高，已持久化。 */
    };

    (async () => {
      const connected = await bridge.connect();
      if (cancelled) return;
      if (!connected) {
        const params = new URLSearchParams(location.search);
        if (params.get("fixture") === "all") {
          mountFixture();
          return;
        }
        // 玄关已经先点开一张（或正在打开）时，别用演示问题卡把它顶掉。
        if (docRef.current && docRef.current.canvasPath) {
          setMode("standalone");
          setSaveState("standalone");
          return;
        }
        const seed = buildAnchorSeed();
        applyLocal({ nodes: seed.nodes, edges: seed.edges }, seed.meta, "演示画布.canvas");
        setMode("standalone");
        setSaveState("standalone");
        requestHome();
        if (params.has("demo")) notify("演示模式：单张问题卡起手，独立预览不写盘");
        else notify("独立预览模式：未连接宿主，可看可改但不写盘");
        return;
      }
      // 独立模式立即加载；宿主模式保留首轮消息宽限（连接调度，不是动效等待）。
      const runBootLoad = async () => {
        if (cancelled || bootLoadedRef.current) return;
        try {
          await loadInitialCanvas();
        } catch (err) {
          if (cancelled) return;
          bootLoadedRef.current = true;
          const message = err && err.message ? err.message : String(err);
          setBootError(message);
          notify(`读取画布失败：${message}`);
        }
      };
      if (bridge.httpMode) {
        await runBootLoad();
      } else {
        setTimeout(runBootLoad, 1500);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(saveTimer.current);
      clearTimeout(toastTimer.current);
      clearTimeout(toastExitTimer.current);
      clearTimeout(viewportSaveTimer.current);
      saveViewportNow();
    };
    // 只在挂载时接线一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 当前画布写入地址栏与 sessionStorage：刷新后仍停在当前画布，replaceState 不污染历史栈。
  useEffect(() => {
    if (page !== "canvas" || mode !== "live" || !docInfo.canvasPath) return;
    persistCanvasLocation(docInfo.canvasPath);
  }, [page, mode, docInfo.canvasPath]);

  // 独立模式每 2.5 秒对比磁盘版本；页面不可见 / 冲突态 / 保存中 / 已在提醒态时由轮询内部跳过。
  useEffect(() => {
    if (!bridge.httpMode || typeof bridge.checkCanvasVersion !== "function") return undefined;
    const timer = setInterval(() => { pollCanvasVersion(); }, EXTERNAL_POLL_MS);
    return () => clearInterval(timer);
    // 依赖全是 ref 与稳定 setter：挂载后只建一枚轮询定时器
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // —— 快捷键与拖入 ——
  useEffect(() => {
    const onKeyDown = (event) => {
      const typing = isTypingTarget(event.target);
      const meta = event.metaKey || event.ctrlKey;
      const key = String(event.key || "").toLowerCase();

      // 空格是临时手型：按住拖画布，松开立刻回原来的工具。
      if (event.code === "Space" && !event.repeat) {
        if (consumesSpace(event.target) || spaceToolRef.current) return;
        event.preventDefault();
        spaceToolRef.current = toolRef.current;
        setTool("pan");
        return;
      }

      // F2：重命名选中的文件夹；选中单张卡片时直接进入卡片标题编辑（焦点不在输入框时）。
      if (key === "f2") {
        if (typing) return;
        const selectedStack = nodesRef.current.find((node) => node.selected && node.type === "stack");
        if (selectedStack) {
          event.preventDefault();
          beginRenameStack(selectedStack.id);
          return;
        }
        if (expandedStackIdRef.current && isStackEntry(metaRef.current, expandedStackIdRef.current)) {
          event.preventDefault();
          beginRenameStack(expandedStackIdRef.current);
          return;
        }
        // 选中单张卡片：F2 直接进入该卡标题编辑，不必先按 Esc 退选中（Issue #36）。
        const selectedCardNodes = nodesRef.current.filter((node) => node.selected && node.type === "card");
        if (selectedCardNodes.length === 1) {
          event.preventDefault();
          const cardId = selectedCardNodes[0].id;
          setCardTitleEdit((prev) => ({ id: cardId, nonce: (prev.nonce || 0) + 1 }));
          return;
        }
        const candidate = lastStackIdRef.current || "";
        const stillThere = candidate && nodesRef.current.some((node) => node.id === candidate && node.type === "stack");
        if (stillThere) {
          event.preventDefault();
          beginRenameStack(candidate);
        }
        return;
      }

      // ?：打开 / 收起键鼠帮助（焦点不在输入框时）；Esc 再逐层退出。
      if (key === "?" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setHelpOpen((open) => !open);
        return;
      }

      if (!meta) return;
      // ⌘/Ctrl+K：打开画布内搜索胶囊（F 同样可开）。
      if (key === "k" && !typing && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        setMoreMenuOpen(false);
        setNewMenuOpen(false);
        openSearch();
        return;
      }
      // ⌘/Ctrl+E：打开或收起「导出与备份」面板（覆盖浏览器默认的聚焦地址栏搜索）。
      if (key === "e" && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (exportOpenRef.current) setExportOpen(false);
        else openExportPanel("canvas");
        return;
      }
      if (key === "z" && !event.shiftKey) {
        if (typing) return;
        event.preventDefault();
        undo();
        return;
      }
      if ((key === "z" && event.shiftKey) || key === "y") {
        if (typing) return;
        event.preventDefault();
        redo();
        return;
      }
      if (key === "c" && !typing) {
        // 有真实文本选区时让浏览器照常复制，不抢。
        const picked = typeof window.getSelection === "function" ? String(window.getSelection()) : "";
        if (picked) return;
        event.preventDefault();
        copySelection();
        return;
      }
      // Ctrl/⌘+D：新建文件夹（阻止浏览器加书签的默认动作）；输入框 / 可编辑区里让位给输入本身。
      if (key === "d") {
        if (typing || event.shiftKey || event.altKey) return;
        event.preventDefault();
        addFolder();
        return;
      }
      if (key === "v" && !typing) {
        event.preventDefault();
        pasteBoard();
        return;
      }
      if (key === "f" && !typing) {
        event.preventDefault();
        openSearch();
      }
    };
    const onKeyUp = (event) => {
      if (event.code !== "Space" || !spaceToolRef.current) return;
      setTool(spaceToolRef.current);
      spaceToolRef.current = "";
    };
    const onBlur = () => {
      if (!spaceToolRef.current) return;
      setTool(spaceToolRef.current);
      spaceToolRef.current = "";
    };
    // V13：Esc 严格逐层退出——菜单 → 色轮 → 弹窗 → 原地编辑 / 文件夹内部 → 清空选中；
    // 优先级由 interaction-grammar.js 的纯函数给出，每次只退最顶一层，绝不误删卡片。
    const onEsc = (event) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;
      const typing = isTypingTarget(event.target);
      const layer = resolveEscLayer({
        ctxMenu: Boolean(ctxMenuRef.current),
        moreMenu: moreMenuRef.current,
        newMenu: newMenuRef.current,
        colorWheel: colorWheelRef.current,
        help: helpRef.current,
        appearance: appearanceRef.current,
        export: exportOpenRef.current,
        confirm: Boolean(confirmDeleteStackRef.current),
        inlineEdit: Boolean(renamingStackIdRef.current || edgeEditRef.current),
        folderInside: Boolean(expandedStackIdRef.current || sheetIdRef.current),
        selection: nodesRef.current.some((node) => node.selected),
        search: searchOpenRef.current,
        spotlight: Boolean(spotlightIdRef.current),
        tool: toolRef.current === "pen" || toolRef.current === "highlighter" || toolRef.current === "eraser",
      });

      if (layer === "menu") {
        if (moreMenuRef.current) {
          setMoreMenuOpen(false);
          return;
        }
        if (newMenuRef.current) {
          setNewMenuOpen(false);
          return;
        }
        if (ctxMenuRef.current) {
          setCtxMenu(null);
          return;
        }
        return;
      }
      if (layer === "colorWheel") {
        if (colorWheelRef.current) {
          setColorWheelOpen(false);
          setFolderColorPreview(null);
          return;
        }
        return;
      }
      if (layer === "dialog") {
        if (helpRef.current) {
          setHelpOpen(false);
          return;
        }
        if (appearanceRef.current) {
          setAppearanceOpen(false);
          return;
        }
        if (exportOpenRef.current) {
          setExportOpen(false);
          return;
        }
        if (confirmDeleteStackRef.current) {
          setConfirmDeleteStack(null);
          return;
        }
        return;
      }
      // 输入框 / 可编辑区里按 Esc 让位给文字本身（原地编辑各自收束，不跳层清选中）。
      if (typing) return;
      if (layer === "editing") {
        if (renamingStackIdRef.current) {
          cancelRenameStack(renamingStackIdRef.current);
          return;
        }
        if (edgeEditRef.current) {
          setEdgeEdit(null);
          return;
        }
        if (expandedStackIdRef.current) {
          setExpandedStackId("");
          setHighlightedMemberId("");
          return;
        }
        if (sheetIdRef.current) {
          setSheetId("");
          return;
        }
        return;
      }

      // 最后一层：清空选中之前，先逐个退掉画笔工具、检索与聚光灯，仍然一次只退一层。
      if (toolRef.current === "pen" || toolRef.current === "highlighter" || toolRef.current === "eraser") {
        penDraftRef.current = null;
        erasingRef.current = false;
        eraseGestureRef.current = null;
        setPenDraft(null);
        setTool("select");
        return;
      }
      if (searchOpenRef.current) {
        setSearchOpen(false);
        return;
      }
      if (spotlightIdRef.current) {
        setSpotlightId("");
        return;
      }
      if (nodesRef.current.some((node) => node.selected)) {
        setNodes((prev) => prev.map((node) => (
          node.selected ? { ...node, selected: false } : node
        )));
        return;
      }
      setHighlightedMemberId("");
    };
    const onDragOver = (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (event) => {
      // 占位卡自己吞掉的 drop 不再走全局导入。
      if (event.defaultPrevented) return;
      const files = Array.from((event.dataTransfer && event.dataTransfer.files) || []);
      if (!files.length) return;
      event.preventDefault();
      const pos = screenToFlowPoint(event.clientX, event.clientY);
      const pointEl = typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(event.clientX, event.clientY)
        : null;
      // T10-2：图片扔到「待补真图」占位卡上 → 原地替换成真图（保留 id、位置与连线）。
      const mediaEl = pointEl ? pointEl.closest?.(".react-flow__node-media") : null;
      const mediaId = mediaEl ? String(mediaEl.getAttribute("data-id") || "") : "";
      if (mediaId) {
        const mediaEntry = (metaRef.current.nodesMeta || {})[mediaId];
        if (mediaEntry && mediaEntry.placeholder === true) {
          replacePlaceholderWithFiles(mediaId, files);
          return;
        }
      }
      // 外部文件直接扔到文件夹上：先导入，再立刻收进这个文件夹。
      const hitEl = pointEl ? pointEl.closest?.(".react-flow__node-stack") : null;
      const hitId = hitEl ? String(hitEl.getAttribute("data-id") || "") : "";
      const hitEntry = hitId ? (metaRef.current.nodesMeta || {})[hitId] : null;
      const targetStackId = hitEntry && isStackEntry(metaRef.current, hitId) && hitEntry.collapsed !== false ? hitId : "";
      importMediaFiles(files, pos, targetStackId ? { stackId: targetStackId } : {});
    };
    const onPaste = (event) => {
      if (isTypingTarget(event.target)) return;
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      const files = [];
      if (clipboard.files && clipboard.files.length) files.push(...Array.from(clipboard.files));
      if (!files.length && clipboard.items) {
        for (const item of Array.from(clipboard.items)) {
          if (!item || item.kind !== "file") continue;
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length) {
        event.preventDefault();
        pasteHandledAtRef.current = Date.now();
        const named = files.map((file, index) => nameClipboardFile(file, index));
        // T10-2：当前选中「待补真图」占位卡时，粘贴图片原地替换它；否则照旧贴在视口中心。
        const selectedPlaceholder = nodesRef.current.find((item) => {
          if (!item || !item.selected) return false;
          const entry = (metaRef.current.nodesMeta || {})[item.id];
          return Boolean(entry && entry.placeholder === true);
        });
        if (selectedPlaceholder && named.some((file) => isImageFileName(String((file && file.name) || "")) || /^image\//i.test(String((file && file.type) || "")))) {
          replacePlaceholderWithFiles(selectedPlaceholder.id, named);
          return;
        }
        const center = projectRef.current
          ? projectRef.current.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
          : { x: 160, y: 160 };
        importMediaFiles(named, center);
        return;
      }
      // 站内卡片粘贴已由按键监听处理时，这里不重复贴第二遍。
      if (Date.now() - pasteBoardAtRef.current < 600) return;
      if (clipboardRef.current.length) {
        event.preventDefault();
        pasteHandledAtRef.current = Date.now();
        pasteFromClipboard();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onEsc);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onEsc);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ctxMenu) return undefined;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  // 删除文件夹确认弹窗：Esc 取消（捕获阶段只收这一层，不连底下的画布状态一起清掉）。
  useEffect(() => {
    if (!confirmDeleteStack) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setConfirmDeleteStack(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [confirmDeleteStack]);

  // 工具离开画笔 / 荧光笔时，丢掉画到一半的草稿与橡皮按压状态。
  useEffect(() => {
    if (tool === "pen" || tool === "highlighter") return;
    penDraftRef.current = null;
    erasingRef.current = false;
    eraseGestureRef.current = null;
    setPenDraft((prev) => (prev ? null : prev));
  }, [tool]);

  // —— 自检夹具：只在 ?fixture=all 时挂载，四类节点 + 一套前沿决策分支 ——
  function mountFixture() {
    const anchor = buildAnchorSeed("今晚只跑通一条路径：画布能存能读", ["拖卡能存", "提案能印入"]);
    const anchorId = anchor.nodes[0].id;
    const frontierId = "fix-frontier";
    const altId = "fix-frontier-alt";
    const blockedId = "fix-blocked";
    const mediaId = "fix-media";
    const blueprintId = "fix-blueprint";
    const groupId = "fix-group";
    const foldedId = "fix-folded";
    const canvasObj = {
      nodes: [
        ...anchor.nodes,
        { id: groupId, type: "group", x: 80, y: 300, width: 520, height: 300, label: "导读区｜分组拖动自检" },
        { id: mediaId, type: "file", x: 110, y: 350, width: 360, height: 220, file: "assets/演示截图.png" },
        {
          id: frontierId,
          type: "text",
          x: 520,
          y: 80,
          width: 340,
          height: 210,
          text: "### 先定：今晚只跑通一条真实路径\n\n- 先把端到端最小可用版跑通\n- 附录与配图都往后排",
        },
        {
          id: altId,
          type: "text",
          x: 520,
          y: 340,
          width: 340,
          height: 190,
          text: "### 另一条路：先把附录补完再跑主流程\n\n- 好处是心里有底\n- 坏处是今晚可能一条都没跑通",
        },
        {
          id: blockedId,
          type: "text",
          x: 940,
          y: 80,
          width: 320,
          height: 180,
          text: "### 等上面拍板才动手：截图比对怎么写进卡里\n\n- 真实运行截图拖进来\n- 与事前预测并排",
        },
        {
          id: blueprintId,
          type: "text",
          x: 940,
          y: 320,
          width: 320,
          height: 220,
          text: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 200 140\"><rect x=\"14\" y=\"14\" width=\"70\" height=\"40\" fill=\"none\"/><rect x=\"116\" y=\"86\" width=\"70\" height=\"40\" fill=\"none\"/><path d=\"M84 34h20v72h12\" fill=\"none\"/><circle cx=\"104\" cy=\"34\" r=\"2.4\"/></svg>",
        },
        {
          id: foldedId,
          type: "text",
          x: 520,
          y: 600,
          width: 320,
          height: 150,
          text: "早先试过的废路：先上云端同步\n\n- 光是配账号就花了一晚\n- 折叠只记在侧车，卡仍摆在台面上",
        },
      ],
      edges: [
        { id: "fix-e1", fromNode: anchorId, toNode: frontierId, fromSide: "right", toSide: "left", toEnd: "arrow", label: "推出选择" },
        { id: "fix-e2", fromNode: anchorId, toNode: altId, fromSide: "right", toSide: "left", toEnd: "arrow", label: "另一条路" },
        { id: "fix-e3", fromNode: frontierId, toNode: blockedId, fromSide: "right", toSide: "left", toEnd: "arrow", label: "拍板后才动" },
        { id: "fix-e4", fromNode: blockedId, toNode: blueprintId, fromSide: "bottom", toSide: "top", toEnd: "arrow", label: "画成骨架" },
      ],
    };
    const metaObj = createEmptyMeta();
    metaObj.nodesMeta = {
      [anchorId]: { role: "problem", locked: false, archiveTier: "open" },
      [groupId]: { archiveTier: "open" },
      [mediaId]: { role: "material", display: "frameless-media", archiveTier: "half", foldedGroupId: groupId },
      [frontierId]: {
        role: "decision",
        frontierStatus: "frontier",
        cost: "附录与配图全部推到明天上午",
        archiveTier: "open",
      },
      [altId]: {
        role: "decision",
        frontierStatus: "frontier",
        cost: "今晚可能一条路径都没跑通",
        archiveTier: "open",
      },
      [blockedId]: {
        role: "decision",
        frontierStatus: "blocked",
        dependsOn: [frontierId],
        archiveTier: "open",
      },
      [foldedId]: { role: "claim", archiveTier: "half" },
      [blueprintId]: { role: "material", display: "frameless-media", archiveTier: "open" },
    };
    metaObj.edgesMeta = {
      "fix-e1": { route: "ortho" },
      "fix-e2": { route: "ortho" },
      "fix-e3": { route: "ortho" },
      "fix-e4": { route: "ortho" },
    };
    applyLocal(canvasObj, metaObj, "夹具画布.canvas");
    setMode("standalone");
    setSaveState("standalone");
    requestFit();
    notify("自检夹具：前沿分支 / 受阻卡 / 折叠分组 / 可拖动分组都已挂上（独立预览）");
  }

  // 玄关与书匣只通过这一只接口叫画布干活：加载、独立演示起手、按标本卡开画布、提示。
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = { loadCanvas, openStandaloneCanvas, createSpecimenCanvas, notify };
  });

  const api = useRef(null);
  // —— 可选 Harness 壳（V11）：人类通道写 extensions["problem-harness"]，真实落盘一律走 V03 extension_write ——
  async function persistHarnessExtension(nextExt, note) {
    if (!nextExt) return;
    const prevMeta = metaRef.current;
    if (modeRef.current !== "live") {
      const nextMeta = {
        ...prevMeta,
        extensions: { ...(prevMeta.extensions || {}), [HARNESS_KEY]: nextExt },
      };
      metaRef.current = nextMeta;
      setMeta(nextMeta);
      if (note) notify(`${note}（独立预览不写盘）`);
      return;
    }
    try {
      // 先把画布与其他元数据同步到磁盘，拿到最新 mtime，再只改这一个扩展键。
      await saveNow();
      const result = await bridge.callTool("extension_write", {
        canvasPath: docRef.current.canvasPath,
        key: HARNESS_KEY,
        patch: nextExt,
        merge: "replace",
        expectedMtimeMs: docRef.current.mtimeMs,
      });
      if (!result || !result.saved) throw new Error("扩展写入未确认保存");
      const savedExt = result.data && typeof result.data === "object" ? result.data : nextExt;
      const nextMeta = {
        ...metaRef.current,
        extensions: { ...(metaRef.current.extensions || {}), [HARNESS_KEY]: savedExt },
      };
      metaRef.current = nextMeta;
      setMeta(nextMeta);
      if (Number.isFinite(Number(result.mtimeMs)) && Number(result.mtimeMs) > 0) {
        docRef.current = { ...docRef.current, mtimeMs: Number(result.mtimeMs) };
        setDocInfo(docRef.current);
      }
      setSaveState("synced");
      if (note) notify(note);
    } catch (err) {
      notify(`关卡状态落盘失败：${err && err.message ? err.message : err}`);
    }
  }

  function harnessConfirmGate(gateId, answerText, patch) {
    const ext = readHarnessExtension(metaRef.current);
    if (!ext) return;
    const base = patch && typeof patch === "object" ? patchHarnessExtension(ext, patch) : null;
    const next = base ? confirmHarnessGate(base, gateId, answerText) : confirmHarnessGate(ext, gateId, answerText);
    if (!next) return;
    const gate = (ext.gates || []).find((item) => item.id === gateId);
    persistHarnessExtension(next, `已确认过关${gate ? `：${gate.label}` : ""}`);
  }

  function harnessSkipGate(gateId, reason, patch) {
    const ext = readHarnessExtension(metaRef.current);
    if (!ext) return;
    const base = patch && typeof patch === "object" ? patchHarnessExtension(ext, patch) : null;
    const next = base ? skipHarnessGate(base, gateId, reason) : skipHarnessGate(ext, gateId, reason);
    if (!next) return;
    persistHarnessExtension(next, "已跳过此关（保留跳过印章）");
  }

  // V12：证据 / 方案取舍 / 下一步 / 四段卡 / 教别人迁移的草稿与记录，统一经 extension_write（V03）落盘。
  function harnessPatch(patch, note) {
    const ext = readHarnessExtension(metaRef.current);
    if (!ext || !patch || typeof patch !== "object") return;
    const next = patchHarnessExtension(ext, patch);
    if (!next) return;
    persistHarnessExtension(next, note || "已保存关卡记录");
  }

  function harnessSetMode(nextMode) {
    const ext = readHarnessExtension(metaRef.current);
    if (!ext || ext.mode === nextMode) return;
    const next = switchHarnessMode(ext, nextMode);
    if (!next) return;
    const labels = { light: "轻量", standard: "标准", deep: "深度" };
    persistHarnessExtension(next, `关卡模式：${labels[nextMode] || nextMode}`);
  }

  if (!api.current) api.current = {};
  // 每次渲染换上新回调：节点组件里点开的「摊开」「纸面」「移出牌堆」永远拿到最新盘面。
  Object.assign(api.current, {
    notify,
    // 只读预览 / 独立静态页没有本地桥时，文件节点据此给出人话原因，而不是空框。
    assetOffline: mode !== "live" && !(bridge && bridge.httpMode),
    assetHttpMode: Boolean(bridge && bridge.httpMode),
    updateText,
    updateTitle,
    resizeNode,
    toggleLock,
    toggleGroupFold,
    toggleMuted,
    updateEdgeLabel,
    resolveProposal,
    readAsset,
    describeAsset,
    openVaultFile,
    replacePlaceholder: replacePlaceholderWithFiles,
    setPermission,
    focusNodes,
    selectNode,
    decideFrontier,
    rejectBranch,
    confirmStale,
    startSpotlight,
    setNodeColor,
    setColorForIds,
    deleteNode,
    toggleEdgeRoute,
    deleteEdge,
    expandStack,
    collapseStack,
    setStackLayout,
    setStackOrder,
    setMemberShelfPos,
    clearInhale,
    openSheet,
    closeSheet,
    fitNodeHeight,
    addToStack,
    removeFromStack,
    unstack,
    stackSelection,
    packGroupToFolder,
    // V05 持久容器：新建空夹、就地改名、三动作分离与分组可逆（全部走同一撤销栈）。
    addFolder,
    beginRenameStack,
    cancelRenameStack,
    renameStack,
    ejectAllFromStack,
    clearFolder,
    unpackFolderToGroup,
    requestDeleteFolder,
    cancelDeleteFolder,
    deleteFolderConfirmed,
    screenToFlowPoint,
    saveSheetText,
    // V11 可选 Harness 壳：确认 / 跳过 / 模式切换都是人类点击后经 extension_write 落盘。
    harnessConfirmGate,
    harnessSkipGate,
    harnessSetMode,
    harnessPatch,
  });

  const spotlight = useMemo(() => {
    if (!spotlightId) return null;
    return computeAncestorSpotlight(spotlightId, nodes, edges, meta);
  }, [spotlightId, nodes, edges, meta]);

  // T16：多选不再另起顶部批量浮条，所有选中动作统一收进底部唯一聚焦操作区（ContextCapsule）。
  const selectedCards = useMemo(
    () => nodes.filter((node) => node.selected && node.type !== "frame"),
    [nodes],
  );
  const singleSelected = selectedCards.length <= 1;
  // 选中集合一变就轻量上报给独立模式本地桥（非独立模式静默跳过）。
  const selectedIdKey = useMemo(
    () => nodes.filter((node) => node && node.selected && node.id).map((node) => node.id).join("\u0001"),
    [nodes],
  );
  useEffect(() => {
    scheduleUiStateReport(320);
  }, [selectedIdKey]);

  // T18：普通卡 / 问题卡 / 文件夹 / 混合选择统一开放同一只底部色轮；选中集合一换就收起色轮并清预览。
  const colorEligible = useMemo(() => canColorSelection(selectedCards), [selectedCards]);
  const selectedColorIds = useMemo(
    () => readSelectedColorables(selectedCards).colorables.map((node) => node.id),
    [selectedCards],
  );
  const selectedColorKey = selectedColorIds.join("\u0001");
  const selectedFolderIds = useMemo(
    () => selectedCards.filter((node) => node.type === "stack").map((node) => node.id),
    [selectedCards],
  );
  useEffect(() => {
    if (colorOpenIntentRef.current && colorEligible && selectedColorKey === colorOpenIntentRef.current) {
      colorOpenIntentRef.current = "";
      return;
    }
    colorOpenIntentRef.current = "";
    setColorWheelOpen(false);
    setFolderColorPreview(null);
  }, [selectedColorKey, colorEligible]);
  useEffect(() => () => {
    if (colorConfirmTimer.current) clearTimeout(colorConfirmTimer.current);
  }, []);

  // 摊开一叠时整盘退淡：只留空间上下文，不切页面；叠内的成员卡交给浮纸面逐张读。
  const stackView = useMemo(
    () => (expandedStackId ? collectStackView(meta) : null),
    [expandedStackId, meta],
  );
  const stackMemberSet = useMemo(() => {
    if (!stackView) return new Set();
    const entry = (meta.nodesMeta || {})[expandedStackId] || {};
    const members = new Set(Array.isArray(entry.memberIds) ? entry.memberIds : []);
    members.add(expandedStackId);
    return members;
  }, [stackView, meta, expandedStackId]);

  const harnessExt = useMemo(() => readHarnessExtension(meta), [meta]);

  // V14：调色预览只改视图层渲染（不碰 nodes 真源、不入撤销栈、不触发落盘）。
  const previewedNodes = useMemo(
    () => (folderColorPreview ? previewFolderColor(nodes, folderColorPreview.ids, folderColorPreview.hex) : nodes),
    [nodes, folderColorPreview],
  );

  // T10-3：折叠整组的成员只在视图层隐身，分组位置与尺寸由 meta.foldedGeometry 快照兜底。
  const foldedGroupView = useMemo(
    () => collectFoldedGroupView(nodes, meta),
    [nodes, meta],
  );

  // 聚光灯与牌堆只改视图层：成员与原连线保留在底表，渲染态按叠收放实时映射。
  const viewNodes = useMemo(() => {
    const nodesMeta = meta.nodesMeta || {};
    const titleById = new Map(nodes.map((node) => [
      node.id,
      nodeTitleOf(node, nodesMeta[node.id]),
    ]));
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    // 临时文件摞（Stack）是只读视图层：几份 PDF / 文件位置重叠自然成一摞，不写 folderId 与任何 meta。
    const folderHidden = collectStackView(meta).hiddenIds;
    const fileStacks = detectFileStacks(nodes.filter((node) => !node.hidden && !folderHidden.has(node.id)));
    const fileStackByCover = new Map(fileStacks.map((item) => [item.coverId, item]));
    const fileStackFolded = new Set();
    for (const item of fileStacks) {
      for (const id of item.memberIds) if (id !== item.coverId) fileStackFolded.add(id);
    }
    const mapped = previewedNodes.map((node) => {
      // T18：主题也传给普通卡 / 问题卡，让色轮淡墨洗按当前昼夜取安全墨色。
      let data = { ...node.data, singleSelected, theme: theme === "dark" ? "dark" : "light" };
      // 只有问题卡且加载了合法扩展时才挂 Harness 数据；卸载后 data 里不留任何残留。
      if (node.data && node.data.role === "problem" && harnessExt) {
        data.harnessExt = harnessExt;
      }
      if (foldedGroupView.hiddenIds.has(node.id)) {
        return { ...node, hidden: true, data };
      }
      if (fileStackFolded.has(node.id)) {
        return { ...node, hidden: true, data };
      }
      const fileStack = fileStackByCover.get(node.id);
      if (fileStack) {
        const folded = {
          ...node,
          type: "fileStack",
          draggable: true,
          selectable: true,
          connectable: false,
          data: {
            ...data,
            files: fileStack.files,
            count: fileStack.count,
            title: fileStack.title,
          },
        };
        if (!spotlight || spotlight.nodeIds.has(node.id)) return folded;
        return { ...folded, className: "spot-dim" };
      }
      if (node.type === "stack") {
        const entry = nodesMeta[node.id] || {};
        const memberIds = Array.isArray(entry.memberIds) ? entry.memberIds : (node.data?.memberIds || []);
        const kinds = { card: 0, image: 0, file: 0 };
        for (const id of memberIds) {
          const member = nodeById.get(id);
          if (!member) continue;
          const file = String(member.data?.file || "");
          if (!file) kinds.card += 1;
          else if (/\.(png|jpe?g|webp|gif|svg)$/i.test(file)) kinds.image += 1;
          else kinds.file += 1;
        }
        const kindSummary = [
          kinds.card ? `卡片 ${kinds.card}` : "",
          kinds.image ? `图片 ${kinds.image}` : "",
          kinds.file ? `文件 ${kinds.file}` : "",
        ].filter(Boolean).join(" · ");
        const invalidHere = dropInvalid && dropInvalid.id === node.id ? dropInvalid.reason : "";
        data = {
          ...data,
          stackTitle: cleanFolderTitle(entry.stackTitle) || cleanFolderTitle(node.data?.stackTitle) || "未命名文件夹",
          memberIds,
          memberTitles: memberIds.map((id) => titleById.get(id)).filter(Boolean),
          kindSummary,
          dropOver: dropStackId === node.id,
          dropInvalid: invalidHere,
          inhale: Boolean(inhale && inhale.id === node.id),
          inhaleKey: inhale && inhale.id === node.id ? inhale.seq : 0,
          collapsed: entry.collapsed !== false,
          fanLayout: entry.fanLayout === "list" ? "list" : "grid",
          renaming: renamingStackId === node.id,
          justCreated: createdStackId === node.id,
          canUnpackGroup: entry.packedFromGroup === true && Boolean(entry.originGroup),
          color: String(node.data?.color || ""),
          folderIcon: normalizeFolderIcon(entry.folderIcon || node.data?.folderIcon || ""),
          theme: theme === "dark" ? "dark" : "light",
          colorPreview: Boolean(folderColorPreview && folderColorPreview.ids.includes(node.id)),
          colorConfirm: Boolean(colorConfirm && colorConfirm.ids.includes(node.id)),
          colorConfirmSeq: colorConfirm ? colorConfirm.seq : 0,
        };
      }
      if (node.type === "card" && cardTitleEdit && cardTitleEdit.id === node.id) {
        data.titleEditNonce = cardTitleEdit.nonce;
      }
      let foldedFrame = false;
      if (node.type === "frame") {
        const entry = nodesMeta[node.id] || {};
        foldedFrame = entry.folded === true;
        data = {
          ...data,
          folded: foldedFrame,
          foldedCount: foldedGroupView.countById.get(node.id) || Math.max(0, Number(entry.foldedCount) || 0),
        };
      }
      // 折叠态标题条不允许拖走：展开时必须按侧车快照原样回到折叠前的位置与尺寸。
      const next = foldedFrame ? { ...node, data, draggable: false } : { ...node, data };
      if (!spotlight || spotlight.nodeIds.has(node.id)) return next;
      return { ...next, className: "spot-dim" };
    });
    return applyStackMeta(mapped, meta).map((node) => {
      const entry = nodesMeta[node.id] || {};
      const muted = entry.muted === true || (node.data && node.data.muted === true);
      if (!muted) return node;
      const className = [node.className, "node-muted"].filter(Boolean).join(" ");
      return { ...node, className, data: { ...(node.data || {}), muted: true } };
    });
  }, [nodes, meta, spotlight, singleSelected, dropStackId, dropInvalid, inhale, renamingStackId, createdStackId, cardTitleEdit, harnessExt, previewedNodes, folderColorPreview, colorConfirm, theme, foldedGroupView]);

  const flowNodes = useMemo(() => {
    if (!stackMemberSet.size && !foldedGroupView.hiddenIds.size) return viewNodes;
    return viewNodes.filter((node) => !stackMemberSet.has(node.id) && !foldedGroupView.hiddenIds.has(node.id));
  }, [viewNodes, stackMemberSet, foldedGroupView]);

  const viewEdges = useMemo(() => {
    const nonce = edgeEdit ? edgeEdit.nonce : 0;
    const mapped = edges.map((edge) => {
      const withNonce = edgeEdit && edgeEdit.id === edge.id
        ? { ...edge, data: { ...edge.data, editNonce: nonce } }
        : edge;
      if (!spotlight) return withNonce;
      return spotlight.edgeIds.has(edge.id)
        ? withNonce
        : { ...withNonce, style: { ...withNonce.style, opacity: 0.25 } };
    });
    return remapStackEdges(mapped, meta);
  }, [edges, meta, spotlight, edgeEdit]);

  const flowEdges = useMemo(() => {
    if (!stackMemberSet.size && !foldedGroupView.hiddenIds.size) return viewEdges;
    return viewEdges.filter((edge) => (
      !stackMemberSet.has(edge.source)
      && !stackMemberSet.has(edge.target)
      && !foldedGroupView.hiddenIds.has(edge.source)
      && !foldedGroupView.hiddenIds.has(edge.target)
    ));
  }, [viewEdges, stackMemberSet, foldedGroupView]);

  const frontierCount = useMemo(
    () => nodes.filter((node) => node.data && node.data.frontierStatus === "frontier").length,
    [nodes],
  );

  const detective = useMemo(() => {
    if (!showDetective) return { alerts: [], questions: [] };
    const canvasObj = toCanvas(nodes, edges);
    const result = analyzeCanvas(canvasObj, {}, meta);
    return { alerts: result.snapshot.alerts, questions: result.questions };
  }, [showDetective, nodes, edges, meta]);

  const canvasName = useMemo(() => baseName(docInfo.canvasPath), [docInfo.canvasPath]);

  // V09：导出与备份面板的数据源：文件夹候选、默认文件夹与选中卡片 id。
  const exportFolders = useMemo(
    () => nodes
      .filter((node) => node && node.type === "stack")
      .map((node) => ({
        id: node.id,
        title: cleanFolderTitle(meta.nodesMeta && meta.nodesMeta[node.id] && meta.nodesMeta[node.id].stackTitle)
          || cleanFolderTitle(node.data?.stackTitle)
          || "未命名文件夹",
      })),
    [nodes, meta],
  );
  const exportSelectedIds = useMemo(
    () => selectedCards.filter((node) => node && node.id).map((node) => node.id),
    [selectedCards],
  );
  const exportInitialFolderId = useMemo(() => {
    if (selectedFolderIds.length === 1) return selectedFolderIds[0];
    if (expandedStackId && exportFolders.some((item) => item.id === expandedStackId)) return expandedStackId;
    return exportFolders.length ? exportFolders[0].id : "";
  }, [selectedFolderIds, expandedStackId, exportFolders]);

  const problemQuestion = useMemo(() => {
    const nodesMeta = meta.nodesMeta || {};
    const node = nodes.find((item) => item.type !== "frame"
      && ((nodesMeta[item.id] || {}).role === "problem" || item.data?.role === "problem"));
    if (!node) return "还没有问题卡：双击空白处先写清这轮要解决什么";
    return nodeTitleOf(node, nodesMeta[node.id]) || "问题卡（还没写字）";
  }, [nodes, meta]);

  const pendingCount = (meta.proposals || []).length;
  const live = mode === "live";
  // 检索命中按当前节点现算：标题、正文、文件名、备注与折叠文件夹内部成员都能搜到。
  const searchMatchItems = searchMatchItemsOf(searchQuery);
  const searchMatches = searchMatchItems.map((item) => item.nodeId);
  const penToolActive = tool === "pen" || tool === "highlighter" || tool === "eraser";
  // 只有不属于任何文件夹的笔画直接画在画布上：收进文件夹的跟着藏，拆散后自动回来。
  const visibleAnnotations = (Array.isArray(meta.annotations) ? meta.annotations : [])
    .filter((ann) => ann && !ann.stackId && Array.isArray(ann.points) && ann.points.length >= 2);

  return (
    <CanvasCtx.Provider value={api.current}>
      <div className="stage" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />

      <div
        className={`flow-wrap${expandedStackId ? " has-expanded-stack" : ""}`}
        data-tool={penToolActive ? "pen" : tool}
        ref={flowWrapRef}
        onDoubleClick={onFlowDoubleClick}
      >
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onNodeClick={onNodeClick}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onReconnect={onReconnect}
          edgesReconnectable
          // 连线端点可见圆点保持 7px，隐形命中热区由 CSS 放大到 22px；这两项只放宽“拖到附近就算接上”的判定半径。
          connectionRadius={CONNECTION_SNAP_RADIUS}
          reconnectRadius={EDGE_RECONNECT_RADIUS}
          onNodeDragStart={handleNodeDragStart}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDragStop}
          onMove={onMove}
          onInit={() => {
            // 初始化与 resize 走同一个 560px 阈值，避免首帧判定和后续拖窗不一致。
            setNarrow(window.innerWidth <= NARROW_MAX);
            syncZoomFromFlow();
            syncZoomAfterPaint();
          }}
          onPaneContextMenu={onPaneContextMenu}
          onNodeContextMenu={onNodeContextMenu}
          onEdgeContextMenu={onEdgeContextMenu}
          onPaneClick={() => {
            if (spotlightId) setSpotlightId("");
          }}
          panOnDrag={!penToolActive && tool === "pan"}
          panOnScroll={false}
          selectionOnDrag={!penToolActive && tool === "select"}
          nodesDraggable={!penToolActive}
          // selectionKeyCode 必须显式关闭：React Flow v12 默认把它设成 Shift，会劫持 Shift 点击、丢掉累加多选（#11）。
          selectionKeyCode={null}
          multiSelectionKeyCode={["Shift", "Control", "Meta"]}
          zoomOnDoubleClick={false}
          minZoom={narrow ? 0.12 : 0.2}
          maxZoom={2}
          fitView={false}
          // 显式关闭按视口裁剪（#39）：旧标签页视口过期或首帧未测完时，裁剪会把节点整批剔出 DOM，留下空画布。
          onlyRenderVisibleElements={false}
          proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ type: "pill" }}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <svg className="svg-defs" width="0" height="0" aria-hidden="true">
            <defs>
              <marker id="cmv-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="var(--rule)" />
              </marker>
              <marker id="cmv-arrow-spine" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="var(--ink)" />
              </marker>
              <marker id="cmv-arrow-trace" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="var(--ink-2)" />
              </marker>
              <marker id="cmv-arrow-note" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="var(--ink-3)" />
              </marker>
            </defs>
          </svg>

          {mapOpen ? (
            <div className="minimap-dock" data-narrow={narrow ? "true" : undefined}>
              <MiniMap
                className="canvas-minimap"
                style={{ width: 180, height: 120 }}
                pannable
                zoomable
                maskColor={theme === "dark" ? "rgba(16, 15, 15, 0.62)" : "rgba(242, 240, 229, 0.72)"}
                maskStrokeColor="#BC5215"
                maskStrokeWidth={1.2}
                nodeColor={(node) => (
                  node.type === "frame"
                    ? "rgba(120, 112, 98, 0.18)"
                    : node.selected
                      ? "#BC5215"
                      : "rgba(120, 112, 98, 0.55)"
                )}
                nodeStrokeWidth={0}
                ariaLabel="画布缩略导航图"
              />
              <button
                type="button"
                className="minimap-close"
                title="收起缩略导航图"
                aria-label="收起缩略导航图"
                onClick={() => setMapOpen(false)}
              >
                ×
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="minimap-toggle"
              title="展开缩略导航图"
              aria-label="展开缩略导航图"
              onClick={() => setMapOpen(true)}
            >
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.4 4.2 6.2 2.8l3.6 1.4 3.8-1.4v9l-3.8 1.4-3.6-1.4-3.8 1.4z" />
                <path d="M6.2 2.8v9M9.8 4.2v9" />
              </svg>
            </button>
          )}
        </ReactFlow>
        {mode === "boot" ? (
          <div className="canvas-loading" role="status" aria-live="polite">
            <span className="canvas-loading-dot" aria-hidden="true" />
            <span>{bootError ? `画布载入失败：${bootError}` : "正在载入画布…"}</span>
          </div>
        ) : null}
        <svg
          ref={penOverlayRef}
          className="pen-overlay"
          data-active={penToolActive ? "true" : undefined}
          data-tool={penToolActive ? tool : undefined}
          onPointerDown={onPenPointerDown}
          onPointerMove={onPenPointerMove}
          onPointerUp={onPenPointerUp}
          onPointerCancel={onPenPointerUp}
        >
          <g transform={`translate(${penViewport.x} ${penViewport.y}) scale(${penViewport.zoom})`}>
            {visibleAnnotations.map((ann) => (
              <polyline
                key={ann.id}
                className="pen-stroke"
                points={strokePointsAttr(ann.points)}
                fill="none"
                stroke={ann.color || "#BC5215"}
                strokeWidth={Number(ann.width) || 2}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={ann.tool === "highlighter"
                  ? (Number.isFinite(Number(ann.opacity)) ? Number(ann.opacity) : 0.34)
                  : (Number.isFinite(Number(ann.opacity)) ? Number(ann.opacity) : 1)}
              />
            ))}
            {penDraft ? (
              <polyline
                className="pen-stroke pen-draft"
                points={strokePointsAttr(penDraft.points)}
                fill="none"
                stroke={penDraft.color}
                strokeWidth={penDraft.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={penDraft.opacity}
              />
            ) : null}
          </g>
        </svg>
      </div>

      {expandedStackId ? (
        <StackSheet
          stackId={expandedStackId}
          meta={meta}
          nodes={nodes}
          narrow={narrow}
          highlightedMemberId={highlightedMemberId}
        />
      ) : null}

      {sheetId ? (
        <SheetModal
          node={nodes.find((item) => item.id === sheetId) || null}
          meta={meta}
          pairedCard={pairedCard}
          theme={theme}
          onSaveText={saveSheetText}
          onFitHeight={fitNodeHeight}
          onResolveProposal={resolveProposal}
          onRollback={rollbackCloseout}
          onOpenVaultFile={openVaultFile}
          onReadAsset={readAsset}
          onDescribeAsset={describeAsset}
          onSaveMediaMeta={updateMediaMeta}
          onReplaceMediaFile={replaceMediaFile}
          onClose={() => setSheetId("")}
        />
      ) : null}

      {searchOpen ? (
        <div className="canvas-search-bar" role="search" aria-label="画布内检索">
          <div className="canvas-search-row">
            <svg className="canvas-search-icon" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <circle cx="8.8" cy="8.8" r="4.9" />
              <path d="m12.5 12.5 3.7 3.7" />
            </svg>
            <input
              ref={searchInputRef}
              className="canvas-search-input"
              value={searchQuery}
              placeholder="搜标题、正文或文件"
              aria-label="画布内检索关键词"
              spellCheck={false}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                searchIndexRef.current = 0;
                setSearchIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  stepSearch(event.shiftKey ? -1 : 1);
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSearchOpen(false);
                }
              }}
            />
            <span className="canvas-search-count" aria-hidden="true">
              {searchMatchItems.length ? `${Math.min(searchIndex + 1, searchMatchItems.length)} / ${searchMatchItems.length}` : "0 / 0"}
            </span>
            <button type="button" className="canvas-search-step" title="上一条（Shift+回车）" aria-label="上一条" onClick={() => stepSearch(-1)}>↑</button>
            <button type="button" className="canvas-search-step" title="下一条（回车）" aria-label="下一条" onClick={() => stepSearch(1)}>↓</button>
            <button type="button" className="canvas-search-step" title="关闭（Esc）" aria-label="关闭检索" onClick={() => setSearchOpen(false)}>×</button>
          </div>
          {searchQuery.trim() ? (
            searchMatchItems.length ? (
              <ul className="canvas-search-hits">
                {searchMatchItems.slice(0, 5).map((match) => (
                  <li key={`${match.stackId || "canvas"}:${match.nodeId}`}>
                    <button
                      type="button"
                      className="canvas-search-hit"
                      onClick={() => {
                        const index = searchMatchItems.findIndex((item) => item.nodeId === match.nodeId);
                        const next = index < 0 ? 0 : index;
                        searchIndexRef.current = next;
                        setSearchIndex(next);
                        focusSearchHit(match);
                      }}
                    >
                      <span className="canvas-search-hit-label">{match.label}</span>
                      {match.inFolderLabel ? (
                        <span className="canvas-search-hit-origin">来自「{match.inFolderLabel}」</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="canvas-search-note">没有命中：换个词，或先点空白退出检索。</p>
            )
          ) : null}
        </div>
      ) : null}

      <TopLeft
        canvasName={mode === "boot" ? (bootError ? "未载入画布" : "载入画布…") : canvasName}
        problemQuestion={mode === "boot" ? "正在读取磁盘画布，请稍候" : problemQuestion}
        saveState={mode === "boot" ? "loading" : saveState}
        onBack={() => {
          saveViewportNow();
          onNavigate("home");
        }}
        onOpenFiles={openFiles}
        onSaveNow={() => {
          if (!live) {
            notify("独立预览：没有宿主可写盘");
            return;
          }
          scheduleSave(0);
        }}
      />

      <TopRight
        permissionMode={normalizePermissionMode(meta.permissionMode)}
        onPermission={setPermission}
        pendingCount={pendingCount}
        onLocateProposal={() => {
          const proposal = (metaRef.current.proposals || [])[0];
          if (!proposal) return;
          selectNode(proposal.targetNodeId);
          notify("已飞到待审提案卡：点「● 印入」才落盘");
        }}
        theme={theme}
        lang={lang}
        onToggleTheme={onToggleTheme}
        onOpenExport={() => {
          setMoreMenuOpen(false);
          openExportPanel("canvas");
        }}
        onClose={() => {
          setMoreMenuOpen(false);
          setShowCloseout(true);
        }}
        onOpenSearch={() => {
          setMoreMenuOpen(false);
          setNewMenuOpen(false);
          openSearch();
        }}
        searchOpen={searchOpen}
        moreOpen={moreMenuOpen}
        onToggleMore={() => {
          setMoreMenuOpen((open) => !open);
          setNewMenuOpen(false);
          setCtxMenu(null);
        }}
        onCloseMore={() => setMoreMenuOpen(false)}
      />

      <BottomLeft
        onOpenAppearance={() => setAppearanceOpen(true)}
        onOpenHelp={() => {
          setMoreMenuOpen(false);
          setHelpOpen(true);
        }}
      />

      <BottomRight
        zoomPct={zoomPct}
        onZoomIn={() => zoomBy(1)}
        onZoomOut={() => zoomBy(-1)}
        onFit={fitAll}
        onResetZoom={resetZoom}
        canUndo={undoRef.current.length > 0}
        canRedo={redoRef.current.length > 0}
        onUndo={undo}
        onRedo={redo}
        newMenuOpen={newMenuOpen}
        onToggleNewMenu={() => {
          setNewMenuOpen((open) => !open);
          setMoreMenuOpen(false);
          setCtxMenu(null);
        }}
        onCloseNewMenu={() => setNewMenuOpen(false)}
        onAddCard={() => addCard(projectRef.current
          ? projectRef.current.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
          : { x: 160, y: 160 }, "claim", { autoFocus: "title" })}
        onAddProblem={() => addCard(projectRef.current
          ? projectRef.current.screenToFlowPosition({ x: window.innerWidth / 2 - 190, y: window.innerHeight / 2 - 100 })
          : { x: 160, y: 160 }, "problem", { autoFocus: "title" })}
        onAddGroup={() => addGroup(projectRef.current
          ? projectRef.current.screenToFlowPosition({ x: window.innerWidth / 2 - 260, y: window.innerHeight / 2 - 200 })
          : { x: 120, y: 120 })}
        onAddFolder={() => addFolder()}
      />

      {appearanceOpen ? (
        <AppearancePanel
          theme={theme}
          metaOverrides={meta.themeOverrides || {}}
          onOverridesChange={syncThemeOverrides}
          onClose={() => setAppearanceOpen(false)}
        />
      ) : null}

      {exportOpen ? (
        <ExportPanel
          bridge={bridge}
          live={live}
          canvasPath={docInfo.canvasPath}
          canvasName={canvasName.replace(/\.canvas$/i, "")}
          folders={exportFolders}
          folderId={exportInitialFolderId}
          initialScope={exportScopeIntent}
          selectedIds={exportSelectedIds}
          expectedMtimeMs={docInfo.mtimeMs}
          onBeforeExport={async () => {
            if (live && modeRef.current === "live") await saveNow();
          }}
          onRestored={async (res) => {
            if (!res || !res.canvasPath) return;
            try {
              await loadCanvas(res.canvasPath);
              if (typeof res.mtimeMs === "number" && Number.isFinite(res.mtimeMs)) {
                docRef.current = { ...docRef.current, mtimeMs: Number(res.mtimeMs) };
                setDocInfo(docRef.current);
              }
            } catch (err) {
              notify(`恢复已落盘，但重新载入失败：${err && err.message ? err.message : err}`);
            }
          }}
          onClose={() => setExportOpen(false)}
          onNotify={notify}
        />
      ) : null}

      <Dock
        tool={tool}
        onTool={setTool}
        penColor={penColor}
        onPenColor={(value) => setPenColor(normalizePenColor(value))}
        penSize={penSize}
        onPenSize={setPenSize}
        detectiveOpen={showDetective}
        onToggleDetective={() => setShowDetective((open) => !open)}
        onAskAi={() => openAskAi()}
      />

      <ContextCapsule
        selectedNodes={selectedCards}
        theme={theme}
        colorWheelOpen={colorWheelOpen}
        onOpenColor={() => {
          setCtxMenu(null);
          setColorWheelOpen(true);
        }}
        onCloseColor={() => {
          setColorWheelOpen(false);
          setFolderColorPreview(null);
        }}
        onPickColor={(hex) => commitFolderColor(selectedColorIds, hex)}
        onPreviewColor={(next) => handleFolderColorPreview(selectedColorIds, next)}
        onEject={(ids) => {
          const list = Array.isArray(ids) ? ids : [];
          for (const folderId of list) ejectAllFromStack(folderId);
        }}
        onMore={(nodeId) => {
          const node = nodesRef.current.find((item) => item.id === nodeId);
          if (!node) return;
          openNodeMenuAt(node, Math.max(12, Math.round(window.innerWidth / 2 - 96)), Math.max(12, Math.round(window.innerHeight - 360)));
        }}
        onMoreMulti={() => openMultiMenuAt(
          Math.max(12, Math.round(window.innerWidth / 2 - 96)),
          Math.max(12, Math.round(window.innerHeight - 300)),
        )}
        onStackSelected={(ids) => {
          const out = stackSelection(ids);
          if (out && out.ok) setExpandedStackId("");
        }}
      />

      <ShortcutHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
      />

      {askFor ? (
        <AskAiBar
          key={askFor.nodeId}
          nodeTitle={askFor.nodeTitle}
          busy={asking}
          onAsk={submitAskAi}
          onClose={() => setAskFor(null)}
        />
      ) : null}

      {showFiles ? (
        <FileMenu
          canvases={canvases}
          currentPath={docInfo.canvasPath}
          live={live}
          onCreate={createCanvas}
          onSwitch={loadCanvas}
          onExport={exportCanvas}
          onOpenExport={() => openExportPanel("canvas")}
          onOpenFolder={openFolder}
          onClose={() => setShowFiles(false)}
        />
      ) : null}

      {showDetective ? (
        <DetectivePop
          alerts={detective.alerts}
          questions={detective.questions}
          onFocus={focusNodes}
          onClose={() => setShowDetective(false)}
        />
      ) : null}

      {frontierCount > 3 && !spotlight ? (
        <div className="frontier-hint" role="status">
          当前待拍板 {frontierCount} 张，先收掉不走的岔路
        </div>
      ) : null}

      {spotlight ? (
        <div className="spotlight-bar" role="status">
          <span className="spotlight-text">
            聚光模式：只保留问题卡（problem）与 {spotlight.steps} 步上游链路 · Esc 或点空白退出
          </span>
          <span className="spotlight-acts">
            <button type="button" className="text-btn" onClick={sendSpotlightContext}>带入 AI 上下文</button>
            <button type="button" className="text-btn primary" onClick={askSpotlightAi}>直接问 AI</button>
            <button type="button" className="text-btn" onClick={() => setSpotlightId("")}>退出</button>
          </span>
        </div>
      ) : null}

      {/* T16：多选不再另起顶部批量条，动作全部收进底部 ContextCapsule + 它的「更多」菜单。 */}

      {ctxMenu ? (
        <div
          className="panel ctx-menu"
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 230), top: Math.min(ctxMenu.y, Math.max(12, window.innerHeight - 460)) }}
          onClick={(event) => event.stopPropagation()}
          role="menu"
        >
          {ctxMenu.mode === "multi" ? (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { setCtxMenu(null); alignSelected("left"); }}
              >
                左对齐
                <small>按最左那张的 x 对齐，跳过锁卡</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { setCtxMenu(null); alignSelected("top"); }}
              >
                顶对齐
                <small>按最上面那张的 y 对齐，跳过锁卡</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { setCtxMenu(null); deleteNodes(selectedCards.map((node) => node.id)); }}
              >
                批量删卡
                <small>锁卡跳过，跳过几张会当面说清</small>
              </button>
            </>
          ) : null}

          {ctxMenu.mode === "card" && ctxMenu.kind === "stack" ? (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; openColorWheelForFolder(id); }}
              >
                调色
                <small>18 色低饱和 Flexoki 预设：悬停色点磁吸，单击落色；按住拖出原子球，松手在色点上落色 · 恢复预设一步可撤销</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); expandStack(id); }}
              >
                打开文件夹
                <small>进入内部吸附画布：查看成员、拖排与读全文</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); beginRenameStack(id); }}
              >
                重命名
                <small>就地改名：回车或失焦确认，Esc 还原旧名，空名回退「新建文件夹」</small>
              </button>
              <div className="ctx-icon-block" role="group" aria-label="文件夹图标">
                <span className="ctx-icon-title">文件夹图标</span>
                <div className="ctx-icon-row">
                  {FOLDER_ICONS.map((icon) => {
                    const activeIcon = (ctxMenu.folderIcon || "folder") === icon.id;
                    return (
                      <button
                        key={icon.id}
                        type="button"
                        className="ctx-icon-btn"
                        data-on={activeIcon ? "true" : "false"}
                        aria-label={`文件夹图标：${icon.label}`}
                        aria-pressed={activeIcon}
                        disabled={ctxMenu.locked}
                        title={`${icon.label}${ctxMenu.locked ? "（已锁定，先解锁）" : ""}`}
                        onClick={() => {
                          const id = ctxMenu.nodeId;
                          const nextIcon = activeIcon ? "" : (icon.id === "folder" ? "" : icon.id);
                          setCtxMenu(null);
                          setFolderIcon(id, nextIcon);
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          {icon.paths.map((d, index) => <path key={index} d={d} />)}
                        </svg>
                      </button>
                    );
                  })}
                </div>
              </div>
              {ctxMenu.canUnpackGroup ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); unpackFolderToGroup(id); }}
                >
                  还原为原分组
                  <small>分组与文件夹双向可逆：原分组框 id、标题、坐标、尺寸与成员原坐标全部回来</small>
                </button>
              ) : null}
              <button
                type="button"
                className="ctx-item"
                disabled={ctxMenu.locked}
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); ejectAllFromStack(id); }}
              >
                Eject All（全部弹出回原位）
                <small>成员回到各自 originPos（误差 ≤ 1px），文件夹留作空夹 · 一步可撤销</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                disabled={ctxMenu.locked}
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); clearFolder(id); }}
              >
                清空文件夹
                <small>只移除成员归属，成员回画布；文件夹本体保留、计数归 0 · 一步可撤销</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); toggleLock(id); }}
              >
                {ctxMenu.locked ? "解锁" : "锁定"}
                <small>{ctxMenu.locked ? "解锁后 AI 才可以提案改它" : "锁定后 AI 物理改不了这张卡"}</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); toggleMuted(id); }}
              >
                {ctxMenu.muted ? "取消降权" : "非焦点降权"}
                <small>静息半透明退到背景，悬停或选中回到满清晰；状态只存 .meta.json</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                disabled={ctxMenu.locked}
                title={ctxMenu.locked ? "已锁定，先解锁再删除" : undefined}
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); requestDeleteFolder(id); }}
              >
                删除文件夹…
                <small>需确认：仅移除文件夹本身，成员回画布；确认后可按 Ctrl/⌘+Z 一步撤销</small>
              </button>
            </>
          ) : null}

          {ctxMenu.mode === "card" && ctxMenu.kind !== "stack" ? (
            <>
              {ctxMenu.kind === "frame" ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); toggleGroupFold(id); }}
                >
                  {ctxMenu.folded ? "展开整组" : "折叠整组"}
                  <small>收成带计数的紧凑标题条；折叠前几何只存 .meta.json，展开原样恢复位置与尺寸</small>
                </button>
              ) : null}
              {ctxMenu.kind === "card" ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; openColorWheelForFolder(id); }}
                >
                  调色
                  <small>18 色低饱和 Flexoki 预设：与文件夹 / 多选 / 问题卡共用同一只底部色轮 · 恢复预设一步可撤销</small>
                </button>
              ) : null}
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); openAskAi(id); }}
              >
                问 AI 这张卡
                <small>只发 id、标题与你的问题，回答落成右侧草稿卡</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { startSpotlight(ctxMenu.nodeId); }}
              >
                只带上游问 AI（聚光）
                <small>问题卡与上游链路亮着，其余退暗</small>
              </button>
              {ctxMenu.frontier ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); decideFrontier(id); }}
                >
                  拍板这条
                  <small>拍板后加锁，前置已满足的下游自动升为待定</small>
                </button>
              ) : null}
              {ctxMenu.frontier ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); rejectBranch(id); }}
                >
                  否决这条
                  <small>先不按这条走：标为已否决，卡留在原处，id 一个不删</small>
                </button>
              ) : null}
              {ctxMenu.stale ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); confirmStale(id); }}
                >
                  确认上游
                  <small>上游这张卡改过：看一眼再确认，角标才会消</small>
                </button>
              ) : null}
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); toggleLock(id); }}
              >
                {ctxMenu.locked ? "解锁" : "锁定"}
                <small>{ctxMenu.locked ? "解锁后 AI 才可以提案改它" : "锁定后 AI 物理改不了这张卡"}</small>
              </button>
              {ctxMenu.kind !== "frame" ? (
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); toggleMuted(id); }}
                >
                  {ctxMenu.muted ? "取消降权" : "非焦点降权"}
                  <small>静息半透明退到背景，悬停或选中回到满清晰；状态只存 .meta.json</small>
                </button>
              ) : null}
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); openSheet(id); }}
              >
                展开纸面
                <small>右侧滑入读写栏读与改；Esc 或点合上，视野不动</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                disabled={ctxMenu.locked}
                title={ctxMenu.locked ? "已锁定，先解锁再删" : undefined}
                onClick={() => { const id = ctxMenu.nodeId; setCtxMenu(null); deleteNode(id); }}
              >
                删卡
                <small>{ctxMenu.locked ? "已锁定，先解锁再删" : "连带它身上的连线一起删掉"}</small>
              </button>
            </>
          ) : null}

          {ctxMenu.mode === "edge" ? (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.edgeId; setCtxMenu(null); beginEdgeLabelEdit(id); }}
              >
                改关系标签
                <small>就地开写，回车落定，Esc 放弃</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.edgeId; setCtxMenu(null); toggleEdgeRoute(id); }}
              >
                {ctxMenu.edgeRoute === "curve" ? "切回折线" : "切成弧线"}
                <small>走向写在 meta.edgesMeta 的 route 字段</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { const id = ctxMenu.edgeId; setCtxMenu(null); deleteEdge(id); }}
              >
                删连线
                <small>两端卡片一个字都不动</small>
              </button>
            </>
          ) : null}

          {ctxMenu.mode === "pane" ? (
            <>
              <button type="button" className="ctx-item" onClick={() => { addCard(ctxMenu.flow, "claim", { autoFocus: "title" }); setCtxMenu(null); }}>
                新建卡
                <small>原地出现并直接聚焦标题输入，视野不动</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => { addCard(ctxMenu.flow, "problem", { autoFocus: "title" }); setCtxMenu(null); }}
              >
                新建问题卡
                <small>画布起点：暖橙左边线 + 问题卡角标，受保护不可误进普通文件夹</small>
              </button>
              <button type="button" className="ctx-item" onClick={() => { addGroup(ctxMenu.flow); setCtxMenu(null); }}>
                新建分组
              </button>
              <button type="button" className="ctx-item" onClick={() => { const flow = ctxMenu.flow; setCtxMenu(null); addFolder(flow); }}>
                新建文件夹
                <small>空文件夹也能长期留着；建完直接写名字，Ctrl/⌘+D 同效</small>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  setBgPattern((current) => (current === "dots" ? "plain" : "dots"));
                  setCtxMenu(null);
                }}
              >
                切换底纹：{bgPattern === "dots" ? "纯暖纸" : "微点阵"}
                <small>当前是{bgPattern === "dots" ? "微点阵" : "纯暖纸"}，只换底，不动任何卡片</small>
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {confirmDeleteStack ? (
        <div className="confirm-scrim" role="presentation" onClick={cancelDeleteFolder}>
          <div
            className="confirm-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-delete-folder-title"
            aria-describedby="confirm-delete-folder-desc"
            onClick={(event) => event.stopPropagation()}
          >
            <h4 id="confirm-delete-folder-title" className="confirm-title">删除文件夹「{confirmDeleteStack.title}」？</h4>
            <p id="confirm-delete-folder-desc" className="confirm-desc">
              仅移除文件夹本身：{confirmDeleteStack.count ? `${confirmDeleteStack.count} 项成员会回到画布原位` : "空文件夹里没有成员"}，原文与连线一个字不动。确认后可点撤销或按 Ctrl/⌘+Z 整体还原。
            </p>
            <div className="confirm-acts">
              <button type="button" className="text-btn" autoFocus onClick={cancelDeleteFolder}>取消</button>
              <button type="button" className="text-btn danger" onClick={() => deleteFolderConfirmed()}>确认删除文件夹</button>
            </div>
          </div>
        </div>
      ) : null}

      <CloseoutModal
        open={showCloseout}
        defaultTitle={problemQuestion.startsWith("还没有问题卡") ? "" : problemQuestion}
        isRevision={Boolean(pairedCard && pairedCard.cardPath)}
        currentVersion={(pairedCard && pairedCard.version) || "v1.0"}
        versions={pairedCard && Array.isArray(pairedCard.versions) ? pairedCard.versions : []}
        onRollback={rollbackCloseout}
        onClose={() => setShowCloseout(false)}
        onSubmit={submitCloseout}
      />

      <div
        ref={ghostRef}
        className="ff-drag-ghost"
        data-visible={dragGhost && (dropStackId || dropInvalid) ? "true" : "false"}
        aria-hidden="true"
      >
        <span className="ff-drag-ghost-dot" aria-hidden="true" />
        <span className="ff-drag-ghost-label">{dragGhost ? dragGhost.label : ""}</span>
      </div>

      {inhaleGhost ? (
        <div
          key={inhaleGhost.seq}
          className="ff-inhale-ghost"
          data-folder={inhaleGhost.id}
          aria-hidden="true"
          style={{
            left: `${inhaleGhost.fromX}px`,
            top: `${inhaleGhost.fromY}px`,
            "--ff-inhale-dx": `${inhaleGhost.toX - inhaleGhost.fromX}px`,
            "--ff-inhale-dy": `${inhaleGhost.toY - inhaleGhost.fromY}px`,
          }}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setInhaleGhost(null);
          }}
        >
          {inhaleGhost.label}
        </div>
      ) : null}

      {saveState === "conflict" ? (
        <div className="conflict-bar" role="alertdialog" aria-label="冲突处理：保留磁盘新版 / 另存我的副本 / 取消">
          <span>{conflictPath ? conflictCopy.saved(conflictPath) : conflictCopy.lead}</span>
          <div className="conflict-actions">
            <button type="button" onClick={reloadLatest}>{conflictCopy.keepDisk}</button>
            <button type="button" onClick={saveConflictCopy} disabled={conflictBusy}>{conflictCopy.saveCopy}</button>
            <button type="button" onClick={cancelConflict} disabled={conflictBusy}>{conflictCopy.cancel}</button>
          </div>
        </div>
      ) : null}

      {saveState === "external" ? (
        <div
          className="conflict-bar external-sync-bar"
          role="alertdialog"
          aria-label="外部写入提醒：磁盘有新变化（外部写入）/ 同步磁盘新版 / 保留我的编辑（先不覆盖）"
        >
          <span>{externalCopy.lead}</span>
          <div className="conflict-actions">
            <button type="button" onClick={syncExternalLatest} disabled={externalBusy}>{externalCopy.syncDisk}</button>
            <button type="button" onClick={keepExternalMine} disabled={externalBusy}>{externalCopy.keepMine}</button>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div
          key={toastSeq}
          className="toast"
          data-leaving={toastLeaving ? "true" : "false"}
          onAnimationEnd={(event) => {
            // React 的 onAnimationEnd 即 animationend：入场结束保持，退场结束才卸载。
            if (event.target === event.currentTarget && toastLeaving) finishToast();
          }}
        >
          {toast}
        </div>
      ) : null}
    </CanvasCtx.Provider>
  );
}
