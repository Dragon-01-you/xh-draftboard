import { useState } from "react";

/** 文件与目录小面板：新建 / 切换 / 导出 / 打开本地文件夹。 */
export function FileMenu({ canvases, currentPath, onCreate, onSwitch, onExport, onOpenExport, onOpenFolder, onClose, live }) {
  const [name, setName] = useState("");

  const submit = () => {
    const value = name.trim();
    if (!value) return;
    setName("");
    onCreate(value);
  };

  return (
    <div className="panel file-menu" role="dialog" aria-label="工作区文件">
      <div className="panel-head">
        <span>工作区文件</span>
        <button type="button" className="icon-btn" aria-label="收起" title="收起" onClick={onClose}>×</button>
      </div>

      <div className="panel-section">
        <div className="panel-title">画布</div>
        <ul className="canvas-list">
          {(canvases || []).map((item) => (
            <li key={item.path}>
              <button
                type="button"
                data-current={item.path === currentPath ? "true" : "false"}
                title={item.path}
                onClick={() => onSwitch(item.path)}
              >
                {item.path}
              </button>
            </li>
          ))}
          {!(canvases || []).length ? <li className="empty-note">还没有画布，先在下面建一张。</li> : null}
        </ul>
      </div>

      <div className="panel-section">
        <div className="panel-title">新建空白画布</div>
        <div className="menu-row">
          <input
            className="param-input"
            value={name}
            placeholder="如 今晚这一张.canvas"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") submit(); }}
          />
          <button type="button" className="text-btn primary" onClick={submit} disabled={!live}>新建</button>
        </div>
      </div>

      <div className="panel-actions">
        <button type="button" className="text-btn" onClick={onExport} disabled={!live}>导出 .canvas</button>
        <button type="button" className="text-btn" onClick={onOpenExport} disabled={!live}>导出与备份（Markdown / 备份）</button>
        <button type="button" className="text-btn" onClick={onOpenFolder} disabled={!live}>打开本地文件夹</button>
      </div>
      {!live ? <p className="empty-note" style={{ marginTop: 8 }}>独立预览：文件操作要等接上宿主。</p> : null}
    </div>
  );
}
