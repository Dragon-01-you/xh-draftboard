/**
 * V13 交互语法单一事实源（零 React / 零 DOM 依赖）。
 *
 * 这里只放三份纯数据与一枚纯函数：
 * - MOUSE_ACTIONS：鼠标动作 → 画布行为；
 * - KEYBOARD_SHORTCUTS：键盘快捷键 → 行为；
 * - ESC_LAYER_ORDER + resolveEscLayer：Esc 逐层退出的固定优先级。
 *
 * App.jsx 的 Esc 栈、ShortcutHelp 面板与第 56 节测试都从这里读取，
 * 改一处即可同步界面、帮助与校验，不在组件里另抄一份。
 */

/** Esc 逐层退出优先级（数组顺序即从最顶一层到最底一层）。 */
export const ESC_LAYER_ORDER = Object.freeze([
  Object.freeze({
    id: "menu",
    label: "右键菜单 / 更多菜单",
    hint: "先收起右键菜单、右上更多菜单或右下新建菜单，不动卡片与选中。",
    keys: Object.freeze(["ctxMenu", "moreMenu", "newMenu"]),
  }),
  Object.freeze({
    id: "colorWheel",
    label: "调色色轮",
    hint: "只收起色轮与悬停预览色，不改文件夹已落盘的颜色。",
    keys: Object.freeze(["colorWheel"]),
  }),
  Object.freeze({
    id: "dialog",
    label: "帮助 / 外观 / 导出 / 确认弹窗",
    hint: "只关闭最上面的弹层：键鼠帮助、外观、导出与备份或删除确认。",
    keys: Object.freeze(["help", "appearance", "export", "confirm"]),
  }),
  Object.freeze({
    id: "editing",
    label: "原地编辑 / 文件夹内部画布",
    hint: "先结束原地书写或退出文件夹内部画布，不顺手清空选中。",
    keys: Object.freeze(["inlineEdit", "folderInside"]),
  }),
  Object.freeze({
    id: "selection",
    label: "清空选中",
    hint: "最后才退掉临时工具、搜索与聚光灯，再清空选中；绝不删除卡片。",
    keys: Object.freeze(["selection", "search", "spotlight", "tool"]),
  }),
]);

export const ESC_LAYER_IDS = Object.freeze(ESC_LAYER_ORDER.map((layer) => layer.id));

/**
 * 根据当前打开的层返回这一次 Esc 该退掉的最顶一层 id。
 * 没有任何层打开时返回 null，调用方直接放行。
 */
export function resolveEscLayer(state) {
  const flags = state && typeof state === "object" ? state : {};
  for (const layer of ESC_LAYER_ORDER) {
    if (layer.keys.some((key) => Boolean(flags[key]))) return layer.id;
  }
  return null;
}

/** 按 id 取层说明（帮助面板与测试共用）。 */
export function escLayerById(layerId) {
  return ESC_LAYER_ORDER.find((layer) => layer.id === layerId) || null;
}

/** 鼠标动作完整表：手势 → 结果。 */
export const MOUSE_ACTIONS = Object.freeze([
  Object.freeze({
    id: "select",
    gesture: "左键单击卡片",
    effect: "左键选中这张卡；按住 Shift / Ctrl / ⌘ 再点可加选多张。",
  }),
  Object.freeze({
    id: "folder-fan",
    gesture: "单击文件夹顶部圆钮",
    effect: "掰卡预览：夹内成员从夹口向上扇形展开，再点圆钮收回，不进入内部画布。",
  }),
  Object.freeze({
    id: "folder-enter",
    gesture: "单击文件夹本体",
    effect: "进入内部画布，只留下这个文件夹的成员，其余卡片暂时退场。",
  }),
  Object.freeze({
    id: "stack-select",
    gesture: "单击重叠的文件堆叠",
    effect: "只选中这一摞，不展开也不跳转；看清有几份后再决定双击或拖动。",
  }),
  Object.freeze({
    id: "double-click-text",
    gesture: "双击文本卡 / 长文卡",
    effect: "短卡原地编辑标题或正文；长文卡原地摊开成单一编辑面，不弹预览窗口。",
  }),
  Object.freeze({
    id: "double-click-blueprint",
    gesture: "双击蓝图卡",
    effect: "在右侧栏展开原理蓝图，源码与预览分栏查看。",
  }),
  Object.freeze({
    id: "double-click-media",
    gesture: "双击图片 / 文件 / 媒体卡",
    effect: "媒体预览：在右侧栏看原图、原文或分段读长文件；短视频在卡面直接播放。",
  }),
  Object.freeze({
    id: "context-menu",
    gesture: "右键卡片 / 连线 / 空白处",
    effect: "弹出对象菜单：重命名、调色、锁定、弹出成员、导出或就地新建。",
  }),
  Object.freeze({
    id: "blank-click",
    gesture: "左键单击空白处",
    effect: "点空白先收起原地编辑，或先退出文件夹内部画布；再点一次才清空选中。",
  }),
  Object.freeze({
    id: "box-select",
    gesture: "在空白处按住左键拖动",
    effect: "空白拖框选：拉出选择框，松开即多选框内卡片。",
  }),
  Object.freeze({
    id: "pan",
    gesture: "按住空格拖动 / 按住鼠标中键拖动",
    effect: "空格或中键平移视野，不移动卡片；松开空格立刻回到原来的工具。",
  }),
  Object.freeze({
    id: "wheel-zoom",
    gesture: "滚动鼠标滚轮 / 触控板双指捏合",
    effect: "滚轮缩放：以指针位置为中心放大或缩小画布。",
  }),
]);

/** 键盘快捷键完整表：按键 → 行为。 */
export const KEYBOARD_SHORTCUTS = Object.freeze([
  Object.freeze({
    id: "esc",
    keys: Object.freeze(["Esc"]),
    label: "逐层退出",
    detail: "按固定顺序每次只退最顶一层：右键菜单 / 更多菜单 → 调色色轮 → 帮助 / 外观 / 导出 / 确认弹窗 → 原地编辑 / 文件夹内部画布 → 清空选中；绝不误删卡片。",
  }),
  Object.freeze({
    id: "enter",
    keys: Object.freeze(["Enter"]),
    label: "确认 / 进入",
    detail: "确认原地编辑或就地改名；焦点在文件夹上时进入内部画布。",
  }),
  Object.freeze({
    id: "f2",
    keys: Object.freeze(["F2"]),
    label: "重命名文件夹 / 卡片标题",
    detail: "重命名选中的文件夹；选中单张卡片时直接进入该卡标题编辑（选中态也可直接单击或双击标题）；没有选中时顺着最近碰过的文件夹进入改名。",
  }),
  Object.freeze({
    id: "delete",
    keys: Object.freeze(["Delete", "Backspace"]),
    label: "删除选中对象",
    detail: "删除选中的卡片或连线；输入与改名时让位给文字编辑，删除文件夹会先弹确认。",
  }),
  Object.freeze({
    id: "new-folder",
    keys: Object.freeze(["⌘/Ctrl+D"]),
    label: "新建文件夹",
    detail: "新建一个空文件夹并就地改名，同时拦住浏览器加书签的默认动作。",
  }),
  Object.freeze({
    id: "search",
    keys: Object.freeze(["⌘/Ctrl+K"]),
    label: "画布内搜索",
    detail: "打开右上搜索胶囊，按标题、正文与文件名定位卡片；F 同样可以打开。",
  }),
  Object.freeze({
    id: "export",
    keys: Object.freeze(["⌘/Ctrl+E"]),
    label: "导出与备份",
    detail: "打开或收起导出与备份面板：Markdown 包、结构化备份与从备份恢复。",
  }),
  Object.freeze({
    id: "undo",
    keys: Object.freeze(["⌘/Ctrl+Z"]),
    label: "撤销",
    detail: "回退上一步改动；一次原地编辑只压一步撤销。",
  }),
  Object.freeze({
    id: "redo",
    keys: Object.freeze(["⌘/Ctrl+Shift+Z", "⌘/Ctrl+Y"]),
    label: "重做",
    detail: "重做刚撤销的一步（Shift+Z 组合）。",
  }),
  Object.freeze({
    id: "help",
    keys: Object.freeze(["?"]),
    label: "键鼠帮助",
    detail: "打开或收起这份键鼠帮助面板，随时回看鼠标与键盘语法。",
  }),
]);

/** 给测试与面板用的完整语法快照（冻结，防误改）。 */
export const INTERACTION_GRAMMAR = Object.freeze({
  mouse: MOUSE_ACTIONS,
  keyboard: KEYBOARD_SHORTCUTS,
  escOrder: ESC_LAYER_ORDER,
});