"use client";

import { useEffect, useState } from "react";

// Tema terang/gelap dan ukuran font: disimpan di localStorage dan dipasang
// sebagai atribut <html data-theme / data-font>. Skrip di app/layout.tsx
// memasangnya sebelum render pertama supaya tidak berkedip.

export type Theme = "dark" | "light";
export const FONT_SIZES = ["s", "m", "l", "xl"] as const;
export type FontSize = (typeof FONT_SIZES)[number];
const FONT_LABEL: Record<FontSize, string> = { s: "Kecil", m: "Normal", l: "Besar", xl: "Sangat besar" };

export const THEME_KEY = "chat-theme";
export const FONT_KEY = "chat-font";

function apply(name: "theme" | "font", value: string, key: string) {
  document.documentElement.dataset[name] = value;
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export function DisplayControls() {
  const [theme, setTheme] = useState<Theme>("dark");
  const [font, setFont] = useState<FontSize>("m");

  useEffect(() => {
    const d = document.documentElement.dataset;
    if (d.theme === "light") setTheme("light");
    if (FONT_SIZES.includes(d.font as FontSize)) setFont(d.font as FontSize);
  }, []);

  const idx = FONT_SIZES.indexOf(font);
  function changeFont(next: FontSize) {
    setFont(next);
    apply("font", next, FONT_KEY);
  }
  function toggleTheme() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    apply("theme", next, THEME_KEY);
  }

  return (
    <div className="display-ctl">
      <div className="font-ctl" role="group" aria-label="Ukuran font">
        <button
          type="button"
          onClick={() => changeFont(FONT_SIZES[idx - 1])}
          disabled={idx <= 0}
          title="Perkecil font"
          aria-label="Perkecil font"
        >
          A−
        </button>
        <span className="font-label" title="Ukuran font">
          {FONT_LABEL[font]}
        </span>
        <button
          type="button"
          onClick={() => changeFont(FONT_SIZES[idx + 1])}
          disabled={idx >= FONT_SIZES.length - 1}
          title="Perbesar font"
          aria-label="Perbesar font"
        >
          A+
        </button>
      </div>
      <button
        type="button"
        className="theme-btn"
        onClick={toggleTheme}
        title={theme === "dark" ? "Ganti ke tema terang" : "Ganti ke tema gelap"}
        aria-label={theme === "dark" ? "Ganti ke tema terang" : "Ganti ke tema gelap"}
      >
        {theme === "dark" ? "☀️" : "🌙"}
      </button>
    </div>
  );
}
