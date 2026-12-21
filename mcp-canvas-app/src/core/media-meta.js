/**
 * 真图与「待补真图」占位卡的纯数据规则（零原生依赖、零 DOM 依赖）：
 * 1. 从图片文件头读真实宽高（PNG / JPEG / WebP / GIF / SVG 的 width/height 或 viewBox）；
 * 2. 按原图比例算画布落框（长边封顶 520，不裁切、不变形）；
 * 3. 占位卡三行必填字段（拍什么 / 圈哪 / 省掉哪句废话）的归一与校验。
 * 服务端（server.mjs）与前端（MediaNode.jsx / App.jsx / canvas-store.js）共用同一套口径。
 */

import { clampMediaDimensions } from "./folder-spatial.js";
import {
  MEDIA_PLACEHOLDER_BOX,
  MEDIA_PLACEHOLDER_TITLE,
  PLACEHOLDER_FIELD_DEFS,
  PLACEHOLDER_FIELD_KEYS,
  PLACEHOLDER_FIELD_MAX,
  hasCompletePlaceholderFields,
  normalizePlaceholderFields,
} from "./placeholder-fields.js";

export {
  MEDIA_PLACEHOLDER_BOX,
  MEDIA_PLACEHOLDER_TITLE,
  PLACEHOLDER_FIELD_DEFS,
  PLACEHOLDER_FIELD_KEYS,
  PLACEHOLDER_FIELD_MAX,
  hasCompletePlaceholderFields,
  normalizePlaceholderFields,
};

/** 支持读取宽高的图片扩展名（纯前端展示用的文件后缀判断也认这一份）。 */
export const MEDIA_IMAGE_EXTENSIONS = Object.freeze([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);

/** 文件名是不是受支持的图片（按后缀，大小写不敏感）。 */
export function isImageFileName(file) {
  const text = String(file || "").trim().split(/[?#]/)[0];
  return /\.(png|jpe?g|webp|gif|svg)$/i.test(text);
}

function roundRatio(value) {
  return Math.round(value * 10000) / 10000;
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * 从图片文件头读真实宽高：零原生依赖，纯 Buffer 解析。
 * 支持 PNG / JPEG / WebP（VP8 / VP8L / VP8X）/ GIF / SVG（width + height，缺一项时用 viewBox 补齐）。
 * 读不出或数值非法返回 null，绝不瞎猜默认比例。
 */
export function imageSizeOfBuffer(buf, ext) {
  if (!buf || !buf.length) return null;
  const suffix = String(ext || "").toLowerCase();
  try {
    if (suffix === ".png") {
      if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (suffix === ".gif") {
      if (buf.length < 10 || !/^GIF8[79]a$/.test(buf.toString("ascii", 0, 6))) return null;
      const width = buf.readUInt16LE(6);
      const height = buf.readUInt16LE(8);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (suffix === ".jpg" || suffix === ".jpeg") {
      if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
      let i = 2;
      while (i + 3 < buf.length) {
        if (buf[i] !== 0xff) {
          i += 1;
          continue;
        }
        let marker = buf[i + 1];
        while (marker === 0xff && i + 2 < buf.length) {
          i += 1;
          marker = buf[i + 1];
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
          i += 2;
          continue;
        }
        if (marker === 0xda || marker === 0xd9) break;
        if (i + 3 >= buf.length) break;
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        const isSof = (marker >= 0xc0 && marker <= 0xc3)
          || (marker >= 0xc5 && marker <= 0xc7)
          || (marker >= 0xc9 && marker <= 0xcb)
          || (marker >= 0xcd && marker <= 0xcf);
        if (isSof && i + 8 < buf.length) {
          const height = buf.readUInt16BE(i + 5);
          const width = buf.readUInt16BE(i + 7);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        i += 2 + len;
      }
      return null;
    }
    if (suffix === ".webp") {
      if (buf.length < 16 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X" && buf.length >= 30) {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8L" && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8 " && buf.length >= 30) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      return null;
    }
    if (suffix === ".svg") {
      const text = buf.toString("utf8");
      const tag = text.match(/<svg\b[^>]*>/i);
      if (!tag) return null;
      const attrOf = (name) => {
        const hit = tag[0].match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i"));
        if (!hit) return 0;
        const raw = hit[1].trim();
        if (!raw || raw.endsWith("%")) return 0;
        const num = Number.parseFloat(raw);
        return Number.isFinite(num) && num > 0 ? num : 0;
      };
      let width = attrOf("width");
      let height = attrOf("height");
      let viewWidth = 0;
      let viewHeight = 0;
      const vb = tag[0].match(/\bviewBox\s*=\s*["']([^"']+)["']/i);
      if (vb) {
        const parts = vb[1].trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
          viewWidth = parts[2];
          viewHeight = parts[3];
        }
      }
      if ((!width || !height) && viewWidth > 0 && viewHeight > 0) {
        if (width > 0 && !height) height = roundRatio((width * viewHeight) / viewWidth);
        else if (height > 0 && !width) width = roundRatio((height * viewWidth) / viewHeight);
        else {
          width = viewWidth;
          height = viewHeight;
        }
      }
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 按真实宽高比算画布落框：
 * - 默认沿用 clampMediaDimensions（短边不低于 220、长边不高于 520；极长图长边封顶、短边按比例保留）；
 * - 传 maxWidth / maxHeight 时在该外框内等比缩放，不裁切、不变形、不越框；
 * - 尺寸缺失返回 fallback 标记，由调用方决定报错还是回退占位。
 */
export function fitMediaBox(naturalWidth, naturalHeight, opts = {}) {
  const nw = Number(naturalWidth);
  const nh = Number(naturalHeight);
  if (!Number.isFinite(nw) || !Number.isFinite(nh) || nw <= 0 || nh <= 0) {
    return {
      width: 0,
      height: 0,
      naturalWidth: 0,
      naturalHeight: 0,
      ratio: 0,
      fit: "invalid",
      fallback: true,
    };
  }
  const options = opts && typeof opts === "object" ? opts : {};
  const boundW = Number(options.maxWidth) > 0 ? Number(options.maxWidth) : 0;
  const boundH = Number(options.maxHeight) > 0 ? Number(options.maxHeight) : 0;
  const ratio = roundRatio(nw / nh);
  if (boundW || boundH) {
    const boxW = boundW || roundRatio(boundH * (nw / nh));
    const boxH = boundH || roundRatio(boundW * (nh / nw));
    if (boxW > 0 && boxH > 0) {
      const scale = Math.min(boxW / nw, boxH / nh);
      const width = Math.max(1, Math.round(nw * scale));
      const height = Math.max(1, Math.round(nh * scale));
      return {
        width,
        height,
        naturalWidth: nw,
        naturalHeight: nh,
        ratio,
        fit: "bounded",
        fallback: false,
      };
    }
  }
  const clamped = clampMediaDimensions(nw, nh);
  return {
    width: positiveInt(clamped.width) || 1,
    height: positiveInt(clamped.height) || 1,
    naturalWidth: nw,
    naturalHeight: nh,
    ratio,
    fit: clamped.fit,
    fallback: false,
  };
}

/** 画布节点尺寸是否为合法正数宽高（读入/替换时做兜底判断）。 */
export function isPositiveBox(box) {
  return Boolean(box) && Number.isFinite(Number(box.width)) && Number.isFinite(Number(box.height))
    && Number(box.width) > 0 && Number(box.height) > 0;
}