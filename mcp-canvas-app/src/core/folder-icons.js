/**
 * 文件夹内置图标（V07）：零 React 依赖的纯数据与白名单。
 * 8 个克制单色线性 SVG 图标，统一 24×24 画框，只存 path 的 d 数据；
 * 节点侧车只认白名单里的 id，非法值一律清洗回标准文件夹图标。
 */

export const FOLDER_ICONS = Object.freeze([
  {
    id: "folder",
    label: "文件夹",
    paths: Object.freeze([
      "M3.5 7.2a1.7 1.7 0 0 1 1.7-1.7h4.1l2 2.1h7.5a1.7 1.7 0 0 1 1.7 1.7v7.4a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z",
    ]),
  },
  {
    id: "book",
    label: "书",
    paths: Object.freeze([
      "M6 4.5h9.2a2.3 2.3 0 0 1 2.3 2.3v12.7H8.1a2.1 2.1 0 0 1-2.1-2.1z",
      "M6 15.6h11.5",
      "M6 8.1h9.2",
    ]),
  },
  {
    id: "code",
    label: "代码",
    paths: Object.freeze([
      "M8.6 7.2 4 12l4.6 4.8",
      "M15.4 7.2 20 12l-4.6 4.8",
      "M13.3 5.4 10.7 18.6",
    ]),
  },
  {
    id: "image",
    label: "图",
    paths: Object.freeze([
      "M4 6.2a1.7 1.7 0 0 1 1.7-1.7h12.6A1.7 1.7 0 0 1 20 6.2v11.6a1.7 1.7 0 0 1-1.7 1.7H5.7A1.7 1.7 0 0 1 4 17.8z",
      "M8.6 10.2a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8z",
      "m4.4 17 4.3-4.2 3.4 3.3 2.7-2.3 4.8 4.2",
    ]),
  },
  {
    id: "flask",
    label: "实验",
    paths: Object.freeze([
      "M9.6 4h4.8",
      "M10.4 4v5.1l-4.7 7.7a1.9 1.9 0 0 0 1.6 2.9h9.4a1.9 1.9 0 0 0 1.6-2.9l-4.7-7.7V4",
      "M8.1 14.6h7.8",
    ]),
  },
  {
    id: "lamp",
    label: "灯",
    paths: Object.freeze([
      "M9.2 18.4h5.6",
      "M10.2 21h3.6",
      "M8.4 15.2a6 6 0 1 1 7.2 0c-.5.4-.8 1-.8 1.6v1.4H9.2v-1.4c0-.6-.3-1.2-.8-1.6z",
    ]),
  },
  {
    id: "note",
    label: "笔记",
    paths: Object.freeze([
      "M5.2 5.4A1.9 1.9 0 0 1 7.1 3.5h9.8A1.9 1.9 0 0 1 18.8 5.4v13.2a1.9 1.9 0 0 1-1.9 1.9H7.1a1.9 1.9 0 0 1-1.9-1.9z",
      "M8.5 8.3h7",
      "M8.5 12.1h7",
      "M8.5 15.9h4.4",
    ]),
  },
  {
    id: "star",
    label: "星",
    paths: Object.freeze([
      "M12 4.1l2.5 5.1 5.6.8-4.1 3.9 1 5.6-5-2.7-5 2.7 1-5.6L4 9.9l5.5-.8z",
    ]),
  },
]);

export const FOLDER_ICON_IDS = Object.freeze(FOLDER_ICONS.map((icon) => icon.id));

/** 白名单归一：合法 id 原样返回，其余（含空值、未知值、非字符串）回空串，由调用方回退标准图标。 */
export function normalizeFolderIcon(raw) {
  if (typeof raw !== "string") return "";
  const id = raw.trim().toLowerCase();
  return FOLDER_ICON_IDS.includes(id) ? id : "";
}

/** 按 id 取图标数据；缺省或非法值回退第一个（标准文件夹）。 */
export function folderIconById(raw) {
  const id = normalizeFolderIcon(raw) || FOLDER_ICONS[0].id;
  return FOLDER_ICONS.find((icon) => icon.id === id) || FOLDER_ICONS[0];
}