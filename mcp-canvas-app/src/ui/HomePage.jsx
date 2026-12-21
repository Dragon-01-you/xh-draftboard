import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isConflictCopyPath } from "../core/conflict-policy.js";
import { copyOf } from "./home-copy.js";
import { demoOverview } from "./home-demo.js";
import { readProfile, writeProfile } from "./home-profile.js";
import { XhMark, ChannelRow, DefaultGreetInk } from "./HomeMarks.jsx";
import { FolderCard, NewTopicSlot, SkillSlab } from "./FolderCards.jsx";
import { SignatureModal } from "./SignatureModal.jsx";
import { SailingToc } from "./guide/SailingToc.tsx";
import { themeToggleLabel } from "./labels.js";
import { ThemeGlyph } from "./ThemeGlyph.jsx";

/** 每页固定 6 个槽位：3 列 × 2 行，超过就翻页，绝不长纵向滚动条。 */
const PER_PAGE = 6;

function pad(value) {
  return String(Math.max(0, Number(value) || 0)).padStart(2, "0");
}

export function HomePage({
  bridge,
  live,
  theme,
  onToggleTheme,
  lang,
  onLang,
  onOpenLibrary,
  onCreateFolder,
  onCreateCanvas,
}) {
  const copy = copyOf(lang);
  const themeToggleText = themeToggleLabel(theme, lang);

  const [overview, setOverview] = useState(() => demoOverview());
  const [query, setQuery] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [profile, setProfile] = useState(() => readProfile());
  const [showSign, setShowSign] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [openSkill, setOpenSkill] = useState("");
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState("");
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [canvasDraft, setCanvasDraft] = useState("");
  const [canvasBusy, setCanvasBusy] = useState(false);

  const searchRef = useRef(null);
  const flashTimer = useRef(null);

  function flashIt(message) {
    setFlash(String(message || ""));
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(""), 2600);
  }

  useEffect(() => () => clearTimeout(flashTimer.current), []);

  const loadOverview = useCallback(async () => {
    if (!live) {
      setOverview(demoOverview());
      return;
    }
    try {
      const result = await bridge.listWorkspaceOverview();
      if (result && Array.isArray(result.folders)) {
        // 玄关清单默认过滤冲突副本（*.conflict-*.canvas 与 *.conflict.canvas），不把副本当成新卡展示。
        const folders = result.folders
          .map((folder) => {
            const items = Array.isArray(folder.items)
              ? folder.items.filter((item) => item && !isConflictCopyPath(item.path))
              : [];
            return {
              ...folder,
              items,
              sealedCount: items.filter((item) => item.sealed === true).length,
              activeCount: items.filter((item) => !item.sealed).length,
            };
          })
          .filter((folder) => folder.items.length > 0);
        setOverview({
          folders,
          skills: Array.isArray(result.skills) ? result.skills : [],
          vaultDir: result.vaultDir || "",
        });
      }
    } catch (err) {
      flashIt(`读取工作区总览失败：${err && err.message ? err.message : err}`);
    }
  }, [bridge, live]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // 导览浮层打开时，Esc 从任意焦点位置都能顺滑退回玄关（引擎内也有一份同样的按键处理）。
  useEffect(() => {
    if (!showGuide) return undefined;
    const onGuideKey = (event) => {
      if (event.key === "Escape") setShowGuide(false);
    };
    window.addEventListener("keydown", onGuideKey);
    return () => window.removeEventListener("keydown", onGuideKey);
  }, [showGuide]);

  // ⌘K / Ctrl+K 聚焦检索：老的画布快捷键不受影响，这里只管检索框。
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (!searchRef.current) return;
      event.preventDefault();
      searchRef.current.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const trimmed = query.trim().toLowerCase();

  const folders = useMemo(() => {
    const list = Array.isArray(overview.folders) ? overview.folders : [];
    if (!trimmed) return list;
    return list.filter((folder) => {
      if (String(folder.title || "").toLowerCase().includes(trimmed)) return true;
      return (folder.items || []).some((item) => String(item.title || "").toLowerCase().includes(trimmed));
    });
  }, [overview.folders, trimmed]);

  const skills = useMemo(() => {
    const list = Array.isArray(overview.skills) ? overview.skills : [];
    if (!trimmed) return list;
    return list.filter((skill) => (
      String(skill.name || "").toLowerCase().includes(trimmed)
      || String(skill.summary || "").toLowerCase().includes(trimmed)
      || String(skill.path || "").toLowerCase().includes(trimmed)
    ));
  }, [overview.skills, trimmed]);

  // 槽位顺序：主题匣 → 黑砚台 SKILL 匣 → 新建虚线槽（检索时收起新建槽）。
  const slots = useMemo(() => {
    const list = folders.map((folder) => ({ kind: "folder", folder }));
    list.push({ kind: "skill" });
    if (!trimmed) list.push({ kind: "new" });
    return list;
  }, [folders, trimmed]);

  const pageCount = Math.max(1, Math.ceil(slots.length / PER_PAGE));

  useEffect(() => {
    setPageIndex((current) => Math.min(current, pageCount - 1));
  }, [pageCount]);

  const pageSlots = slots.slice(pageIndex * PER_PAGE, pageIndex * PER_PAGE + PER_PAGE);
  const empties = Math.max(0, PER_PAGE - pageSlots.length);

  const inkPaths = (profile && profile.paths) || [];
  const ownerName = (profile && profile.name) || copy.defaultName;

  function submitProfile(next) {
    const saved = writeProfile({
      name: next.skipped ? (profile && profile.name) || copy.defaultName : next.name || (profile && profile.name) || copy.defaultName,
      paths: next.skipped ? ((profile && profile.paths) || []) : next.paths,
    });
    setProfile(saved);
    setShowSign(false);
  }

  async function submitNewFolder(raw) {
    const name = String(raw || "").replace(/\s+/g, " ").trim();
    if (!name) {
      flashIt(copy.newFolderPlaceholder);
      return;
    }
    setBusy(true);
    try {
      await onCreateFolder(name);
      setCreating(false);
      setDraft("");
    } catch (err) {
      flashIt(`建匣失败：${err && err.message ? err.message : err}`);
    } finally {
      setBusy(false);
    }
  }

  function openSkillItem(skill) {
    setOpenSkill((current) => (current === (skill.id || skill.path) ? "" : (skill.id || skill.path)));
  }

  /** 顶栏直接开画布：名字当题目，落一张单问题卡画布并直达第 3 页。 */
  async function submitCanvas() {
    const name = String(canvasDraft || "").replace(/\s+/g, " ").trim();
    if (!name) {
      flashIt(copy.newCanvasPlaceholder);
      return;
    }
    setCanvasBusy(true);
    try {
      await onCreateCanvas(name);
      setCanvasOpen(false);
      setCanvasDraft("");
    } catch (err) {
      flashIt(`开画布失败：${err && err.message ? err.message : err}`);
    } finally {
      setCanvasBusy(false);
    }
  }

  return (
    <div className="home" role="main">
      <div className="stage-grain home-grain" aria-hidden="true" />

      <header className="home-topbar">
        <div className="home-brand">
          <span className="brand-name">{copy.brand}</span>
          <span className="brand-sub">{copy.brandSub}</span>
        </div>
        <div className="home-tools">
          <span className="home-counts">
            {pad(folders.length)} {copy.foldersUnit} · {pad(skills.length)} {copy.skillsUnit}
          </span>
          <span className="divider" aria-hidden="true" />
          <button
            type="button"
            className="text-btn primary"
            title={copy.newCanvasHint}
            aria-expanded={canvasOpen}
            onClick={() => {
              setCanvasOpen((open) => !open);
              setCanvasDraft("");
            }}
          >
            {copy.newCanvas}
          </button>
          <button
            type="button"
            className="text-btn"
            title={lang === "en" ? "切回中文" : "Switch to English"}
            onClick={() => onLang(lang === "en" ? "zh" : "en")}
          >
            {copy.lang}
          </button>
          <button
            type="button"
            className="text-btn theme-toggle-btn"
            data-theme={theme}
            title={themeToggleText}
            aria-label={themeToggleText}
            onClick={onToggleTheme}
          >
            <ThemeGlyph theme={theme} />
            <span>{themeToggleText}</span>
          </button>
        </div>
      </header>

      {canvasOpen ? (
        <div className="panel home-prompt" role="dialog" aria-label={copy.newCanvas}>
          <div className="panel-head">
            <span>{copy.newCanvas}</span>
            <button type="button" className="icon-btn" title={copy.panelClose} aria-label={copy.panelClose} onClick={() => setCanvasOpen(false)}>×</button>
          </div>
          <p className="home-prompt-note">{copy.newCanvasHint}</p>
          <div className="home-prompt-row">
            <input
              className="home-prompt-input"
              value={canvasDraft}
              placeholder={copy.newCanvasPlaceholder}
              aria-label={copy.newCanvas}
              spellCheck={false}
              autoFocus
              onChange={(event) => setCanvasDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submitCanvas();
                }
                if (event.key === "Escape") setCanvasOpen(false);
              }}
            />
            <button type="button" className="text-btn primary" disabled={canvasBusy} onClick={submitCanvas}>
              {canvasBusy ? copy.newCanvasBusy : copy.newCanvasConfirm}
            </button>
          </div>
        </div>
      ) : null}

      <div className="home-split">
        <section className="home-left">
          <div className="home-left-main">
            <div className="greet-wrap">
              <h1 className="greet">
                {inkPaths.length ? (
                  <>
                    <span className="greet-hi">{copy.hi}</span>
                    <svg
                      className="greet-ink"
                      viewBox="0 0 600 200"
                      preserveAspectRatio="xMinYMid meet"
                      role="img"
                      aria-label={ownerName}
                    >
                      {inkPaths.map((d, index) => <path key={index} d={d} />)}
                    </svg>
                  </>
                ) : ownerName === "芯火" ? (
                  <DefaultGreetInk />
                ) : (
                  <>
                    <span className="greet-hi">{copy.hi}</span>
                    <span className="greet-name">{ownerName}</span>
                  </>
                )}
                <span className="seal" aria-hidden="true">芯</span>
              </h1>
              <button
                type="button"
                className="resign"
                title={profile ? copy.resignHint : copy.signPending}
                onClick={() => setShowSign(true)}
              >
                {copy.resign}
              </button>
              {profile ? null : <span className="resign-note">{copy.signPending}</span>}
            </div>

            <p className="home-sub">{copy.sub1}</p>
            <p className="home-sub is-quiet">{copy.sub2}</p>
            <button type="button" className="guide-link" onClick={() => setShowGuide((open) => !open)}>
              {copy.guide}
            </button>
          </div>

          <div className="home-left-foot">
            <div className="home-sign">
              <span className="sign-dash" aria-hidden="true">——</span>
              <XhMark size={16} />
            </div>
            <ChannelRow />
          </div>
        </section>

        <section className="home-right">
          <div className="search-row">
            <input
              ref={searchRef}
              className="search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={copy.search}
              aria-label={copy.searchShort}
              spellCheck={false}
            />
            {query ? (
              <button type="button" className="search-clear" title={copy.cancel} onClick={() => setQuery("")}>×</button>
            ) : null}
          </div>

          <div className="folder-grid">
            {pageSlots.map((slot, index) => {
              if (slot.kind === "folder") {
                return (
                  <FolderCard
                    key={slot.folder.folderId || slot.folder.title}
                    folder={slot.folder}
                    copy={copy}
                    onOpen={(picked) => onOpenLibrary(picked, pageIndex * PER_PAGE + index + 1)}
                  />
                );
              }
              if (slot.kind === "skill") {
                return (
                  <SkillSlab
                    key="skill-slab"
                    copy={copy}
                    count={skills.length}
                    onOpen={() => setShowSkills(true)}
                  />
                );
              }
              return (
                <NewTopicSlot
                  key="new-slot"
                  copy={copy}
                  creating={creating}
                  draft={draft}
                  busy={busy}
                  onStart={() => { setCreating(true); setDraft(""); }}
                  onDraft={setDraft}
                  onSubmit={submitNewFolder}
                  onCancel={() => { setCreating(false); setDraft(""); }}
                />
              );
            })}
            {Array.from({ length: empties }).map((_, index) => (
              <div key={`slot-empty-${index}`} className="slot-empty" aria-hidden="true" />
            ))}
          </div>

          {pageCount > 1 ? (
            <div className="pager" role="group" aria-label="主题匣翻页">
              <button
                type="button"
                className="pager-btn"
                disabled={pageIndex === 0}
                aria-label={copy.pagePrev}
                title={copy.pagePrev}
                onClick={() => setPageIndex((current) => Math.max(0, current - 1))}
              >
                ←
              </button>
              <div className="pager-dots">
                {Array.from({ length: pageCount }).map((_, index) => (
                  <button
                    key={`dot-${index}`}
                    type="button"
                    className="pager-dot"
                    data-on={index === pageIndex ? "true" : "false"}
                    aria-label={`${index + 1} / ${pageCount}`}
                    onClick={() => setPageIndex(index)}
                  />
                ))}
              </div>
              <span className="pager-count">{pageIndex + 1} / {pageCount}</span>
              <button
                type="button"
                className="pager-btn"
                disabled={pageIndex >= pageCount - 1}
                aria-label={copy.pageNext}
                title={copy.pageNext}
                onClick={() => setPageIndex((current) => Math.min(pageCount - 1, current + 1))}
              >
                →
              </button>
            </div>
          ) : null}

          {trimmed && !folders.length && !skills.length ? (
            <p className="home-empty">{copy.libraryEmpty}</p>
          ) : null}
        </section>
      </div>

      {showGuide ? (
        <div className="guide-overlay" role="dialog" aria-modal="true" aria-label={copy.guideTitle}>
          <SailingToc mode="guide" options={{ height: "100%" }} onClose={() => setShowGuide(false)} />
        </div>
      ) : null}

      {showSkills ? (
        <>
          <div className="drawer-scrim" onClick={() => setShowSkills(false)} aria-hidden="true" />
          <aside className="skill-drawer" role="dialog" aria-label={copy.skillDrawerTitle}>
            <div className="panel-head">
              <span>{copy.skillDrawerTitle}</span>
              <button type="button" className="icon-btn" title={copy.skillClose} onClick={() => setShowSkills(false)}>×</button>
            </div>
            <p className="drawer-lead">{copy.skillDrawerLead}</p>
            {skills.length ? (
              <ul className="skill-list">
                {skills.map((skill) => {
                  const key = skill.id || skill.path;
                  const expanded = openSkill === key;
                  return (
                    <li key={key} className="skill-item">
                      <button type="button" className="skill-row" data-open={expanded ? "true" : "false"} onClick={() => openSkillItem(skill)}>
                        <span className="skill-kind">{skill.kind === "layout" ? copy.skillKindLayout : copy.skillKindSkill}</span>
                        <span className="skill-name">{skill.name}</span>
                        <span className="skill-path">{skill.path}</span>
                      </button>
                      {expanded ? (
                        <div className="skill-body">
                          <p>{skill.summary}</p>
                          <div className="skill-acts">
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => { setShowSkills(false); submitNewFolder(`${skill.name}`); }}
                            >
                              {copy.skillUse}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="empty-note">{copy.skillEmpty}</p>
            )}
          </aside>
        </>
      ) : null}

      <SignatureModal
        open={showSign}
        copy={copy}
        initialName={(profile && profile.name) || ""}
        onConfirm={submitProfile}
        onClose={() => setShowSign(false)}
      />

      {flash ? <div className="home-toast">{flash}</div> : null}
    </div>
  );
}
