import { memo } from "react";

/**
 * 临时文件摞（Stack）：多份 PDF / 文件位置重叠时自然叠成一摞。
 * 纯只读视图：封面在最上层，底层最多露 2 层错位边，右上角标写份数。
 * 点击只交给画布切换选中态——绝不进入内部视图，不写归属字段，不落文件夹标题与染色。
 */
export const FileStackNode = memo(function FileStackNode({ data, selected }) {
  const files = Array.isArray(data?.files) ? data.files.filter(Boolean) : [];
  const count = Math.max(files.length, Number(data?.count) || 0);
  const cover = files[0] || { name: data?.title || "未命名文件" };
  const coverName = String(cover.name || data?.title || "未命名文件");
  const edgeCount = Math.min(2, Math.max(0, count - 1));
  const restNames = files.slice(1, 4).map((item) => String(item.name || "")).filter(Boolean);

  return (
    <div
      className="pile-node"
      data-selected={selected ? "true" : undefined}
      data-count={count}
      role="group"
      aria-label={`临时文件摞：${count} 份文件，点击只选中，不进入内部`}
    >
      {edgeCount >= 2 ? <span className="pile-edge" data-layer="2" aria-hidden="true" /> : null}
      {edgeCount >= 1 ? <span className="pile-edge" data-layer="1" aria-hidden="true" /> : null}
      <div className="pile-cover">
        <span className="pile-kind">临时文件摞 · 未收进文件夹</span>
        <strong className="pile-title" title={coverName}>{coverName}</strong>
        <span className="pile-desc">
          {restNames.length
            ? `${restNames.join("、")}${count > restNames.length + 1 ? ` 等 ${count} 份` : ""}`
            : "整摞可拖动，点击只选中"}
        </span>
      </div>
      <span className="pile-badge" aria-label={`共 ${count} 份文件`}>{count}</span>
    </div>
  );
});