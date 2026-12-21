import { memo, useEffect, useState } from "react";
import { Handle, Position } from "@xyflow/react";
import { SIDES } from "./canvas-model.js";
import { useCanvasApi } from "./api.js";
import {
  MEDIA_PLACEHOLDER_DIMENSIONS,
  clampMediaDimensions,
  mediaPlaceholderLabel,
} from "../core/folder-spatial.js";
import {
  PLACEHOLDER_FIELD_DEFS,
  normalizePlaceholderFields,
} from "../core/placeholder-fields.js";

const POS = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

const IMAGE_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const VIDEO_RE = /\.(mp4|webm|mov)$/i;
const PDF_RE = /\.pdf$/i;
const TEXT_RE = /\.(md|markdown|txt|sql|json|csv|py|js|mjs|jsx|ts|tsx|html|css|log|ya?ml)$/i;

/** 离线或静态预览读不到本地文件时，卡片上给的明确原因与出路。 */
const OFFLINE_NOTE = "离线／静态预览模式无法直接读取本地工作区文件：请通过 npm run standalone 启动独立模式，或从宿主侧栏打开。";
const MISSING_NOTE = "读不到这个文件：请确认它还在工作区里，双击在右侧栏查看，或点「系统打开原文件」。";

function sizeLabel(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return "";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${(n / 1024).toFixed(1)} KiB`;
}

function extOf(file) {
  const hit = String(file || "").match(/\.([A-Za-z0-9]+)$/);
  return hit ? hit[1].toUpperCase() : "";
}

/**
 * 媒体 / 文件节点：卡面只保留文件名、徽章、简短摘录与原因说明，不放密集小按钮。
 * 图片与短视频成功读到 dataUri 时直接渲染；PDF 不预取，双击统一在右侧读写栏里按需读取；
 * 文本 / 数据 / 日志只取前一小段做摘录，全文交给右侧栏分段只读；读不到时也保持完整卡片结构。
 */
export const MediaNode = memo(function MediaNode({ id, data }) {
  const api = useCanvasApi();
  const [src, setSrc] = useState("");
  const [note, setNote] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [loading, setLoading] = useState(false);
  const [broken, setBroken] = useState(false);
  const [dims, setDims] = useState(() => clampMediaDimensions(data.reservedWidth, data.reservedHeight));
  const [dropHover, setDropHover] = useState(false);

  const file = String(data.file || "");
  const placeholderFields = data.placeholder === true ? normalizePlaceholderFields(data.placeholderFields) : null;
  const isPlaceholder = Boolean(placeholderFields);
  const isPdf = PDF_RE.test(file);
  const isImage = IMAGE_RE.test(file);
  const isVideo = VIDEO_RE.test(file);
  const mediaKind = isVideo ? "video" : "image";
  const placeholderLabel = mediaPlaceholderLabel(mediaKind);
  const isSvg = /\.svg$/i.test(file);
  const isText = !isPdf && !isImage && !isVideo && TEXT_RE.test(file);
  // 既不是图 / 视频，也不是纸面能读的文本：只给文件摘要，绝不让它卡在「正在取图」。
  const isOtherFile = !isPdf && !isImage && !isVideo && !isText;
  const fileName = file.split("/").pop() || "未命名素材";
  const ownTitle = String(data.title || "").replace(/\s+/g, " ").trim();
  const ownCaption = String(data.caption || "").replace(/\s+/g, " ").trim();
  const displayName = ownTitle || fileName;
  const altText = ownCaption || displayName;
  const offline = Boolean(api.assetOffline);
  const badge = isImage
    ? "IMG"
    : isVideo
      ? "VID"
      : isPdf
        ? "PDF"
        : (isText ? (extOf(file) || "TXT") : "FILE");

  useEffect(() => {
    let alive = true;
    setSrc("");
    setNote("");
    setExcerpt("");
    setLoading(false);
    setBroken(false);
    setDims(clampMediaDimensions(data.reservedWidth, data.reservedHeight));
    // T10-2：「待补真图」占位卡没有绑定文件，不取图也不提示缺文件，三行字段直接由卡面展示。
    if (isPlaceholder) return () => { alive = false; };
    if (!file) {
      setNote("这个节点还没有绑定文件：删掉重拖一张，或让宿主补上文件路径。");
      return () => { alive = false; };
    }
    if (offline) {
      setNote(OFFLINE_NOTE);
      return () => { alive = false; };
    }
    // PDF 不预取：一屏十几份大文件同时转 base64 会拖住整块画布；双击后在右侧栏按需读取。
    if (isPdf) return () => { alive = false; };
    if (isOtherFile) {
      setNote("这类文件不在右侧栏内嵌范围：双击后用「系统打开原文件」交给本机默认程序。");
      return () => { alive = false; };
    }
    setLoading(true);
    const options = isText ? { offset: 0, maxChars: 1600 } : undefined;
    api
      .readAsset(file, options)
      .then((res) => {
        if (!alive) return;
        setLoading(false);
        if (isText) {
          if (res && res.kind === "text") {
            setExcerpt(String(res.text || "").split("\n").slice(0, 8).join("\n"));
          } else {
            setNote(res && res.note ? res.note : MISSING_NOTE);
          }
          return;
        }
        if (res && res.dataUri) setSrc(res.dataUri);
        else if (res && res.note) setNote(res.note);
        else setNote(MISSING_NOTE);
      })
      .catch((err) => {
        if (!alive) return;
        setLoading(false);
        setNote(`读取失败：${err && err.message ? err.message : err}。可双击在右侧栏重试，或点「系统打开原文件」。`);
      });
    return () => { alive = false; };
  }, [file, isPdf, isText, isOtherFile, isVideo, offline, api, data.reservedWidth, data.reservedHeight, isPlaceholder]);

  const applyNaturalSize = (naturalWidth, naturalHeight) => {
    const next = clampMediaDimensions(naturalWidth, naturalHeight);
    if (next.fallback) return;
    setBroken(false);
    setDims(next);
  };

  const onMediaError = () => {
    setBroken(true);
    setDims(clampMediaDimensions(0, 0, { kind: mediaKind }));
    setNote(placeholderLabel);
  };

  const frameStyle = {
    aspectRatio: `${dims.width} / ${dims.height}`,
    "--media-w": `${dims.width}px`,
    "--media-h": `${dims.height}px`,
  };

  const openDrawer = (event) => {
    if (event) event.stopPropagation();
    api.openSheet(id);
  };

  const onPlaceholderDragOver = (event) => {
    if (!isPlaceholder) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (!dropHover) setDropHover(true);
  };

  const onPlaceholderDragLeave = () => {
    if (dropHover) setDropHover(false);
  };

  const onPlaceholderDrop = (event) => {
    if (!isPlaceholder) return;
    const files = Array.from((event.dataTransfer && event.dataTransfer.files) || []);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    setDropHover(false);
    if (api && typeof api.replacePlaceholder === "function") api.replacePlaceholder(id, files);
  };

  const handles = (
    <>
      {SIDES.map((side) => (
        <Handle key={`s-${side}`} id={`s-${side}`} type="source" position={POS[side]} isConnectable />
      ))}
      {SIDES.map((side) => (
        <Handle key={`t-${side}`} id={`t-${side}`} type="target" position={POS[side]} isConnectable />
      ))}
    </>
  );

  if (isPlaceholder) {
    return (
      <div
        className="media-node placeholder-node"
        data-placeholder="true"
        data-muted={data.muted ? "true" : undefined}
        data-drop-hover={dropHover ? "true" : undefined}
        data-reserved-width={dims.width}
        data-reserved-height={dims.height}
        onDoubleClick={openDrawer}
        onDragOver={onPlaceholderDragOver}
        onDragLeave={onPlaceholderDragLeave}
        onDrop={onPlaceholderDrop}
        title="待补真图：把图片拖到这里，或选中后 Ctrl+V 粘贴，原地替换成真图"
      >
        {handles}
        <div className="media-placeholder" role="group" aria-label="待补真图占位卡">
          <div className="media-placeholder-viewfinder" aria-hidden="true">
            <span className="media-placeholder-corner" data-corner="tl" />
            <span className="media-placeholder-corner" data-corner="tr" />
            <span className="media-placeholder-corner" data-corner="bl" />
            <span className="media-placeholder-corner" data-corner="br" />
            <span className="media-placeholder-badge">待补真图</span>
            {ownTitle ? <span className="media-placeholder-title" title={ownTitle}>{ownTitle}</span> : null}
            {ownCaption ? <span className="media-placeholder-caption" title={ownCaption}>{ownCaption}</span> : null}
          </div>
          <dl className="media-placeholder-fields">
            {PLACEHOLDER_FIELD_DEFS.map((field) => (
              <div className="media-placeholder-row" data-field={field.key} key={field.key}>
                <dt>{field.label}</dt>
                <dd title={placeholderFields[field.key]}>{placeholderFields[field.key]}</dd>
              </div>
            ))}
          </dl>
          <div className="media-placeholder-hint">拖图 / 粘贴到这里，原地换成真图（位置与连线不变）</div>
        </div>
      </div>
    );
  }

  if (isPdf) {
    return (
      <div className="media-node pdf-node" data-muted={data.muted ? "true" : undefined} onDoubleClick={openDrawer} title="双击在右侧栏预览 PDF">
        {handles}
        <div className="pdf-card">
          <div className="pdf-card-head">
            <span className="pdf-badge">PDF</span>
            <span className="pdf-card-size">{sizeLabel(data.bytes) || "文档"}</span>
          </div>
          <div className="pdf-card-name" title={file}>{displayName}</div>
          {ownCaption ? <div className="pdf-card-caption" title={ownCaption}>{ownCaption}</div> : null}
          <div className="pdf-card-path" title={file}>{file}</div>
          <p className="pdf-card-note">
            {offline ? OFFLINE_NOTE : "双击在右侧栏预览 PDF；翻页与批注交给系统阅读器。"}
          </p>
        </div>
      </div>
    );
  }

  // 图片 / 短视频还没读到数据时：照样给徽章、文件名与原因，不渲染空框。
  if ((isImage || isVideo) && !src) {
    return (
      <div
        className="media-node file-node"
        data-muted={data.muted ? "true" : undefined}
        data-reserved-width={dims.width}
        data-reserved-height={dims.height}
        onDoubleClick={openDrawer}
        title="双击在右侧栏查看"
      >
        {handles}
        <div className="file-card">
          <div className="file-card-head">
            <span className="file-badge">{badge}</span>
            <span className="file-card-name" title={file}>{displayName}</span>
            {sizeLabel(data.bytes) ? <span className="file-card-size">{sizeLabel(data.bytes)}</span> : null}
          </div>
          {ownCaption ? <div className="file-card-caption" title={ownCaption}>{ownCaption}</div> : null}
          <div className="file-card-note">{note || (loading ? "正在读取素材……" : MISSING_NOTE)}</div>
          <div className="file-card-foot">
            <span className="file-card-path" title={file}>{file}</span>
          </div>
        </div>
      </div>
    );
  }

  if (isText || isOtherFile) {
    return (
      <div className="media-node file-node" data-muted={data.muted ? "true" : undefined} onDoubleClick={openDrawer} title="双击在右侧栏通读或查看">
        {handles}
        <div className="file-card">
          <div className="file-card-head">
            <span className="file-badge">{badge}</span>
            <span className="file-card-name" title={file}>{displayName}</span>
            {sizeLabel(data.bytes) ? <span className="file-card-size">{sizeLabel(data.bytes)}</span> : null}
          </div>
          {ownCaption ? <div className="file-card-caption" title={ownCaption}>{ownCaption}</div> : null}
          <pre className="file-card-body">{excerpt || note || (loading ? "正在读文件……" : MISSING_NOTE)}</pre>
          <div className="file-card-foot">
            <span className="file-card-path" title={file}>{file}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="media-node"
      data-empty={src ? "false" : "true"}
      data-muted={data.muted ? "true" : undefined}
      data-svg={isSvg ? "true" : undefined}
      data-broken={broken ? "true" : undefined}
      data-natural-ratio={dims.ratio}
      data-reserved-width={dims.width}
      data-reserved-height={dims.height}
      onDoubleClick={openDrawer}
      title="双击在右侧栏查看"
    >
      {handles}
      <div className="media-frame" style={frameStyle}>
        {src && isVideo ? (
          <video
            src={src}
            controls
            preload="metadata"
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              applyNaturalSize(video.videoWidth, video.videoHeight);
            }}
            onError={onMediaError}
          />
        ) : null}
        {src && !isVideo && isSvg && !broken ? (
          <div className="media-svg-mat">
            <img
              src={src}
              alt={altText}
              draggable={false}
              width={dims.width}
              height={dims.height}
              onLoad={(event) => {
                const img = event.currentTarget;
                applyNaturalSize(img.naturalWidth, img.naturalHeight);
              }}
              onError={onMediaError}
            />
          </div>
        ) : null}
        {src && !isVideo && !isSvg && !broken ? (
          <img
            src={src}
            alt={altText}
            draggable={false}
            width={dims.width}
            height={dims.height}
            onLoad={(event) => {
              const img = event.currentTarget;
              applyNaturalSize(img.naturalWidth, img.naturalHeight);
            }}
            onError={onMediaError}
          />
        ) : null}
        {broken ? (
          <div className="media-broken" role="img" aria-label={placeholderLabel}>
            <span className="file-badge">{badge}</span>
            <span className="media-broken-title">{placeholderLabel}</span>
            <span className="media-broken-file" title={file}>{fileName}</span>
            <span className="media-broken-note">
              占位 {MEDIA_PLACEHOLDER_DIMENSIONS.width}×{MEDIA_PLACEHOLDER_DIMENSIONS.height} · 文件可能损坏或格式不受支持
            </span>
          </div>
        ) : null}
        {!src ? (
          <div className="file-card media-fallback-card">
            <div className="file-card-head">
              <span className="file-badge">{badge}</span>
              <span className="file-card-name" title={file}>{displayName}</span>
            </div>
            {ownCaption ? <div className="file-card-caption" title={ownCaption}>{ownCaption}</div> : null}
            <div className="file-card-note">{note || (loading ? "正在读取素材……" : MISSING_NOTE)}</div>
          </div>
        ) : null}
      </div>
      <div className="media-caption" title={file}>
        <span className="media-caption-title">{displayName}</span>
        {ownCaption ? <span className="media-caption-sub">{ownCaption}</span> : null}
      </div>
    </div>
  );
});