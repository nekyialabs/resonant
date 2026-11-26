// Dark / Light / System. The choice is saved per device; index.html applies it before paint.

export type ThemePref = "system" | "light" | "dark";
const KEY = "clod-theme";
const media = window.matchMedia("(prefers-color-scheme: light)");

export function readTheme(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function apply(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && !media.matches);
  const root = document.documentElement;
  // Switch in one frame, without every colour fading across.
  root.classList.add("no-transitions");
  root.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0c0b09" : "#f6f1e9");
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("no-transitions")));
}

export function setTheme(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    // private window: this visit only
  }
  apply(pref);
}

// Follow the device when the choice is System.
media.addEventListener("change", () => {
  if (readTheme() === "system") apply("system");
});

// Another tab changed the choice: follow it here too.
const listeners = new Set<(pref: ThemePref) => void>();
window.addEventListener("storage", (e) => {
  if (e.key !== KEY && e.key !== null) return;
  const pref = readTheme();
  apply(pref);
  listeners.forEach((fn) => fn(pref));
});

export function onThemeChange(fn: (pref: ThemePref) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
