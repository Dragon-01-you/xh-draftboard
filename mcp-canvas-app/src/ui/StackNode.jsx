import { memo, useEffect, useRef, useState } from "react";
import { Handle, Position } from "@xyflow/react";
import { folderInkWashStyle } from "../core/color-wheel.js";
import { cleanFolderTitle } from "../core/canvas-store.js";
import { folderIconById } from "../core/folder-icons.js";
import { SIDES } from "./canvas-model.js";
import { useCanvasApi } from "./api.js";

const POS = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

/** 衬底最多三张：再多只是重复的边角，反而看不清是一个文件夹。 */
const BACKINGS = [1, 2, 3];

/** 收起态成员缩略 peek：最多 3 张，图片走真实缩略，其他用类型字标兜底。 */
function PeekThumb({ item, index }) {
  const api = useCanvasApi();
  const [src, setSrc] = useState("");
  const kind = String(item?.kind || "text");
  const file = String(item?.file || "");
  useEffect(() => {
    let alive = true;
    if (kind === "image" && file && typeof api.readAsset === "function") {
      Promise.resolve(api.readAsset(file))
        .then((data) => {
          if (alive && typeof data === "string" && data) setSrc(data);
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [api, kind, file]);
  if (!item) return null;
  const mark = kind === "image" ? "图" : (kind === "file" ? "件" : "文");
  return (
    <span
      className="stack-peek-thumb"
      data-kind={kind}
      data-peek-index={index}
      title={String(item.title || "")}
    >
      {src ? <img src={src} alt="" draggable={false} /> : <span className="stack-peek-mark" aria-hidden="true">{mark}</span>}
      <span className="stack-peek-title">{String(item.title || "")}</span>
    </span>
  );
}

/**
 * 文件夹收起态（画布统一文件夹外观）：
 * 顶部折耳 + 居中圆形箭头钮 + 文件夹主体（标题 / 类型摘要 / 成员数角标）。
 * - 点顶部圆钮：切换 ff-fan，最多 4 张成员卡缩略从夹口向上扇形掰开；绝不进入内部画布。
 * - 点文件夹本体：进入内部吸附画布（内部舞台由 StackSheet 单独承载，本组件绝不带内部舞台类）。
 * - 拖动卡片或外部文件悬停：合法落点带 data-drop-over，非法对象带 data-drop-invalid 并写明原因。
 * - 合法吸入成功：表面走一道暖橙径向墨晕，主体 scale(1.05 -> 1)，全部走 V10 动效令牌。
 */
export const StackNode = memo(function StackNode({ id, data, selected }) {
  const api = useCanvasApi();
  const [fanOpen, setFanOpen] = useState(false);
  const title = cleanFolderTitle(data.stackTitle) || "未命名文件夹";
  const renaming = data.renaming === true;
  const [draft, setDraft] = useState(title);
  const inputRef = useRef(null);
  const composingRef = useRef(false);
  const doneRef = useRef(false);
  const titleClickTimerRef = useRef(null);
  const memberIds = Array.isArray(data.memberIds) ? data.memberIds : [];
  const memberTitles = Array.isArray(data.memberTitles) ? data.memberTitles.filter(Boolean) : [];
  const count = memberIds.length;
  const sizeTier = String(data.sizeTier || (count === 0 ? "small" : (count <= 2 ? "medium" : "large")));
  const peekCount = Number.isFinite(Number(data.peekCount)) ? Math.min(3, Math.max(0, Number(data.peekCount))) : Math.min(3, count);
  const peekOverflow = Number.isFinite(Number(data.peekOverflow)) ? Math.max(0, Number(data.peekOverflow)) : Math.max(0, count - 3);
  const memberPeek = Array.isArray(data.memberPeek) && data.memberPeek.length
    ? data.memberPeek.slice(0, 3)
    : memberIds.slice(0, 3).map((memberId, index) => ({
      id: memberId,
      title: memberTitles[index] || `第 ${index + 1} 项`,
      file: "",
      kind: "text",
    }));
  const peekLabel = count > 3 ? "3+" : String(peekCount);
  const kindSummary = String(data.kindSummary || "");
  const previewTitles = memberTitles.slice(0, 3);
  const dropOver = data.dropOver === true;
  const dropInvalid = String(data.dropInvalid || "");
  const inhale = data.inhale === true;
  const folderColor = String(data.color || "");
  const theme = data.theme === "dark" ? "dark" : "light";
  const inkWash = folderColor ? folderInkWashStyle(folderColor, theme) : null;
  const folderIcon = folderIconById(data.folderIcon);
  const colorConfirm = data.colorConfirm === true;
  const fanCards = Array.from({ length: Math.min(4, Math.max(1, count)) }, (_, index) => ({
    id: memberIds[index] || `fan-${index}`,
    title: memberTitles[index] || `第 ${index + 1} 项`,
  }));

  const expand = () => {
    if (typeof api.expandStack === "function") api.expandStack(id);
  };

  const toggleFan = (event) => {
    event.stopPropagation();
    setFanOpen((open) => !open);
  };

  useEffect(() => {
    if (!renaming) return undefined;
    doneRef.current = false;
    setDraft(title);
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => {
        if (!inputRef.current) return;
        inputRef.current.focus();
        inputRef.current.select();
      })
      : null;
    return () => {
      if (raf != null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
    };
  }, [renaming, title]);

  useEffect(() => () => {
    if (titleClickTimerRef.current) clearTimeout(titleClickTimerRef.current);
  }, []);

  const finishRename = (cancel) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (cancel) {
      if (typeof api.cancelRenameStack === "function") api.cancelRenameStack(id);
      return;
    }
    const value = inputRef.current ? inputRef.current.value : draft;
    if (typeof api.renameStack === "function") api.renameStack(id, value);
  };

  // 单击标题延迟 230ms 再进入内部；双击标题取消这次进入、改为就地改名，互不抢动作。
  const onTitleClick = (event) => {
    event.stopPropagation();
    if (event.detail > 1) return;
    if (titleClickTimerRef.current) clearTimeout(titleClickTimerRef.current);
    titleClickTimerRef.current = setTimeout(() => {
      titleClickTimerRef.current = null;
      expand();
    }, 230);
  };

  const onTitleDoubleClick = (event) => {
    event.stopPropagation();
    if (titleClickTimerRef.current) {
      clearTimeout(titleClickTimerRef.current);
      titleClickTimerRef.current = null;
    }
    if (typeof api.beginRenameStack === "function") api.beginRenameStack(id);
  };

  const enterRename = () => {
    if (typeof api.beginRenameStack === "function") api.beginRenameStack(id);
  };

  return (
    <div
      className={`stack-shell${fanOpen ? " ff-fan" : ""}`}
      data-selected={selected ? "true" : undefined}
      data-drop-over={dropOver && !dropInvalid ? "true" : undefined}
      data-drop-invalid={dropInvalid ? "true" : undefined}
      data-inhaling={inhale ? "true" : undefined}
      data-enter={data.justCreated ? "true" : undefined}
      data-renaming={renaming ? "true" : undefined}
      data-fan={fanOpen ? "true" : "false"}
      data-tinted={folderColor ? "true" : undefined}
      data-color-preview={data.colorPreview === true ? "true" : undefined}
      data-color-confirm={colorConfirm ? "true" : undefined}
      data-folder-color={folderColor || undefined}
      data-folder-icon={folderIcon.id}
      data-size-tier={sizeTier}
      data-peek-count={peekCount}
      data-peek-label={peekLabel}
      data-peek-overflow={peekOverflow}
      data-member-count={count}
    >
      <span className="stack-tab" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
          {folderIcon.paths.map((d, index) => (
            <path key={index} d={d} />
          ))}
        </svg>
      </span>
      <div className="stack-backings" aria-hidden="true">
        {BACKINGS.map((layer) => (
          <span key={layer} className="stack-backing" data-layer={layer} />
        ))}
      </div>

      {count > 0 ? (
        <div className="ff-fan-layer" aria-hidden={!fanOpen}>
          {fanCards.map((card, index) => (
            <span
              key={card.id}
              className="ff-fan-card"
              style={{ "--fan-i": index }}
              title={card.title}
            >
              <span className="ff-fan-card-kicker">预览</span>
              <span className="ff-fan-card-title">{card.title}</span>
            </span>
          ))}
        </div>
      ) : null}

      <div
        className="stack-card"
        role="button"
        tabIndex={0}
        style={inkWash || undefined}
        title={`${title}：${count} 项内容。点一下进入吸附画布；顶部圆钮可掰开预览卡片；F2 或双击标题改名`}
        onClick={(event) => {
          event.stopPropagation();
          expand();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (event.target && event.target.closest && event.target.closest(".stack-title-input")) return;
          expand();
        }}
        onKeyDown={(event) => {
          if (event.target && event.target.classList && event.target.classList.contains("stack-title-input")) return;
          if (event.key === "F2") {
            event.preventDefault();
            event.stopPropagation();
            enterRename();
            return;
          }
          if (event.key === "Delete") {
            event.preventDefault();
            event.stopPropagation();
            if (typeof api.requestDeleteFolder === "function") api.requestDeleteFolder(id);
            return;
          }
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          expand();
        }}
      >
        <span className="stack-peek" aria-hidden="true" />
        {SIDES.map((side) => (
          <Handle key={`s-${side}`} id={`s-${side}`} type="source" position={POS[side]} isConnectable />
        ))}
        {SIDES.map((side) => (
          <Handle key={`t-${side}`} id={`t-${side}`} type="target" position={POS[side]} isConnectable />
        ))}

        <div className="stack-head">
          <span className="stack-kicker">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {folderIcon.paths.map((d, index) => (
                <path key={index} d={d} />
              ))}
            </svg>
            文件夹
          </span>
          {data.locked ? <span className="stack-locked">已锁定</span> : null}
        </div>
        {peekCount > 0 ? (
          <div className="stack-peek-strip" data-peek-count={peekCount} data-peek-label={peekLabel} aria-hidden="true">
            {memberPeek.map((item, index) => (
              <PeekThumb key={item.id || index} item={item} index={index} />
            ))}
            {peekOverflow > 0 ? <span className="stack-peek-more" data-peek-more={peekOverflow}>+{peekOverflow}</span> : null}
          </div>
        ) : null}
        {renaming ? (
          <input
            ref={inputRef}
            className="stack-title-input nodrag nopan"
            type="text"
            value={draft}
            maxLength={40}
            aria-label="文件夹名称"
            placeholder="新建文件夹"
            autoFocus
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={(event) => {
              event.stopPropagation();
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              event.stopPropagation();
              composingRef.current = false;
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              // 中文输入法组词期间回车用于上屏、Esc 用于取消候选词：一律不提交、不取消改名。
              if (composingRef.current || event.nativeEvent?.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                finishRename(false);
              } else if (event.key === "Escape") {
                event.preventDefault();
                finishRename(true);
              }
            }}
            onBlur={() => finishRename(false)}
          />
        ) : (
          <div
            className="stack-title"
            title="双击就地改名；也可选中后按 F2 或右键「重命名」"
            onClick={onTitleClick}
            onDoubleClick={onTitleDoubleClick}
          >
            {title}
          </div>
        )}
        <div className="stack-summary">
          {kindSummary ? <span className="stack-kinds">{kindSummary}</span> : null}
          {previewTitles.length ? (
            <span className="stack-preview">
              {previewTitles.map((text) => `「${text}」`).join("、")}
              {count > previewTitles.length ? ` 等 ${count} 项` : ""}
            </span>
          ) : (
            <span className="stack-preview">点开看看这个文件夹里有什么</span>
          )}
        </div>
        <div className="stack-foot">
          <span className="stack-hint">
            {dropInvalid ? "这类对象不能收进文件夹" : dropOver ? "松手放入文件夹" : fanOpen ? "预览已掰开，再点圆钮收回" : "点一下进入吸附画布"}
          </span>
        </div>
        <span className="stack-badge" aria-label={`${count} 项内容`}>{count}</span>
      </div>

      <button
        type="button"
        className="ff-fan-btn nodrag nopan"
        aria-label={fanOpen ? "收回预览卡片" : "展开预览卡片"}
        aria-expanded={fanOpen}
        title={fanOpen ? "收回预览卡片" : "展开预览卡片（不进入文件夹）"}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={toggleFan}
      >
        <svg className="ff-fan-arrow" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.4 9.8 8 5.2l4.6 4.6" />
        </svg>
      </button>

      {colorConfirm ? (
        <span
          key={`color-confirm-${data.colorConfirmSeq || 0}`}
          className="ff-color-check"
          role="status"
          aria-label="已调色"
        >
          <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3.4 8.4 6.6 11.4 12.6 4.8" />
          </svg>
        </span>
      ) : null}

      {dropOver && !dropInvalid ? (
        <div className="stack-drop-tag" role="status">松手放入文件夹</div>
      ) : null}
      {dropInvalid ? (
        <div className="stack-drop-tag" data-invalid="true" role="alert">{dropInvalid}</div>
      ) : null}

      {inhale ? (
        <span
          key={`ink-${data.inhaleKey || 0}`}
          className="ff-ink-wash"
          aria-hidden="true"
          onAnimationEnd={(event) => {
            if (event.target !== event.currentTarget) return;
            if (typeof api.clearInhale === "function") api.clearInhale(id);
          }}
        />
      ) : null}
    </div>
  );
});