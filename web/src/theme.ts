// Theme preference: system (default) | light | dark, remembered in
// localStorage. /theme-init.js resolves it onto <html data-theme>
// before first paint; this module handles runtime switching and
// follows OS changes while the preference is "system".

export type ThemePref = "system" | "light" | "dark";

const KEY = "tsumiki-theme";
const BG = { light: "#f7f4ec", dark: "#0e1e2f" } as const;

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function resolved(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function apply(pref: ThemePref) {
  const mode = resolved(pref);
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.background = BG[mode];
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", BG[mode]);
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* storage unavailable: apply for this session only */
  }
  apply(pref);
}

let initialized = false;
export function initTheme() {
  if (initialized) return;
  initialized = true;
  apply(themePref());
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => {
      if (themePref() === "system") apply("system");
    });
  // Another tab switching theme applies here too.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) apply(themePref());
  });
}
