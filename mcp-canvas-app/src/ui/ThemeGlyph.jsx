/** 昼夜切换线稿：与 SailingTocEngine.js 共用同一组路径，日间指向夜间给月牙，夜间指向白昼给太阳。 */
export const THEME_GLYPH_MOON = "M15.6 12.4A6.2 6.2 0 0 1 7.6 4.4a6.2 6.2 0 1 0 8 8Z";
export const THEME_GLYPH_SUN = "M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M15.1 4.9l-1.4 1.4M6.3 13.7l-1.4 1.4";

export function ThemeGlyph({ theme, size = 14 }) {
  const dark = theme === "dark";
  return (
    <svg
      className="theme-glyph"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {dark ? (
        <>
          <circle cx="10" cy="10" r="3.4" />
          <path d={THEME_GLYPH_SUN} />
        </>
      ) : (
        <path d={THEME_GLYPH_MOON} />
      )}
    </svg>
  );
}