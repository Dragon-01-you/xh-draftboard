/**
 * SailingTocEngine — 零 React 依赖、零第三方依赖的「帆船滚动目录」引擎。
 *
 * 结构：左栏 Contents 目录固定不动，右栏正文独立滚动；
 * 虚线航线与 64×64 线描帆船用半隐式 Euler 弹簧跟随滚动进度，
 * 同一长章节内上下滚动时船头会随速度双向转向。
 *
 * 纯物理函数（clamp / springStep / scrollSpeedStep / attitudeStep / boatCenterY /
 * waterRipple / buildRoutePath / easeInOutCubic / jumpDuration）不碰任何 DOM，
 * Node 端可直接 import 本文件做单元测试。
 */

import { readTheme, subscribeTheme, toggleTheme } from "../theme.js";

/* ==========================================================================
   一、设计坐标与纯物理函数（Node 可直接导入）
   ========================================================================== */

export const DESIGN_WIDTH = 1200;
export const DESIGN_HEIGHT = 918;
export const ROUTE_LOCAL_X = 22;
export const ROUTE_TOP = 58;
export const ROUTE_BOTTOM = 813;
export const BOAT_MIN_Y = 112;
export const BOAT_MAX_Y = 759;
export const DEMO_INITIAL_INDEX = 3; // 第 4 节（从 0 起算的索引 3），初始标题落在 y=92
export const SECTION_ANCHOR_Y = 92;

/** 昼夜切换图标路径：与 ThemeGlyph.jsx 共用同一组线稿，主界面与导览一眼对得上。 */
const THEME_GLYPH_MOON = "M15.6 12.4A6.2 6.2 0 0 1 7.6 4.4a6.2 6.2 0 1 0 8 8Z";
const THEME_GLYPH_SUN = "M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M15.1 4.9l-1.4 1.4M6.3 13.7l-1.4 1.4";

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** 三次缓动：跳转目录时先慢、再快、再慢。 */
export function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** 目录跳转时长（秒）：距离越远略长，但始终夹在 0.65s–1.45s。 */
export function jumpDuration(dist) {
  const d = Math.abs(Number(dist) || 0);
  return clamp(0.65 + d / 4200, 0.65, 1.45);
}

/**
 * 半隐式 Euler 弹簧：a = 180 * (targetY - y) - 24 * v，dt 上限 0.032s。
 * 误差 < 0.1 且 |v| < 0.2 时精准吸附停稳。
 */
export function springStep(state, targetY, dt) {
  const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.032);
  let y = state && Number.isFinite(state.y) ? state.y : 0;
  let v = state && Number.isFinite(state.v) ? state.v : 0;
  const target = Number.isFinite(targetY) ? targetY : 0;
  if (step > 0) {
    const a = 180 * (target - y) - 24 * v;
    v += a * step;
    y += v * step;
  }
  if (Math.abs(target - y) < 0.1 && Math.abs(v) < 0.2) {
    return { y: target, v: 0, settled: true };
  }
  return { y, v, settled: false };
}

/**
 * 滚动速度：rawSpeed = clamp((scrollTop - prevScrollTop) / dt, -16000, 16000)，
 * 再用 1 - Math.exp(-dt * 10) 平滑到 scrollSpeed。
 */
export function scrollSpeedStep(prevScrollTop, scrollTop, dt, prevSpeed) {
  const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.032);
  const prev = Number.isFinite(prevScrollTop) ? prevScrollTop : 0;
  const cur = Number.isFinite(scrollTop) ? scrollTop : 0;
  const delta = cur - prev;
  const rawSpeed = step > 0 ? clamp(delta / step, -16000, 16000) : 0;
  const speed = Number.isFinite(prevSpeed) ? prevSpeed : 0;
  const alpha = 1 - Math.exp(-step * 10);
  const scrollSpeed = speed + (rawSpeed - speed) * alpha;
  return { rawSpeed, scrollSpeed };
}

/** 船体目标姿态：roll / yaw 都由弹簧速度 v 与滚动速度 scrollSpeed 叠加决定。 */
export function attitudeTargets(v, scrollSpeed, phase) {
  const vv = Number.isFinite(v) ? v : 0;
  const ss = Number.isFinite(scrollSpeed) ? scrollSpeed : 0;
  const ph = Number.isFinite(phase) ? phase : 0;
  return {
    roll: clamp(vv * 0.035 + ss * 0.012, -20, 20) + Math.sin(ph * 1.8) * 1.4,
    yaw: clamp(vv * 0.05 + ss * 0.06, -48, 48) + Math.sin(ph * 0.9) * 3,
  };
}

/**
 * 姿态平滑跟随：1 - Math.exp(-dt * 12)。
 * reducedMotion 为 true 时倾角恒为 0（零动画）。
 */
export function attitudeStep(current, v, scrollSpeed, phase, dt, reducedMotion = false) {
  const curRoll = current && Number.isFinite(current.roll) ? current.roll : 0;
  const curYaw = current && Number.isFinite(current.yaw) ? current.yaw : 0;
  if (reducedMotion) {
    return { roll: 0, yaw: 0, target: { roll: 0, yaw: 0 } };
  }
  const target = attitudeTargets(v, scrollSpeed, phase);
  const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.032);
  const alpha = 1 - Math.exp(-step * 12);
  return {
    roll: curRoll + (target.roll - curRoll) * alpha,
    yaw: curYaw + (target.yaw - curYaw) * alpha,
    target,
  };
}

/** 船心纵向锚定：c = clamp(y + sin(phase * 2.2) * 0.85, 112, 759)。 */
export function boatCenterY(y, phase) {
  const base = Number.isFinite(y) ? y : BOAT_MIN_Y;
  const ph = Number.isFinite(phase) ? phase : 0;
  return clamp(base + Math.sin(ph * 2.2) * 0.85, BOAT_MIN_Y, BOAT_MAX_Y);
}

/** 船底水波椭圆：p = (phase / 2.4 + i / 2) % 1，rx = 24 + 42p，ry = 6 + 13p。 */
export function waterRipple(phase, index) {
  const ph = Number.isFinite(phase) ? phase : 0;
  const i = Number.isFinite(index) ? index : 0;
  const p = (((ph / 2.4 + i / 2) % 1) + 1) % 1;
  const rx = 24 + 42 * p;
  const ry = 6 + 13 * p;
  const opacity = Math.pow(Math.sin(p * Math.PI), 2) * 0.24;
  return { p, rx, ry, opacity };
}

/**
 * 绕船弯曲的动态虚线航线：c 钳制在 112..759。
 * 公式：M22 58 L22 ${c - 54} C22 ${c - 30} 48 ${c - 30} 48 ${c} C48 ${c + 30} 22 ${c + 30} 22 ${c + 54} L22 813
 */
export function buildRoutePath(c) {
  const cc = clamp(Number.isFinite(c) ? c : BOAT_MIN_Y, BOAT_MIN_Y, BOAT_MAX_Y);
  const round = (n) => Number(n.toFixed(2));
  return `M22 58 L22 ${round(cc - 54)} C22 ${round(cc - 30)} 48 ${round(cc - 30)} 48 ${round(cc)} C48 ${round(cc + 30)} 22 ${round(cc + 30)} 22 ${round(cc + 54)} L22 813`;
}

/* —— 64×64 线描帆船：11 条路径逐字保留，2 / 3 / 11 仅描边，其余 8 条用纸色遮住虚线 —— */
export const SAILBOAT_VIEWBOX = "0 0 100 88";
export const SAILBOAT_SIZE = 64;
export const SAILBOAT_PATHS = Object.freeze([
  "M7 65C29 75 66 73 93 57L92 64C72 83 32 88 14 73Z",
  "M8 65C32 72 65 69 93 57M14 73C36 80 70 76 92 64",
  "M29 13V71M56 3V69M79 12V64",
  "M29 17C19 14 14 19 18 28L29 32Z",
  "M29 34C16 28 11 38 18 47L29 51Z",
  "M29 53C19 47 15 56 23 66L29 70Z",
  "M56 8C46 3 39 9 42 20L56 25Z",
  "M56 29C40 22 35 32 43 44L56 49Z",
  "M56 51C41 44 37 54 46 65L56 69Z",
  "M80 16Q92 30 95 48L80 56Z",
  "M1 61L29 48M8 65L29 58M29 69L56 38M56 68L79 42M29 13L34 12V16H29M56 3H62V7H56",
]);
export const SAILBOAT_STROKE_ONLY = Object.freeze([1, 2, 10]);

/* ==========================================================================
   二、内置两套内容：新手交互导览（guide）与 16 节航线演示（demo）
   ========================================================================== */

export const GUIDE_SECTIONS = Object.freeze([
  {
    id: "g01",
    title: "01 · 能干什么",
    heading: "把问题摊上桌，把想法收成一张卡",
    blocks: [
      { type: "p", text: "第一次打开可以先问：这张稿桌到底能帮我做什么？一句话，它把你在聊天框里想不清楚的事，摊到一张能画、能拖、能收的纸上。" },
      { type: "ul", items: [
        "拖素材：图片、短视频、PDF 文件和长文，拖上来就变成文件卡。",
        "圈重点：画笔、荧光笔和橡皮直接画，墨迹跟着卡片走。",
        "收与找：一组散卡收成文件夹，Ctrl+F 还能穿透搜到里面的成员。",
        "写与收：想清楚后写下「我的理解」，收成一张能回看的知识卡片。",
      ] },
    ],
  },
  {
    id: "g02",
    title: "02 · 真问题",
    heading: "聊天框里看完一大段，关掉窗口还是不会",
    blocks: [
      { type: "p", text: "我们不缺更快的答案，缺的是一个把问题留下来的地方：答案刷过去就忘，收藏夹越存越乱，下次遇到同一件事还得从头再问。" },
      { type: "p", text: "更麻烦的是，AI（人工智能）很勤快，却分不清哪句是你的判断、哪句是它顺手改的。日子一长，文档里哪些话真是自己想过的，你也认不出来。" },
    ],
  },
  {
    id: "g03",
    title: "03 · 怎么工作",
    heading: "判断权留给你，原稿留在本地",
    blocks: [
      { type: "ol", items: [
        "问题先摊平：问题卡是整张画布的锚点，素材、分支和连线都围着它长。",
        "AI 先提案：机器人改你的卡片前先出提案，你点同意才写入，不静默覆盖。",
        "原稿在本地：每张画布都是普通文件夹里的标准文件，拷走就能带走。",
      ] },
      { type: "p", text: "收口时只认一句话：写不出「我的理解」，就还不算懂。用你自己的话复述一遍，卡片才真正留下。" },
      { type: "p", text: "也先把不做什么说清：不做云端多人协作（要协作可以用 Miro 在线白板），不做代写作业机，也不把你锁进固定的教学模板。" },
    ],
  },
  {
    id: "g04",
    title: "04 · 动手试",
    heading: "四个小沙盒，亲手走一遍主路径",
    blocks: [
      { type: "p", text: "下面四张演示卡随便点、随便画，不会弄脏任何画布。按顺序试完，你就知道这张桌面怎么用了。" },
      { type: "demo", kind: "drop", title: "动手 1 · 拖素材", hint: "点一枚素材，或者真的把文件拖进纸面" },
      { type: "demo", kind: "pen", title: "动手 2 · 圈注", hint: "选一支笔在纸上按住拖动；橡皮点一下擦掉最后一笔" },
      { type: "demo", kind: "folder", title: "动手 3 · 分组", hint: "点一下按钮，看三张散卡收进同一只文件夹" },
      { type: "demo", kind: "card", title: "动手 4 · 收口", hint: "写下「我的理解」，点收口看知识卡片预览" },
    ],
  },
  {
    id: "g05",
    title: "05 · 下一步",
    heading: "带走三样东西，下一次从一张卡开始",
    blocks: [
      { type: "p", text: "走完这张导览，你会带走三样东西：一眼看得见的卡点位置、亲手验证过的真结论，以及拷走文件夹就能带走的知识卡片。" },
      { type: "p", text: "下一步不用做大计划：关掉导览，新开一张画布，把今天真正卡住你的那件事写成问题卡，先走一遍「拖素材 → 写一句我的理解 → 收口」。" },
      { type: "p", text: "真正的改变很小：把「问 AI 要答案」换成「先把问题摊平再动手」，每次只带走一句能复述、能检验的话。" },
    ],
  },
]);

export const DEMO_SECTIONS = Object.freeze([
  {
    id: "s01",
    title: "01 · 启航：先摆问题，再谈工具",
    heading: "01 · 启航：先摆问题，再谈工具",
    blocks: [
      { type: "p", text: "一张画布最怕一打开就忙着找功能。先写清是谁卡住、卡在什么现象、你希望事情变成什么样，后面的卡片与连线才有落点。" },
      { type: "p", text: "问题卡是整张画布的锚点，它不参与普通收叠，也不会被误删。每次抬头看见它，就知道自己为什么坐在这里。" },
    ],
  },
  {
    id: "s02",
    title: "02 · 一张卡只放一个念头",
    heading: "02 · 一张卡只放一个念头",
    blocks: [
      { type: "p", text: "卡片是思考的最小单位。一张卡塞进三个论点，拖动时你会舍不得拆，回看时也找不到重点。" },
      { type: "ol", items: ["标题写一个能独立成立的判断", "正文只留支撑这个判断的证据或动作", "想延伸的分支另起一张卡，再用连线接上"] },
    ],
  },
  {
    id: "s03",
    title: "03 · 拖进素材：纸面先接住",
    heading: "03 · 拖进素材：纸面先接住",
    blocks: [
      { type: "p", text: "截图、短视频、PDF、长文本都可以直接拖进画布。它们先成为文件卡，占据一个安静的位置，不急着被你消化。" },
      { type: "p", text: "素材落纸的那一刻，最重要的动作是给它一句摘要。摘要写下之后，文件卡才真正进入你的思考，而不只是躺在桌面上。" },
    ],
  },
  {
    id: "s04",
    title: "04 · 慢读一章：在同一节里来回看",
    heading: "04 · 慢读一章：在同一节里来回看",
    blocks: [
      { type: "p", text: "这一节故意写得很长。把右侧正文慢慢往下滚，帆船会顺着虚线往下走，船头朝向前进的方向。" },
      { type: "p", text: "现在往回滚一点。同一个章节没有切换，帆船的船头却会反向摆回来——因为它读的是滚动速度，而不是章节编号。" },
      { type: "p", text: "来回滚动几次，留意船尾的浪圈：每一圈都从船底向外扩散，扩散到边界就淡出，再从船底重新长出来。" },
      { type: "p", text: "这样做不是装饰。长文阅读时，人经常在同一段里反复确认，滚动速度的变化比页码更能说明你此刻是在往下推进，还是在回头核对。" },
      { type: "p", text: "把这段当作测试场：先慢慢往下读四段，再快速往上回看，最后停在任意一段。船身会有一点倾斜，但不会翻，也不会抢走文字的注意力。" },
      { type: "p", text: "如果你开启了减少动态效果，帆船会直接停在该在的位置，水波与倾角都归零；目录点击与键盘切换也会瞬时完成。" },
      { type: "ol", items: ["向下滚：船头朝下，身体略向前倾", "向上回滚：船头反向摆回，水波继续向前扩散", "停住不动：弹簧收拢，船身慢慢回正"] },
      { type: "p", text: "继续往下读，下一节会把注意力从滚动本身移开，回到纸面上的画笔与圈注。" },
      { type: "p", text: "读到这里，你已经给这一节留出了足够的长度：同一章节内向上、向下、再向上，帆船都应该跟随你的手势转向。" },
    ],
  },
  {
    id: "s05",
    title: "05 · 画笔与荧光：让手指先想",
    heading: "05 · 画笔与荧光：让手指先想",
    blocks: [
      { type: "p", text: "读到一段绕口的材料，先用笔圈出来。手比脑子快的时候，圈出的形状本身就在告诉你哪里不对劲。" },
      { type: "p", text: "荧光笔压低浓度，只提醒位置，不遮住原文；橡皮负责删掉手滑的那一笔。所有圈注都贴在卡片上，随卡片移动。" },
    ],
  },
  {
    id: "s06",
    title: "06 · 分组：把散念收进抽屉",
    heading: "06 · 分组：把散念收进抽屉",
    blocks: [
      { type: "p", text: "同一件事拆出来的几张卡，如果一直散在画布上，很快会占满视线。给它们套一个分组，标明这是一段尚未想完的讨论。" },
      { type: "p", text: "分组不改变卡片的性质，只是把边界画出来。边界清楚之后，你才有余地给别的问题留位置。" },
    ],
  },
  {
    id: "s07",
    title: "07 · 文件夹：一叠卡只占一格",
    heading: "07 · 文件夹：一叠卡只占一格",
    blocks: [
      { type: "p", text: "当一组卡已经想得差不多，可以把它们收成一只文件夹。桌面上只留下一格，打开后仍能看见每一张成员卡。" },
      { type: "p", text: "文件夹不是删除。成员的文字、连线和圈注原样保留，编号换成流水号，方便下一次开口就叫得出名字。" },
    ],
  },
  {
    id: "s08",
    title: "08 · 拖出：从抽屉回到桌面",
    heading: "08 · 拖出：从抽屉回到桌面",
    blocks: [
      { type: "p", text: "文件夹里的卡重新变得重要时，按住它拖回画布。落点跟着指针走，松手就停在你想摆的位置。" },
      { type: "p", text: "拖出之后文件夹自己会瘦一圈，不会留下重复的影子。需要收回去时，再按同样的规则收拢就行。" },
    ],
  },
  {
    id: "s09",
    title: "09 · 穿透搜索：Ctrl+F 翻柜子",
    heading: "09 · 穿透搜索：Ctrl+F 翻柜子",
    blocks: [
      { type: "p", text: "记得写过某句话，却想不起收在哪只文件夹？按下 Ctrl+F，输入词，搜索会穿透文件夹的边界把成员翻出来。" },
      { type: "p", text: "结果里会标清来源。点一下，对应的文件夹展开并高亮那张卡，省去逐只翻找的时间。" },
    ],
  },
  {
    id: "s10",
    title: "10 · 右侧读写栏：长文有地方展开",
    heading: "10 · 右侧读写栏：长文有地方展开",
    blocks: [
      { type: "p", text: "长文件不适合缩成卡面上的一条窄缝。双击文件卡，右侧滑入栏展开读写，原文分段出现，翻页与编辑都在里面完成。" },
      { type: "p", text: "滑入栏只占右半边，左半边画布仍然可动。合上之后，你写下的摘要留在卡面，长文回到文件卡里待命。" },
    ],
  },
  {
    id: "s11",
    title: "11 · 连线：把因果摆到明处",
    heading: "11 · 连线：把因果摆到明处",
    blocks: [
      { type: "p", text: "两张卡之间的关系，如果只在脑子里，很容易在第二天变形。拉一条线，把「因为」「所以」「反对」这些关系固定下来。" },
      { type: "ol", items: ["先写清两端的判断，再连线", "一条线只表达一种关系", "读不懂的线，往往说明某张卡还没想清楚"] },
    ],
  },
  {
    id: "s12",
    title: "12 · 收口：写不出理解就不算懂",
    heading: "12 · 收口：写不出理解就不算懂",
    blocks: [
      { type: "p", text: "画布写满了，不等于你想明白了。按「收口」时，别复制自己的原话，在「我的理解」里用一句更短的话重新说一遍。" },
      { type: "p", text: "如果这一句怎么都写不出来，通常不是表达能力的问题，而是画布里还有一个没被追问的空白。" },
    ],
  },
  {
    id: "s13",
    title: "13 · 知识卡片：封存与待破",
    heading: "13 · 知识卡片：封存与待破",
    blocks: [
      { type: "p", text: "收口后的知识卡片分两种状态：刚写下、还没经过现实检验的叫待破；已经用生活或项目验证过的叫封存。" },
      { type: "p", text: "状态不是奖章，而是提醒。待破的卡片要常拿出来对照，封存的卡片也可以被新的证据重新打开。" },
    ],
  },
  {
    id: "s14",
    title: "14 · 标本库：回头检验旧判断",
    heading: "14 · 标本库：回头检验旧判断",
    blocks: [
      { type: "p", text: "标本库把一只只问题文件夹并排摊开，像书架上的标本盒。你可以在里面翻到旧画布提炼出的知识卡片。" },
      { type: "p", text: "回看的意义在于对照：当时的理解今天还成立吗？哪一句已经过时？把新的判断写回去，标本就活了一次。" },
    ],
  },
  {
    id: "s15",
    title: "15 · 昼夜与留白：照顾长时间思考",
    heading: "15 · 昼夜与留白：照顾长时间思考",
    blocks: [
      { type: "p", text: "白天用暖纸，夜里用暖墨。两套配色都以低饱和的纸面为底，只留一处暖橙作为强调，不让界面的颜色盖过内容。" },
      { type: "p", text: "留白不是空。卡与卡之间留出距离，文字段落之间留出行高，眼睛才有地方停下来。" },
    ],
  },
  {
    id: "s16",
    title: "16 · 靠岸：下一次从哪张卡开始",
    heading: "16 · 靠岸：下一次从哪张卡开始",
    blocks: [
      { type: "p", text: "一次思考总要有靠岸的时候。合上画布之前，回头看一眼问题卡：它被回答了多少，哪一张新卡最值得下次先打开？" },
      { type: "p", text: "把下一站的入口写成一张卡，放在画布最显眼的位置。下次回来，你不需要重新热身，直接从那句话继续走。" },
    ],
  },
]);

/* ==========================================================================
   三、工具函数与内容归一化
   ========================================================================== */

function isElement(node) {
  return Boolean(node) && node.nodeType === 1 && typeof node.closest === "function";
}

function normalizeBlock(block) {
  if (typeof block === "string") return { type: "p", text: block };
  if (!block || typeof block !== "object") return null;
  const type = block.type === "ol" || block.type === "ul" || block.type === "demo" ? block.type : "p";
  if (type === "demo") return { type: "demo", kind: block.kind || block.demo || "drop", title: String(block.title || "交互演示"), hint: String(block.hint || "") };
  if (type === "ol" || type === "ul") {
    const items = Array.isArray(block.items) ? block.items.map((item) => String(item)) : [];
    return { type, items };
  }
  return { type: "p", text: String(block.text || "") };
}

function normalizeSection(section, index) {
  const raw = section && typeof section === "object" ? section : {};
  const id = typeof raw.id === "string" && raw.id ? raw.id : `section-${index + 1}`;
  const title = String(raw.title || raw.heading || `第 ${index + 1} 节`);
  const heading = String(raw.heading || raw.title || title);
  const blocks = [];
  if (typeof raw.body === "string") {
    for (const chunk of raw.body.split(/\n{2,}/)) {
      if (chunk.trim()) blocks.push({ type: "p", text: chunk.trim() });
    }
  }
  if (Array.isArray(raw.paragraphs)) for (const text of raw.paragraphs) blocks.push({ type: "p", text: String(text) });
  if (Array.isArray(raw.numbered)) blocks.push({ type: "ol", items: raw.numbered.map((item) => String(item)) });
  if (Array.isArray(raw.bullets)) blocks.push({ type: "ul", items: raw.bullets.map((item) => String(item)) });
  if (Array.isArray(raw.blocks)) {
    for (const block of raw.blocks) {
      const normalized = normalizeBlock(block);
      if (normalized) blocks.push(normalized);
    }
  }
  if (!blocks.length) blocks.push({ type: "p", text: "" });
  return { id, title, heading, blocks };
}

function normalizeOptions(options) {
  const raw = options && typeof options === "object" ? options : {};
  return {
    mode: raw.mode === "demo" ? "demo" : "guide",
    height: raw.height,
    reducedMotion: typeof raw.reducedMotion === "boolean" ? raw.reducedMotion : undefined,
    initialSection: raw.initialSection,
    sections: Array.isArray(raw.sections) ? raw.sections : null,
    onClose: typeof raw.onClose === "function" ? raw.onClose : null,
    onModeChange: typeof raw.onModeChange === "function" ? raw.onModeChange : null,
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  }
  return node;
}

const DROP_KIND_LABEL = { image: "图片", video: "短视频", pdf: "PDF", text: "长文本" };

function dropKindOfName(name) {
  const lower = String(name || "").toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|bmp|heic)$/.test(lower)) return "image";
  if (/\.(mp4|webm|mov|m4v|avi|mkv)$/.test(lower)) return "video";
  if (/\.pdf$/.test(lower)) return "pdf";
  return "text";
}

const SEARCH_MEMBERS = Object.freeze([
  { name: "复利曲线", folder: "读书匣" },
  { name: "配方笔记", folder: "读书匣" },
  { name: "睡眠账本", folder: "读书匣" },
  { name: "本周复盘", folder: null },
]);

/* ==========================================================================
   四、引擎本体
   ========================================================================== */

export class SailingTocEngine {
  constructor(container, options) {
    if (typeof document === "undefined") {
      throw new Error("SailingTocEngine 只能在浏览器环境挂载");
    }
    if (!isElement(container)) {
      throw new Error("SailingTocEngine 需要一个可挂载的 DOM 容器");
    }
    this.container = container;
    this.options = normalizeOptions(options);
    this.mode = this.options.mode;
    this.destroyed = false;
    this.visible = true;
    this.pageHidden = typeof document !== "undefined" && document.hidden === true;

    this._cleanups = [];
    this._frames = new Set();
    this._rafId = null;
    this._tickFrameId = null;
    this._suppressTimer = null;
    this._initToken = 0;
    this._mql = null;
    this._onMediaChange = null;
    this._unsubscribeTheme = null;
    this._resizeObserver = null;
    this._intersectionObserver = null;

    this.sections = [];
    this.sectionEls = [];
    this.sectionTops = [];
    this.activeIndex = -1;

    this.maxScroll = 0;
    this.trackTop = 0;
    this.vScale = 1;
    this.stageHeight = DESIGN_HEIGHT;

    this.springY = BOAT_MIN_Y;
    this.springV = 0;
    this.scrollSpeed = 0;
    this.prevScrollTop = 0;
    this.lastFrameTime = null;
    this.roll = 0;
    this.yaw = 0;
    this.phase = 0;
    this.c = BOAT_MIN_Y;
    this.jump = null;

    this._stroke = null;
    this._erasing = null;
    this._pull = null;
    this._ghost = null;
    this._suppressPullClick = null;
    this._lastEraseAt = 0;

    this.reducedMotion = this._detectReduced();

    this._tick = this._tick.bind(this);
    this._onScroll = this._onScroll.bind(this);
    this._onWheel = this._onWheel.bind(this);
    this._onTouch = this._onTouch.bind(this);
    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onClick = this._onClick.bind(this);
    this._onInput = this._onInput.bind(this);
    this._onDragOver = this._onDragOver.bind(this);
    this._onDragLeave = this._onDragLeave.bind(this);
    this._onDrop = this._onDrop.bind(this);
    this._onVisibility = this._onVisibility.bind(this);

    this._buildDom();
    // 导览内外的昼夜开关共用 theme.js 单一状态源：外部切换一次，这里的按钮与文案经订阅立即同步。
    this._unsubscribeTheme = subscribeTheme((next) => {
      if (this.destroyed) return;
      this._syncThemeLabel(next);
    });
    this._bindEvents();
    this._setupObservers();
    this._renderModeContent();
    this._measure();
    this._applyReducedMotionState();
    this._scheduleInitialPosition();
    this._syncLoop();
  }

  /* -------------------- 构建 DOM -------------------- */

  _buildDom() {
    const root = document.createElement("div");
    root.className = "sailing-toc";
    root.dataset.mode = this.mode;
    root.dataset.reducedMotion = this.reducedMotion ? "true" : "false";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "XH-思维稿桌 · 帆船滚动目录导览");
    const height = this.options.height;
    if (height !== undefined && height !== null && height !== "") {
      root.style.height = typeof height === "number" ? `${height}px` : String(height);
    }
    this.root = root;

    // 顶栏：角色切换胶囊 + 昼夜 + 关闭（不新增磨砂）
    const topbar = document.createElement("header");
    topbar.className = "stc-topbar";
    const brand = document.createElement("span");
    brand.className = "stc-brand";
    brand.textContent = "XH · 思维稿桌导览";
    const controls = document.createElement("div");
    controls.className = "stc-controls";
    const modeWrap = document.createElement("div");
    modeWrap.className = "stc-mode";
    modeWrap.setAttribute("role", "group");
    modeWrap.setAttribute("aria-label", "导览模式");
    this.modeButtons = {};
    for (const [value, label] of [["guide", "新手导览"], ["demo", "16 节航线"]]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stc-mode-btn";
      btn.dataset.modeSwitch = value;
      btn.textContent = label;
      btn.setAttribute("aria-pressed", value === this.mode ? "true" : "false");
      modeWrap.appendChild(btn);
      this.modeButtons[value] = btn;
    }
    controls.appendChild(modeWrap);
    const themeBtn = document.createElement("button");
    themeBtn.type = "button";
    themeBtn.className = "stc-icon-btn stc-theme-btn";
    themeBtn.dataset.action = "toggle-theme";
    themeBtn.setAttribute("aria-label", "切换夜间");
    themeBtn.title = "切换夜间";
    controls.appendChild(themeBtn);
    this.themeBtn = themeBtn;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "stc-icon-btn stc-close-btn";
    closeBtn.dataset.action = "close";
    closeBtn.setAttribute("aria-label", "关闭导览");
    closeBtn.title = "关闭导览（Esc）";
    closeBtn.textContent = "关闭";
    controls.appendChild(closeBtn);
    topbar.appendChild(brand);
    topbar.appendChild(controls);
    root.appendChild(topbar);

    const stage = document.createElement("div");
    stage.className = "stc-stage";
    this.stageEl = stage;

    // 独立滚动容器 + 居中 1200 设计框架
    const scrollEl = document.createElement("div");
    scrollEl.className = "stc-scroll";
    scrollEl.tabIndex = 0;
    scrollEl.setAttribute("role", "region");
    scrollEl.setAttribute("aria-label", "导览正文，可滚动");
    const frame = document.createElement("div");
    frame.className = "stc-frame";
    const contentEl = document.createElement("main");
    contentEl.className = "stc-content";
    this.contentEl = contentEl;
    frame.appendChild(contentEl);
    scrollEl.appendChild(frame);
    this.scrollEl = scrollEl;
    stage.appendChild(scrollEl);

    // 固定层：左栏、航线、帆船
    const layer = document.createElement("div");
    layer.className = "stc-layer";
    const layerFrame = document.createElement("div");
    layerFrame.className = "stc-frame-ov";

    const left = document.createElement("aside");
    left.className = "stc-left";
    const contents = document.createElement("h1");
    contents.className = "stc-contents";
    contents.textContent = "Contents";
    const toc = document.createElement("nav");
    toc.className = "stc-toc";
    toc.setAttribute("aria-label", "导览目录");
    left.appendChild(contents);
    left.appendChild(toc);
    this.tocEl = toc;
    layerFrame.appendChild(left);

    const routeSvg = svgEl("svg", {
      class: "stc-route",
      viewBox: "0 0 70 918",
      preserveAspectRatio: "none",
      "aria-hidden": "true",
      focusable: "false",
    });
    const routePath = svgEl("path", {
      class: "stc-route-line",
      d: buildRoutePath(BOAT_MIN_Y),
      fill: "none",
      stroke: "var(--ink-3)",
      "stroke-width": "1.1",
      "stroke-dasharray": "3 3",
      "stroke-linecap": "round",
      "vector-effect": "non-scaling-stroke",
    });
    routeSvg.appendChild(routePath);
    for (const cy of [ROUTE_TOP, ROUTE_BOTTOM]) {
      routeSvg.appendChild(svgEl("circle", {
        cx: String(ROUTE_LOCAL_X),
        cy: String(cy),
        r: "3.5",
        fill: "var(--paper)",
        stroke: "var(--ink-3)",
        "stroke-width": "1.1",
        "vector-effect": "non-scaling-stroke",
      }));
      routeSvg.appendChild(svgEl("circle", {
        cx: String(ROUTE_LOCAL_X),
        cy: String(cy),
        r: "1",
        fill: "var(--ink-3)",
      }));
    }
    this.routePathEl = routePath;
    this.routeSvg = routeSvg;
    layerFrame.appendChild(routeSvg);

    const boat = document.createElement("div");
    boat.className = "stc-boat";
    const tilt = document.createElement("div");
    tilt.className = "stc-boat-tilt";
    const boatSvg = svgEl("svg", {
      class: "stc-boat-svg",
      viewBox: SAILBOAT_VIEWBOX,
      width: String(SAILBOAT_SIZE),
      height: String(SAILBOAT_SIZE),
      "aria-hidden": "true",
      focusable: "false",
    });
    const hull = svgEl("g", { class: "stc-boat-hull" });
    SAILBOAT_PATHS.forEach((d, index) => {
      const strokeOnly = SAILBOAT_STROKE_ONLY.includes(index);
      hull.appendChild(svgEl("path", {
        d,
        fill: strokeOnly ? "none" : "var(--paper)",
        stroke: "var(--ink)",
        "stroke-width": "1.1",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }));
    });
    boatSvg.appendChild(hull);
    this.rippleEls = [];
    for (let i = 0; i < 2; i += 1) {
      const ellipse = svgEl("ellipse", {
        class: "stc-ripple",
        cx: "51",
        cy: "79",
        rx: "24",
        ry: "6",
        fill: "none",
        stroke: "var(--ink-3)",
        "stroke-width": "1",
        opacity: "0",
      });
      boatSvg.appendChild(ellipse);
      this.rippleEls.push(ellipse);
    }
    tilt.appendChild(boatSvg);
    boat.appendChild(tilt);
    this.boatEl = boat;
    this.tiltEl = tilt;
    layerFrame.appendChild(boat);

    layer.appendChild(layerFrame);
    stage.appendChild(layer);
    root.appendChild(stage);
    this.container.appendChild(root);
    this._syncThemeLabel();
    this._paint(BOAT_MIN_Y, 0, 0, 0, true);
  }

  /* -------------------- 事件与观察器 -------------------- */

  _on(target, type, handler, opts) {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, handler, opts);
    this._cleanups.push(() => {
      try {
        target.removeEventListener(type, handler, opts);
      } catch {
        /* 目标已卸载时忽略 */
      }
    });
  }

  _bindEvents() {
    const root = this.root;
    this._on(this.scrollEl, "scroll", this._onScroll, { passive: true });
    this._on(root, "wheel", this._onWheel, { passive: false });
    this._on(root, "touchstart", this._onTouch, { passive: true });
    this._on(root, "touchmove", this._onTouch, { passive: true });
    this._on(root, "pointerdown", this._onPointerDown);
    this._on(root, "pointermove", this._onPointerMove);
    this._on(root, "pointerup", this._onPointerUp);
    this._on(root, "pointercancel", this._onPointerUp);
    this._on(root, "keydown", this._onKeyDown);
    this._on(root, "click", this._onClick);
    this._on(root, "input", this._onInput);
    this._on(root, "dragover", this._onDragOver);
    this._on(root, "dragleave", this._onDragLeave);
    this._on(root, "drop", this._onDrop);
    this._on(document, "visibilitychange", this._onVisibility);

    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this._mql = window.matchMedia("(prefers-reduced-motion: reduce)");
      this._onMediaChange = () => {
        if (this.destroyed) return;
        if (typeof this.options.reducedMotion === "boolean") return;
        const next = this._mql && this._mql.matches === true;
        if (next !== this.reducedMotion) {
          this.reducedMotion = next;
          this.root.dataset.reducedMotion = next ? "true" : "false";
          this._applyReducedMotionState();
          this._syncLoop();
        }
      };
      if (typeof this._mql.addEventListener === "function") {
        this._mql.addEventListener("change", this._onMediaChange);
        this._cleanups.push(() => {
          try {
            this._mql.removeEventListener("change", this._onMediaChange);
          } catch {
            /* 忽略卸载竞态 */
          }
        });
      } else if (typeof this._mql.addListener === "function") {
        this._mql.addListener(this._onMediaChange);
        this._cleanups.push(() => {
          try {
            this._mql.removeListener(this._onMediaChange);
          } catch {
            /* 忽略卸载竞态 */
          }
        });
      }
    }
  }

  _setupObservers() {
    if (typeof ResizeObserver !== "undefined") {
      this._resizeObserver = new ResizeObserver(() => {
        if (this.destroyed) return;
        this._measure();
        if (this.reducedMotion) this._renderStatic();
      });
      this._resizeObserver.observe(this.root);
      this._resizeObserver.observe(this.stageEl);
      this._resizeObserver.observe(this.scrollEl);
      this._resizeObserver.observe(this.contentEl);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this._intersectionObserver = new IntersectionObserver((entries) => {
        if (this.destroyed) return;
        const entry = entries[entries.length - 1];
        this.visible = entry ? entry.isIntersecting || entry.intersectionRatio > 0 : true;
        this._syncLoop();
      }, { threshold: 0.01 });
      this._intersectionObserver.observe(this.root);
    }
  }

  _detectReduced() {
    if (typeof this.options.reducedMotion === "boolean") return this.options.reducedMotion;
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    }
    return false;
  }

  /* -------------------- 内容渲染 -------------------- */

  _renderModeContent() {
    const custom = this.options.sections && this.options.sections.length
      ? this.options.sections.map((section, index) => normalizeSection(section, index))
      : null;
    const sections = custom || (this.mode === "demo" ? DEMO_SECTIONS : GUIDE_SECTIONS);
    this.sections = sections;
    this.contentEl.textContent = "";
    this.tocEl.textContent = "";
    this.sectionEls = [];
    this.sectionTops = [];
    this.activeIndex = -1;

    sections.forEach((section, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stc-toc-item";
      btn.dataset.sectionIndex = String(index);
      btn.dataset.active = "false";
      btn.textContent = section.title;
      this.tocEl.appendChild(btn);

      const sec = document.createElement("section");
      sec.className = "stc-section";
      sec.dataset.sectionId = section.id;
      const heading = document.createElement("h2");
      heading.className = "stc-h2";
      heading.dataset.sectionHeading = "true";
      heading.textContent = section.heading;
      sec.appendChild(heading);
      for (const block of section.blocks) this._appendBlock(sec, block);
      this.contentEl.appendChild(sec);
      this.sectionEls.push(sec);
    });

    for (const [value, btn] of Object.entries(this.modeButtons || {})) {
      btn.setAttribute("aria-pressed", value === this.mode ? "true" : "false");
    }
    this.root.dataset.mode = this.mode;
    this._hydrateDemos();
  }

  _appendBlock(parent, block) {
    if (block.type === "demo") {
      parent.appendChild(this._renderDemo(block.kind, block));
      return;
    }
    if (block.type === "ol" || block.type === "ul") {
      const list = document.createElement(block.type);
      list.className = block.type === "ol" ? "stc-ol" : "stc-ul";
      for (const item of block.items || []) {
        const li = document.createElement("li");
        li.textContent = item;
        list.appendChild(li);
      }
      parent.appendChild(list);
      return;
    }
    const p = document.createElement("p");
    p.className = "stc-p";
    p.textContent = block.text || "";
    parent.appendChild(p);
  }

  _renderDemo(kind, block) {
    const wrap = document.createElement("div");
    wrap.className = "stc-demo";
    wrap.dataset.demo = kind;
    const templates = {
      drop: `
        <div class="stc-dropzone" data-dropzone="true">
          <div class="stc-dropzone-label">拖到这里 · 图片 / 短视频 / PDF / 长文本</div>
          <div class="stc-chips">
            <button type="button" class="stc-chip" data-action="drop-sample" data-kind="image">图片</button>
            <button type="button" class="stc-chip" data-action="drop-sample" data-kind="video">短视频</button>
            <button type="button" class="stc-chip" data-action="drop-sample" data-kind="pdf">PDF</button>
            <button type="button" class="stc-chip" data-action="drop-sample" data-kind="text">长文本</button>
          </div>
        </div>
        <div class="stc-tray" data-tray="true">
          <span class="stc-tray-empty" data-tray-empty="true">画布还空着，点一枚素材试试</span>
        </div>`,
      pen: `
        <div class="stc-pen-bar">
          <button type="button" class="stc-chip" data-action="pen-tool" data-pen-tool="pen" data-active="true">画笔</button>
          <button type="button" class="stc-chip" data-action="pen-tool" data-pen-tool="highlighter" data-active="false">荧光笔</button>
          <button type="button" class="stc-chip" data-action="pen-tool" data-pen-tool="eraser" data-active="false">橡皮</button>
          <button type="button" class="stc-chip" data-action="pen-clear">清空</button>
        </div>
        <svg class="stc-pad" data-pad="true" viewBox="0 0 320 120" preserveAspectRatio="none" role="img" aria-label="画笔练习纸">
          <rect x="0" y="0" width="320" height="120" rx="10" class="stc-pad-bg"></rect>
          <line x1="28" y1="86" x2="292" y2="86" class="stc-pad-rule"></line>
          <g data-pad-strokes="true"></g>
        </svg>`,
      folder: `
        <div class="stc-folder-demo" data-packed="false">
          <div class="stc-group-label" data-group-label="true">本周复盘 · 3 张散卡摊在桌面</div>
          <div class="stc-mini-cards">
            <div class="stc-mini-card"><b>周一</b><span>先摆问题，再找工具</span></div>
            <div class="stc-mini-card"><b>周三</b><span>把重复的动作画成线</span></div>
            <div class="stc-mini-card"><b>周五</b><span>收口时写一句自己的话</span></div>
          </div>
          <div class="stc-folder-result" data-folder-result="true">
            <svg viewBox="0 0 24 20" width="28" height="24" aria-hidden="true"><path d="M2 5.5h7l1.6 2.2H22v10.1H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2 5.5V4h6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
            <div><b>已收成文件夹 · 本周复盘</b><span>3 张卡收进一格，画布立刻腾出位置</span></div>
          </div>
          <button type="button" class="stc-demo-btn" data-action="pack-toggle">一键收成文件夹</button>
        </div>`,
      pull: `
        <div class="stc-pull-grid">
          <div class="stc-pull-folder">
            <div class="stc-pull-folder-head">文件夹 · 读书匣</div>
            <button type="button" class="stc-pull-member" data-pull-member="true" data-name="复利曲线"><span>01 复利曲线</span><em>拖出</em></button>
            <button type="button" class="stc-pull-member" data-pull-member="true" data-name="配方笔记"><span>02 配方笔记</span><em>拖出</em></button>
            <button type="button" class="stc-pull-member" data-pull-member="true" data-name="睡眠账本"><span>03 睡眠账本</span><em>拖出</em></button>
          </div>
          <div class="stc-pull-canvas" data-pull-zone="true">
            <span class="stc-pull-empty" data-pull-empty="true">画布落点</span>
            <div class="stc-pull-landed" data-pull-landed="true"></div>
          </div>
        </div>`,
      search: `
        <div class="stc-search-row">
          <span class="stc-kbd">Ctrl</span><span class="stc-plus">+</span><span class="stc-kbd">F</span>
          <input type="search" class="stc-search-input" data-search-input="true" placeholder="搜成员，比如：配方" aria-label="穿透搜索演示" />
          <button type="button" class="stc-chip" data-action="search-preset" data-query="配方">试搜「配方」</button>
        </div>
        <div class="stc-search-folder" data-search-folder="true" data-open="false">
          <div class="stc-search-folder-head"><span>读书匣 · 3 张</span><span data-search-folder-note="true">已收起</span></div>
          <div class="stc-search-folder-members">
            <span data-member-name="复利曲线">复利曲线</span>
            <span data-member-name="配方笔记">配方笔记</span>
            <span data-member-name="睡眠账本">睡眠账本</span>
          </div>
        </div>
        <div class="stc-search-result" data-search-result="true">输入关键词，看看藏在文件夹里的成员怎么被找到。</div>`,
      sheet: `
        <div class="stc-sheet-demo" data-open="false">
          <div class="stc-sheet-canvas">
            <span class="stc-sheet-canvas-label">画布</span>
            <div class="stc-mini-file"><b>长文件卡</b><span>双击打开右侧栏</span></div>
          </div>
          <div class="stc-sheet-panel">
            <div class="stc-sheet-panel-head">右侧读写栏 · 分段读写</div>
            <textarea class="stc-sheet-text" data-sheet-text="true" rows="4" aria-label="长文件读写演示">第一段：把原文滑进右侧栏，卡面只留一句摘要。
第二段：读到哪、写到哪，合上就停，不打断画布。
第三段：需要改哪句，直接在这里改，保存后回到卡片。</textarea>
            <div class="stc-sheet-meta"><span data-sheet-count="true"></span><span>合上即停 · 不撑高卡面</span></div>
          </div>
        </div>
        <div class="stc-pen-bar">
          <button type="button" class="stc-demo-btn" data-action="sheet-toggle">滑入右侧栏</button>
        </div>`,
      card: `
        <div class="stc-card-form">
          <label class="stc-field"><span>解决什么</span><input type="text" data-card-field="solved" value="一句话说清这张卡解决什么" /></label>
          <label class="stc-field"><span>怎么做</span><input type="text" data-card-field="how" value="把下一步写成能照着做的动作" /></label>
          <label class="stc-field"><span>适用边界</span><input type="text" data-card-field="bound" value="什么时候不适用" /></label>
          <label class="stc-field"><span>我的理解</span><textarea data-card-field="understanding" rows="2" placeholder="用你自己的话写一句，再封存"></textarea></label>
          <button type="button" class="stc-demo-btn" data-action="seal-card">收口成知识卡片</button>
        </div>
        <div class="stc-card-preview" data-card-preview="true" data-ready="false">
          <span class="stc-card-preview-note" data-card-preview-note="true">写完「我的理解」再点收口，这里会生成知识卡片预览。</span>
        </div>`,
    };
    const head = document.createElement("div");
    head.className = "stc-demo-head";
    const title = document.createElement("span");
    title.className = "stc-demo-title";
    title.textContent = block.title || "交互演示";
    const hint = document.createElement("span");
    hint.className = "stc-demo-hint";
    hint.textContent = block.hint || "";
    head.appendChild(title);
    head.appendChild(hint);
    wrap.appendChild(head);
    const body = document.createElement("div");
    body.className = "stc-demo-body";
    body.innerHTML = templates[kind] || templates.drop;
    wrap.appendChild(body);
    return wrap;
  }

  _hydrateDemos() {
    const sheets = this.contentEl.querySelectorAll('[data-demo="sheet"]');
    sheets.forEach((demo) => this._syncSheetCount(demo));
  }

  /* -------------------- 测量与循环 -------------------- */

  _measure() {
    if (!this.scrollEl || !this.contentEl || !this.root) return;
    const scrollRect = this.scrollEl.getBoundingClientRect();
    this.sectionTops = this.sectionEls.map((sectionEl) => {
      const heading = sectionEl.querySelector("[data-section-heading]") || sectionEl;
      const rect = heading.getBoundingClientRect();
      return rect.top - scrollRect.top + this.scrollEl.scrollTop;
    });
    this.maxScroll = Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
    const stageRect = this.stageEl.getBoundingClientRect();
    const stageHeight = stageRect.height || this.scrollEl.clientHeight || DESIGN_HEIGHT;
    const width = this.root.clientWidth || stageRect.width || DESIGN_WIDTH;
    const trackTop = width <= 560 ? 112 : 0;
    const vScale = clamp((stageHeight - trackTop) / DESIGN_HEIGHT, 0.42, 1);
    this.stageHeight = stageHeight;
    this.trackTop = trackTop;
    this.vScale = vScale;
    this.root.style.setProperty("--stc-vscale", String(Number(vScale.toFixed(4))));
    this.root.style.setProperty("--stc-track-top", `${trackTop}px`);
  }

  _progressTarget(scrollTop) {
    if (!this.scrollEl) return BOAT_MIN_Y;
    const max = Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
    if (max <= 0) return BOAT_MIN_Y;
    const progress = clamp(scrollTop / max, 0, 1);
    return BOAT_MIN_Y + progress * (BOAT_MAX_Y - BOAT_MIN_Y);
  }

  _maxScrollNow() {
    if (!this.scrollEl) return 0;
    return Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
  }

  _paint(c, roll, yaw, phase, reduced = false) {
    this.c = c;
    if (this.routePathEl) this.routePathEl.setAttribute("d", buildRoutePath(c));
    if (this.boatEl) {
      const y = this.trackTop + c * this.vScale;
      this.boatEl.style.transform = `translate(-50%, -50%) translateY(${y.toFixed(2)}px)`;
    }
    if (this.tiltEl) {
      this.tiltEl.style.transform = reduced ? "none" : `perspective(320px) rotateZ(${roll.toFixed(2)}deg) rotateY(${yaw.toFixed(2)}deg)`;
    }
    if (this.rippleEls) {
      for (let i = 0; i < this.rippleEls.length; i += 1) {
        const ripple = waterRipple(phase, i);
        const el = this.rippleEls[i];
        el.setAttribute("rx", ripple.rx.toFixed(2));
        el.setAttribute("ry", ripple.ry.toFixed(2));
        el.setAttribute("opacity", reduced ? "0" : ripple.opacity.toFixed(3));
      }
    }
  }

  _updateActiveFromScroll(scrollTop) {
    if (!this.sectionTops.length) return;
    let active = 0;
    for (let i = 0; i < this.sectionTops.length; i += 1) {
      if (this.sectionTops[i] - scrollTop <= 130) active = i;
      else break;
    }
    this._setActive(active);
  }

  _setActive(index) {
    if (index === this.activeIndex) return;
    this.activeIndex = index;
    if (!this.tocEl) return;
    const buttons = this.tocEl.querySelectorAll(".stc-toc-item");
    buttons.forEach((btn, i) => {
      btn.setAttribute("data-active", i === index ? "true" : "false");
    });
  }

  _renderStatic() {
    if (this.destroyed || !this.scrollEl) return;
    const cur = this.scrollEl.scrollTop;
    this.prevScrollTop = cur;
    this.scrollSpeed = 0;
    const targetY = this._progressTarget(cur);
    this.springY = targetY;
    this.springV = 0;
    this.roll = 0;
    this.yaw = 0;
    this.phase = 0;
    const c = boatCenterY(targetY, 0);
    this._paint(c, 0, 0, 0, true);
    this._updateActiveFromScroll(cur);
  }

  _applyReducedMotionState() {
    if (this.destroyed) return;
    if (this.reducedMotion) {
      this.jump = null;
      this._renderStatic();
    } else if (this.scrollEl) {
      this.prevScrollTop = this.scrollEl.scrollTop;
      this.lastFrameTime = null;
    }
  }

  _tick(now) {
    if (this._tickFrameId !== null) {
      this._frames.delete(this._tickFrameId);
      this._tickFrameId = null;
    }
    this._rafId = null;
    if (this.destroyed) return;
    if (!this.visible || this.pageHidden || this.reducedMotion) {
      this._syncLoop();
      return;
    }
    if (this.lastFrameTime === null) this.lastFrameTime = now;
    const dt = clamp((now - this.lastFrameTime) / 1000, 0, 0.032);
    this.lastFrameTime = now;

    if (this.jump) {
      const elapsed = now - this.jump.start;
      const t = clamp(elapsed / this.jump.durationMs, 0, 1);
      const eased = easeInOutCubic(t);
      const nextTop = this.jump.from + (this.jump.to - this.jump.from) * eased;
      this.scrollEl.scrollTop = nextTop;
      if (t >= 1) {
        this.scrollEl.scrollTop = this.jump.to;
        this.jump = null;
      }
    }

    const curScroll = this.scrollEl.scrollTop;
    const speed = scrollSpeedStep(this.prevScrollTop, curScroll, dt, this.scrollSpeed);
    this.scrollSpeed = speed.scrollSpeed;
    this.prevScrollTop = curScroll;

    const targetY = this._progressTarget(curScroll);
    const spring = springStep({ y: this.springY, v: this.springV }, targetY, dt);
    this.springY = spring.y;
    this.springV = spring.v;
    this.phase += dt;

    const attitude = attitudeStep({ roll: this.roll, yaw: this.yaw }, this.springV, this.scrollSpeed, this.phase, dt, false);
    this.roll = attitude.roll;
    this.yaw = attitude.yaw;

    const c = boatCenterY(this.springY, this.phase);
    this._paint(c, this.roll, this.yaw, this.phase, false);
    this._updateActiveFromScroll(curScroll);

    this._rafId = requestAnimationFrame(this._tick);
    this._tickFrameId = this._rafId;
    this._frames.add(this._rafId);
  }

  _syncLoop() {
    if (this.destroyed) return;
    const shouldRun = this.visible && !this.pageHidden && !this.reducedMotion;
    if (shouldRun) {
      if (this._rafId === null && typeof requestAnimationFrame === "function") {
        if (this.scrollEl) this.prevScrollTop = this.scrollEl.scrollTop;
        this.lastFrameTime = null;
        const id = requestAnimationFrame(this._tick);
        this._rafId = id;
        this._tickFrameId = id;
        this._frames.add(id);
      }
    } else {
      this._cancelLoopFrame();
      if (this.reducedMotion) this._renderStatic();
    }
  }

  _cancelLoopFrame() {
    if (this._rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._rafId);
    }
    this._rafId = null;
    this._tickFrameId = null;
    this._frames.clear();
  }

  _scheduleFrame(callback) {
    if (this.destroyed || typeof requestAnimationFrame !== "function") return;
    const id = requestAnimationFrame((now) => {
      this._frames.delete(id);
      if (!this.destroyed) callback(now);
    });
    this._frames.add(id);
  }

  /* -------------------- 初始化定位与跳转 -------------------- */

  _resolveInitialIndex() {
    const count = this.sections.length;
    if (!count) return 0;
    const init = this.options.initialSection;
    if (typeof init === "string") {
      const byId = this.sections.findIndex((section) => section.id === init);
      if (byId >= 0) return byId;
    }
    if (typeof init === "number" && Number.isFinite(init)) {
      return clamp(Math.floor(init), 0, count - 1);
    }
    if (this.mode === "demo" && !(this.options.sections && this.options.sections.length)) {
      return clamp(DEMO_INITIAL_INDEX, 0, count - 1);
    }
    return 0;
  }

  _scheduleInitialPosition() {
    const token = ++this._initToken;
    const fontsReady = typeof document !== "undefined" && document.fonts && document.fonts.ready
      ? document.fonts.ready.catch(() => undefined)
      : Promise.resolve();
    fontsReady.then(() => {
      if (this.destroyed || token !== this._initToken) return;
      this._scheduleFrame(() => {
        if (this.destroyed || token !== this._initToken) return;
        this._scheduleFrame(() => {
          if (this.destroyed || token !== this._initToken) return;
          this._measure();
          const index = this._resolveInitialIndex();
          const target = clamp((this.sectionTops[index] || 0) - SECTION_ANCHOR_Y, 0, this._maxScrollNow());
          this.scrollEl.scrollTop = target;
          this._setActive(index);
          if (this.reducedMotion) {
            this._renderStatic();
          } else {
            this.springY = this._progressTarget(target);
            this.springV = 0;
            this.prevScrollTop = target;
            this.scrollSpeed = 0;
            this.roll = 0;
            this.yaw = 0;
          }
          try {
            this.scrollEl.focus({ preventScroll: true });
          } catch {
            /* 某些宿主不支持 preventScroll，忽略即可 */
          }
        });
      });
    });
  }

  abortJump() {
    if (this.jump) this.jump = null;
  }

  _scrollBy(delta) {
    if (!this.scrollEl) return;
    const max = this._maxScrollNow();
    this.scrollEl.scrollTop = clamp(this.scrollEl.scrollTop + delta, 0, max);
  }

  _scrollTo(top) {
    if (!this.scrollEl) return;
    this.scrollEl.scrollTop = clamp(top, 0, this._maxScrollNow());
  }

  jumpToSection(index) {
    if (this.destroyed || !this.scrollEl) return;
    if (!this.sections.length) return;
    const i = clamp(Math.floor(Number(index) || 0), 0, this.sections.length - 1);
    this._measure();
    const target = clamp((this.sectionTops[i] || 0) - SECTION_ANCHOR_Y, 0, this._maxScrollNow());
    this._setActive(i);
    this.abortJump();
    if (this.reducedMotion) {
      this.scrollEl.scrollTop = target;
      this._renderStatic();
      return;
    }
    const from = this.scrollEl.scrollTop;
    const dist = Math.abs(target - from);
    if (dist < 1) return;
    const nowMs = typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
    this.jump = {
      from,
      to: target,
      start: nowMs,
      durationMs: jumpDuration(dist) * 1000,
      index: i,
    };
    this._syncLoop();
  }

  setMode(mode) {
    const next = mode === "demo" ? "demo" : "guide";
    if (this.destroyed || next === this.mode) return;
    this.mode = next;
    this.abortJump();
    this._renderModeContent();
    if (this.scrollEl) this.scrollEl.scrollTop = 0;
    this.springY = BOAT_MIN_Y;
    this.springV = 0;
    this.scrollSpeed = 0;
    this.prevScrollTop = 0;
    this.roll = 0;
    this.yaw = 0;
    this.phase = 0;
    this._measure();
    if (this.reducedMotion) this._renderStatic();
    this._scheduleInitialPosition();
    this._syncLoop();
    if (typeof this.options.onModeChange === "function") this.options.onModeChange(next);
  }

  /* -------------------- 用户事件 -------------------- */

  _onScroll() {
    if (this.destroyed) return;
    if (this.reducedMotion) this._renderStatic();
  }

  _onVisibility() {
    if (this.destroyed) return;
    this.pageHidden = typeof document !== "undefined" && document.hidden === true;
    this._syncLoop();
  }

  _onWheel(event) {
    if (this.destroyed) return;
    this.abortJump();
    const inside = this.scrollEl && isElement(event.target) && this.scrollEl.contains(event.target);
    if (!inside && event.deltaY) {
      event.preventDefault();
      this._scrollBy(event.deltaY);
    }
  }

  _onTouch() {
    if (this.destroyed) return;
    this.abortJump();
  }

  _onKeyDown(event) {
    if (this.destroyed) return;
    const key = event.key;
    if (key === "Escape") {
      event.preventDefault();
      this._emitClose();
      return;
    }
    const target = event.target;
    const tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || (target && target.isContentEditable)) return;
    if (key === "ArrowDown") {
      event.preventDefault();
      this.abortJump();
      this._scrollBy(96);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      this.abortJump();
      this._scrollBy(-96);
    } else if (key === "Home") {
      event.preventDefault();
      this.abortJump();
      this._scrollTo(0);
    } else if (key === "End") {
      event.preventDefault();
      this.abortJump();
      this._scrollTo(this._maxScrollNow());
    } else if (key === "Enter" || key === " " || key === "Spacebar") {
      if (isElement(target) && target.closest("button, a, input, textarea, select")) return;
      event.preventDefault();
      if (!this.sections.length) return;
      const next = (Math.max(0, this.activeIndex) + 1) % this.sections.length;
      this.jumpToSection(next);
    }
  }

  _onClick(event) {
    if (this.destroyed) return;
    const target = isElement(event.target) ? event.target : null;
    if (!target) return;
    const modeBtn = target.closest("[data-mode-switch]");
    if (modeBtn && this.root.contains(modeBtn)) {
      this.setMode(modeBtn.dataset.modeSwitch);
      return;
    }
    const tocBtn = target.closest("[data-section-index]");
    if (tocBtn && this.root.contains(tocBtn)) {
      this.jumpToSection(Number(tocBtn.dataset.sectionIndex));
      return;
    }
    const pullMember = target.closest("[data-pull-member]");
    if (pullMember && this.root.contains(pullMember)) {
      if (this._suppressPullClick === pullMember) {
        this._suppressPullClick = null;
      } else if (!pullMember.disabled) {
        this._landPullMember(pullMember);
      }
      return;
    }
    const actionEl = target.closest("[data-action]");
    if (!actionEl || !this.root.contains(actionEl)) return;
    const action = actionEl.dataset.action;
    const demo = actionEl.closest(".stc-demo");
    if (action === "close") {
      this._emitClose();
    } else if (action === "toggle-theme") {
      this._toggleTheme(actionEl);
    } else if (action === "drop-sample" && demo) {
      this._addDropCard(demo, actionEl.dataset.kind || "text");
    } else if (action === "pen-tool" && demo) {
      demo.querySelectorAll("[data-pen-tool]").forEach((btn) => {
        btn.dataset.active = btn === actionEl ? "true" : "false";
      });
    } else if (action === "pen-clear" && demo) {
      const strokes = demo.querySelector("[data-pad-strokes]");
      if (strokes) strokes.textContent = "";
    } else if (action === "pack-toggle" && demo) {
      this._togglePack(demo);
    } else if (action === "pull-member") {
      const member = actionEl.closest("[data-pull-member]");
      if (member && !member.disabled) this._landPullMember(member);
    } else if (action === "search-preset" && demo) {
      const input = demo.querySelector("[data-search-input]");
      if (input) {
        input.value = actionEl.dataset.query || "";
        this._runSearch(demo, input.value);
      }
    } else if (action === "sheet-toggle" && demo) {
      this._toggleSheet(demo);
    } else if (action === "seal-card" && demo) {
      this._sealCard(demo);
    }
  }

  _onInput(event) {
    if (this.destroyed) return;
    const target = isElement(event.target) ? event.target : null;
    if (!target) return;
    const demo = target.closest(".stc-demo");
    if (!demo) return;
    if (target.matches("[data-search-input]")) {
      this._runSearch(demo, target.value);
    } else if (target.matches("[data-sheet-text]")) {
      this._syncSheetCount(demo);
    } else if (target.matches('[data-card-field="understanding"]')) {
      target.removeAttribute("data-missing");
    }
  }

  /* -------------------- 指针拖画 / 拖出 -------------------- */

  _onPointerDown(event) {
    if (this.destroyed) return;
    if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
    this.abortJump();
    const target = isElement(event.target) ? event.target : null;
    if (!target) return;

    const pad = target.closest("[data-pad]");
    if (pad && this.root.contains(pad)) {
      const demo = pad.closest(".stc-demo");
      if (!demo) return;
      event.preventDefault();
      const active = demo.querySelector('[data-pen-tool][data-active="true"]');
      const tool = active ? active.dataset.penTool : "pen";
      if (tool === "eraser") {
        this._erasing = { pad, pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
        this._eraseStroke(pad);
        try {
          pad.setPointerCapture(event.pointerId);
        } catch {
          /* 指针捕获失败不影响点击擦除 */
        }
        return;
      }
      this._startStroke(pad, tool, event);
      return;
    }

    const member = target.closest("[data-pull-member]");
    if (member && !member.disabled && this.root.contains(member)) {
      this._pull = {
        member,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
        over: false,
      };
      try {
        member.setPointerCapture(event.pointerId);
      } catch {
        /* 捕获失败仍可点击落纸 */
      }
    }
  }

  _padPoint(pad, event) {
    const rect = pad.getBoundingClientRect();
    const width = rect.width || 320;
    const height = rect.height || 120;
    return {
      x: clamp(((event.clientX - rect.left) / width) * 320, 0, 320),
      y: clamp(((event.clientY - rect.top) / height) * 120, 0, 120),
    };
  }

  _startStroke(pad, tool, event) {
    const strokes = pad.querySelector("[data-pad-strokes]");
    if (!strokes) return;
    const point = this._padPoint(pad, event);
    const line = svgEl("polyline", {
      points: `${point.x.toFixed(1)},${point.y.toFixed(1)}`,
      fill: "none",
      stroke: tool === "highlighter" ? "var(--orange)" : "var(--ink)",
      "stroke-width": tool === "highlighter" ? "12" : "2.2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      opacity: tool === "highlighter" ? "0.32" : "1",
    });
    strokes.appendChild(line);
    this._stroke = { line, pad, tool, points: [point], pointerId: event.pointerId };
    try {
      pad.setPointerCapture(event.pointerId);
    } catch {
      /* 指针捕获失败仍可在纸内画 */
    }
  }

  _eraseStroke(pad) {
    const strokes = pad.querySelector("[data-pad-strokes]");
    if (!strokes) return;
    const now = Date.now();
    if (now - this._lastEraseAt < 90) return;
    this._lastEraseAt = now;
    if (strokes.lastElementChild) strokes.removeChild(strokes.lastElementChild);
  }

  _onPointerMove(event) {
    if (this.destroyed) return;
    if (this._stroke && event.pointerId === this._stroke.pointerId) {
      const { line, pad, points } = this._stroke;
      const point = this._padPoint(pad, event);
      const last = points[points.length - 1];
      if (!last || Math.abs(point.x - last.x) + Math.abs(point.y - last.y) > 1.2) {
        points.push(point);
        line.setAttribute("points", points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "));
      }
      return;
    }
    if (this._erasing && event.pointerId === this._erasing.pointerId) {
      const dx = event.clientX - this._erasing.lastX;
      const dy = event.clientY - this._erasing.lastY;
      if (dx * dx + dy * dy > 100) {
        this._erasing.lastX = event.clientX;
        this._erasing.lastY = event.clientY;
        this._eraseStroke(this._erasing.pad);
      }
      return;
    }
    if (this._pull && event.pointerId === this._pull.pointerId) {
      const pull = this._pull;
      const dx = event.clientX - pull.startX;
      const dy = event.clientY - pull.startY;
      if (!pull.moved && dx * dx + dy * dy > 36) {
        pull.moved = true;
        const ghost = document.createElement("div");
        ghost.className = "stc-drag-ghost";
        ghost.textContent = pull.member.dataset.name || "成员卡";
        this.root.appendChild(ghost);
        this._ghost = ghost;
      }
      if (pull.moved) {
        event.preventDefault();
        if (this._ghost) {
          this._ghost.style.left = `${event.clientX}px`;
          this._ghost.style.top = `${event.clientY}px`;
        }
        const zone = pull.member.closest(".stc-demo")?.querySelector("[data-pull-zone]");
        if (zone) {
          const rect = zone.getBoundingClientRect();
          const over = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
          pull.over = over;
          zone.dataset.over = over ? "true" : "false";
        }
      }
    }
  }

  _onPointerUp(event) {
    if (this.destroyed) return;
    if (this._stroke && event.pointerId === this._stroke.pointerId) {
      this._stroke = null;
      return;
    }
    if (this._erasing && event.pointerId === this._erasing.pointerId) {
      this._erasing = null;
      return;
    }
    if (this._pull && event.pointerId === this._pull.pointerId) {
      const pull = this._pull;
      this._pull = null;
      const zone = pull.member.closest(".stc-demo")?.querySelector("[data-pull-zone]");
      if (zone) zone.dataset.over = "false";
      if (this._ghost && this._ghost.parentNode) this._ghost.parentNode.removeChild(this._ghost);
      this._ghost = null;
      if (pull.moved) {
        this._suppressPullClick = pull.member;
        if (this._suppressTimer !== null) clearTimeout(this._suppressTimer);
        this._suppressTimer = setTimeout(() => {
          this._suppressTimer = null;
          if (this._suppressPullClick === pull.member) this._suppressPullClick = null;
        }, 80);
        if (pull.over && zone) this._landPullMember(pull.member);
      }
    }
  }

  _landPullMember(member) {
    if (!member || member.disabled) return;
    const demo = member.closest(".stc-demo");
    if (!demo) return;
    const landed = demo.querySelector("[data-pull-landed]");
    if (!landed) return;
    const chip = document.createElement("span");
    chip.className = "stc-pull-chip";
    chip.textContent = member.dataset.name || "成员卡";
    landed.appendChild(chip);
    const empty = demo.querySelector("[data-pull-empty]");
    if (empty) empty.hidden = true;
    member.disabled = true;
    member.dataset.pulled = "true";
    const mark = member.querySelector("em");
    if (mark) mark.textContent = "已落纸";
  }

  /* -------------------- 右侧栏拖放素材 -------------------- */

  _onDragOver(event) {
    if (this.destroyed) return;
    const target = isElement(event.target) ? event.target : null;
    const zone = target ? target.closest("[data-dropzone]") : null;
    if (!zone) return;
    event.preventDefault();
    zone.dataset.over = "true";
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }

  _onDragLeave(event) {
    if (this.destroyed) return;
    const target = isElement(event.target) ? event.target : null;
    const zone = target ? target.closest("[data-dropzone]") : null;
    if (!zone) return;
    const related = event.relatedTarget;
    if (isElement(related) && zone.contains(related)) return;
    zone.dataset.over = "false";
  }

  _onDrop(event) {
    if (this.destroyed) return;
    const target = isElement(event.target) ? event.target : null;
    const zone = target ? target.closest("[data-dropzone]") : null;
    if (!zone) return;
    event.preventDefault();
    zone.dataset.over = "false";
    const demo = zone.closest(".stc-demo");
    if (!demo) return;
    const files = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files).slice(0, 3) : [];
    if (files.length) {
      for (const file of files) this._addDropCard(demo, dropKindOfName(file.name || ""), file.name);
      return;
    }
    const text = event.dataTransfer && typeof event.dataTransfer.getData === "function" ? event.dataTransfer.getData("text/plain") : "";
    if (text && text.trim()) this._addDropCard(demo, dropKindOfName(text.slice(0, 40)), text.trim().slice(0, 18));
  }

  _addDropCard(demo, kind, name) {
    const tray = demo.querySelector("[data-tray]");
    if (!tray) return;
    const empty = tray.querySelector("[data-tray-empty]");
    if (empty) empty.remove();
    const label = DROP_KIND_LABEL[kind] || DROP_KIND_LABEL.text;
    const card = document.createElement("span");
    card.className = "stc-tray-card";
    card.dataset.kind = kind;
    const title = document.createElement("b");
    title.textContent = name ? `${label} · ${name}` : `${label}卡`;
    const sub = document.createElement("small");
    sub.textContent = "文件卡 · 双击在右侧栏打开";
    card.appendChild(title);
    card.appendChild(sub);
    tray.appendChild(card);
    while (tray.querySelectorAll(".stc-tray-card").length > 4) {
      const first = tray.querySelector(".stc-tray-card");
      if (first) first.remove();
    }
  }

  /* -------------------- 内嵌交互卡行为 -------------------- */

  _togglePack(demo) {
    const box = demo.querySelector("[data-packed]");
    if (!box) return;
    const next = box.dataset.packed !== "true";
    box.dataset.packed = next ? "true" : "false";
    const label = demo.querySelector("[data-group-label]");
    if (label) label.textContent = next ? "本周复盘 · 已收成一只文件夹" : "本周复盘 · 3 张散卡摊在桌面";
    const btn = demo.querySelector('[data-action="pack-toggle"]');
    if (btn) btn.textContent = next ? "展开成卡片" : "一键收成文件夹";
  }

  _runSearch(demo, rawQuery) {
    const query = String(rawQuery || "").trim();
    const input = demo.querySelector("[data-search-input]");
    const result = demo.querySelector("[data-search-result]");
    const folder = demo.querySelector("[data-search-folder]");
    const folderNote = demo.querySelector("[data-search-folder-note]");
    if (!result) return;
    const members = demo.querySelectorAll("[data-member-name]");
    const lower = query.toLowerCase();
    let insideHits = 0;
    members.forEach((node) => {
      const hit = Boolean(lower) && String(node.dataset.memberName || "").toLowerCase().includes(lower);
      node.dataset.hit = hit ? "true" : "false";
      if (hit) insideHits += 1;
    });
    if (folder) folder.dataset.open = query ? "true" : "false";
    if (folderNote) folderNote.textContent = query ? (insideHits ? `展开 · 命中 ${insideHits} 张` : "展开 · 无命中") : "已收起";
    result.textContent = "";
    if (!query) {
      const hint = document.createElement("span");
      hint.className = "stc-search-hint";
      hint.textContent = "输入关键词，看看藏在文件夹里的成员怎么被找到。";
      result.appendChild(hint);
      if (input) input.removeAttribute("data-missing");
      return;
    }
    const hits = SEARCH_MEMBERS.filter((member) => member.name.toLowerCase().includes(lower));
    if (!hits.length) {
      const none = document.createElement("span");
      none.className = "stc-search-hint";
      none.textContent = `没有找到「${query}」，换个词再试。`;
      result.appendChild(none);
      return;
    }
    const summary = document.createElement("div");
    summary.className = "stc-search-summary";
    summary.textContent = `命中 ${hits.length} 张 · 关键词「${query}」`;
    result.appendChild(summary);
    const list = document.createElement("ul");
    list.className = "stc-search-list";
    for (const member of hits) {
      const li = document.createElement("li");
      li.className = "stc-search-hit";
      const name = document.createElement("span");
      name.className = "stc-search-name";
      name.textContent = member.name;
      const origin = document.createElement("span");
      origin.className = "stc-search-origin";
      origin.dataset.inside = member.folder ? "true" : "false";
      origin.textContent = member.folder ? `来自「${member.folder}」文件夹` : "来自画布";
      li.appendChild(name);
      li.appendChild(origin);
      list.appendChild(li);
    }
    result.appendChild(list);
  }

  _syncSheetCount(demo) {
    const textarea = demo.querySelector("[data-sheet-text]");
    const counter = demo.querySelector("[data-sheet-count]");
    if (!textarea || !counter) return;
    const count = Array.from(textarea.value).filter((ch) => ch.trim() !== "").length;
    counter.textContent = `${count} 字 · 分段可读`;
  }

  _toggleSheet(demo) {
    const box = demo.querySelector("[data-open]");
    if (!box) return;
    const next = box.dataset.open !== "true";
    box.dataset.open = next ? "true" : "false";
    const btn = demo.querySelector('[data-action="sheet-toggle"]');
    if (btn) btn.textContent = next ? "合上右侧栏" : "滑入右侧栏";
    if (next) {
      const textarea = demo.querySelector("[data-sheet-text]");
      if (textarea) {
        this._syncSheetCount(demo);
        try {
          textarea.focus({ preventScroll: true });
        } catch {
          /* 聚焦失败不影响演示 */
        }
      }
    }
  }

  _sealCard(demo) {
    const preview = demo.querySelector("[data-card-preview]");
    if (!preview) return;
    const field = (name) => {
      const node = demo.querySelector(`[data-card-field="${name}"]`);
      return node ? String(node.value || "").trim() : "";
    };
    const understanding = field("understanding");
    const textarea = demo.querySelector('[data-card-field="understanding"]');
    if (!understanding) {
      preview.dataset.ready = "false";
      preview.textContent = "";
      const note = document.createElement("span");
      note.className = "stc-card-preview-note";
      note.textContent = "先写下「我的理解」，再封存。";
      preview.appendChild(note);
      if (textarea) {
        textarea.dataset.missing = "true";
        try {
          textarea.focus({ preventScroll: true });
        } catch {
          /* 忽略 */
        }
      }
      return;
    }
    if (textarea) textarea.removeAttribute("data-missing");
    preview.dataset.ready = "true";
    preview.textContent = "";
    const kicker = document.createElement("div");
    kicker.className = "stc-sealed-kicker";
    kicker.textContent = "知识卡片 · 已封存";
    const title = document.createElement("b");
    title.className = "stc-sealed-title";
    title.textContent = field("solved") || "一张新知识卡片";
    const mine = document.createElement("p");
    mine.className = "stc-sealed-understanding";
    const tag = document.createElement("span");
    tag.textContent = "我的理解";
    mine.appendChild(tag);
    mine.appendChild(document.createTextNode(`　${understanding}`));
    const meta = document.createElement("div");
    meta.className = "stc-sealed-meta";
    meta.textContent = `怎么做：${field("how") || "待补"} · 适用边界：${field("bound") || "待补"}`;
    preview.appendChild(kicker);
    preview.appendChild(title);
    preview.appendChild(mine);
    preview.appendChild(meta);
  }

  /* -------------------- 关闭与主题 -------------------- */

  _emitClose() {
    if (typeof this.options.onClose === "function") this.options.onClose();
  }

  _syncThemeLabel(theme) {
    if (!this.themeBtn) return;
    const current = theme === "dark" || theme === "light" ? theme : readTheme();
    const label = current === "dark" ? "切换白昼" : "切换夜间";
    this.themeBtn.dataset.theme = current;
    this.themeBtn.setAttribute("aria-label", label);
    this.themeBtn.title = label;
    this.themeBtn.textContent = "";
    const glyph = svgEl("svg", {
      class: "stc-theme-glyph",
      viewBox: "0 0 20 20",
      width: "14",
      height: "14",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
      focusable: "false",
    });
    if (current === "dark") {
      glyph.appendChild(svgEl("circle", { cx: "10", cy: "10", r: "3.4" }));
      glyph.appendChild(svgEl("path", { d: THEME_GLYPH_SUN }));
    } else {
      glyph.appendChild(svgEl("path", { d: THEME_GLYPH_MOON }));
    }
    const text = document.createElement("span");
    text.className = "stc-theme-label";
    text.dataset.target = current === "dark" ? "day" : "night";
    text.textContent = label;
    this.themeBtn.appendChild(glyph);
    this.themeBtn.appendChild(text);
  }

  _toggleTheme(originEl) {
    if (typeof document === "undefined" || !document.documentElement) return;
    const root = document.documentElement;
    const systemReduced = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    if (this.reducedMotion || systemReduced || typeof document.startViewTransition !== "function") {
      const applied = toggleTheme({ source: "guide" });
      this._syncThemeLabel(applied);
      return;
    }
    let x = typeof window !== "undefined" ? window.innerWidth - 48 : 0;
    let y = 28;
    const target = originEl && typeof originEl.getBoundingClientRect === "function" ? originEl : this.themeBtn;
    if (target && typeof target.getBoundingClientRect === "function") {
      const rect = target.getBoundingClientRect();
      if (rect.width || rect.height) {
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      }
    }
    const maxR = typeof window !== "undefined"
      ? Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
      : 0;
    root.style.setProperty("--vt-x", `${x}px`);
    root.style.setProperty("--vt-y", `${y}px`);
    root.style.setProperty("--vt-r", `${Math.ceil(maxR)}px`);
    const transition = document.startViewTransition(() => {
      const applied = toggleTheme({ source: "guide" });
      this._syncThemeLabel(applied);
    });
    if (transition) {
      // ready / updateCallbackDone 会独立 reject；全部兜住，避免未捕获的 View Transition TimeoutError。
      if (transition.ready && typeof transition.ready.catch === "function") transition.ready.catch(() => {});
      if (transition.updateCallbackDone && typeof transition.updateCallbackDone.catch === "function") {
        transition.updateCallbackDone.catch(() => {});
      }
      if (transition.finished && typeof transition.finished.finally === "function") {
        transition.finished.catch(() => {}).finally(() => {
          root.style.removeProperty("--vt-x");
          root.style.removeProperty("--vt-y");
          root.style.removeProperty("--vt-r");
        });
      } else if (transition.finished && typeof transition.finished.catch === "function") {
        transition.finished.catch(() => {});
      }
    } else {
      root.style.removeProperty("--vt-x");
      root.style.removeProperty("--vt-y");
      root.style.removeProperty("--vt-r");
    }
  }

  /* -------------------- 销毁：全部停掉并清干净 -------------------- */

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._initToken += 1;
    this.jump = null;
    this._stroke = null;
    this._erasing = null;
    this._pull = null;

    for (const id of Array.from(this._frames)) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
    }
    this._frames.clear();
    if (this._rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._rafId);
    }
    this._rafId = null;

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._intersectionObserver) {
      this._intersectionObserver.disconnect();
      this._intersectionObserver = null;
    }
    for (const cleanup of this._cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        /* 卸载竞态忽略 */
      }
    }
    this._onMediaChange = null;
    this._mql = null;

    if (typeof this._unsubscribeTheme === "function") {
      try {
        this._unsubscribeTheme();
      } catch {
        /* 订阅已释放时忽略 */
      }
    }
    this._unsubscribeTheme = null;
    if (this._suppressTimer !== null) {
      clearTimeout(this._suppressTimer);
      this._suppressTimer = null;
    }
    if (this._ghost && this._ghost.parentNode) this._ghost.parentNode.removeChild(this._ghost);
    this._ghost = null;
    this._suppressPullClick = null;

    if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);

    this.root = null;
    this.stageEl = null;
    this.scrollEl = null;
    this.contentEl = null;
    this.tocEl = null;
    this.routePathEl = null;
    this.routeSvg = null;
    this.boatEl = null;
    this.tiltEl = null;
    this.rippleEls = null;
    this.themeBtn = null;
    this.modeButtons = null;
    this.sections = [];
    this.sectionEls = [];
    this.sectionTops = [];
    this.activeIndex = -1;
    this.springY = 0;
    this.springV = 0;
    this.scrollSpeed = 0;
    this.roll = 0;
    this.yaw = 0;
    this.phase = 0;
    this.visible = false;
  }
}

export default SailingTocEngine;