// Resolve the color theme before first paint (no flash). External
// file, not inline: production CSP is script-src 'self'. Preference
// (system | light | dark) lives in localStorage; default is system.
// src/theme.ts owns switching after boot and keeps this in sync.
(function () {
  var pref = "system";
  try {
    pref = localStorage.getItem("tsumiki-theme") || "system";
  } catch (e) {
    /* storage unavailable: follow the system */
  }
  var dark =
    pref === "dark" ||
    (pref !== "light" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.background = dark ? "#0e1e2f" : "#f7f4ec";
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0e1e2f" : "#f7f4ec");
})();
