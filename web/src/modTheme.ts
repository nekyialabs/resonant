import { useEffect, useState } from "react";
import type { ModTheme } from "../../server/protocol";
import type { Socket, ServerMessage } from "./api";

// Mod themes: a mod sets colours with $.theme.set (a gray scale and role colours for light and
// dark). Resonant maps them onto Hearth's own variables while the person has turned it on; it is off
// by default, so a mod can't restyle Resonant unasked. The choice is saved per device.

const KEY = "clod-mod-theme";
const STYLE_ID = "clod-mod-theme";

export function readModThemePref(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

const listeners = new Set<(on: boolean) => void>();
export function setModThemePref(on: boolean) {
  try {
    if (on) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
  } catch {
    // private window: this visit only
  }
  listeners.forEach((fn) => fn(on));
}

/** The theme the session's mods set, and whether Resonant is using it. Applies it while on. */
export function useModTheme(socket: Socket, sessionId: string, live: boolean) {
  const [theme, setTheme] = useState<ModTheme | null>(null);
  const [on, setOn] = useState(readModThemePref);

  useEffect(() => {
    setTheme(null);
    return socket.on((msg: ServerMessage) => {
      if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
      if (msg.type === "snapshot") setTheme(msg.modTheme ?? null);
      else if (msg.type === "mod_theme") setTheme(msg.theme);
    });
  }, [socket, sessionId]);

  useEffect(() => {
    listeners.add(setOn);
    const onStorage = (e: StorageEvent) => (e.key === KEY || e.key === null) && setOn(readModThemePref());
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(setOn);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const shown = live ? theme : null;
  useEffect(() => {
    if (!shown || !on) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = themeCss(shown);
    document.head.querySelector(`#${STYLE_ID}`)?.remove();
    document.head.appendChild(style);
    return () => style.remove();
  }, [shown, on]);

  return { theme: shown, on, setOn: setModThemePref };
}

// Which of the mod's colours stands for each Hearth variable, per mode.
const DARK: Record<string, string[]> = {
  "--bg": ["gray-900"],
  "--bg-2": ["gray-860", "gray-850"],
  "--bg-3": ["gray-840", "gray-830"],
  "--surface": ["gray-820", "gray-800"],
  "--input": ["gray-890", "gray-900"],
  "--text": ["gray-50", "gray-100"],
  "--text-2": ["gray-200", "gray-250"],
  "--text-3": ["gray-350", "gray-400"],
  "--field-border": ["gray-600"],
  "--amber": ["role-accent-400", "role-accent-fill"],
  "--amber-bright": ["role-accent-300", "role-accent-250"],
  "--amber-dim": ["role-accent-600"],
  "--amber-text": ["role-accent-300", "role-accent-400"],
  "--on-amber": ["role-accent-on"],
  "--lavender": ["role-pro-400"],
  "--lavender-bright": ["role-pro-300", "role-pro-250"],
  "--st-failed": ["role-danger-300", "role-danger-400"],
  "--st-done": ["role-success-400"],
  "--st-working": ["role-warning-300", "role-warning-250"],
  "--st-approval": ["role-warning-250", "role-warning-300"],
  "--add": ["text-git-added", "role-success-400"],
  "--del": ["text-git-removed", "role-danger-400"],
};
const LIGHT: Record<string, string[]> = {
  "--bg": ["gray-20", "gray-10"],
  "--bg-2": ["gray-40", "gray-30"],
  "--bg-3": ["gray-60", "gray-50"],
  "--surface": ["gray-0"],
  "--input": ["gray-0"],
  "--text": ["gray-900"],
  "--text-2": ["gray-650", "gray-600"],
  "--text-3": ["gray-500", "gray-450"],
  "--field-border": ["gray-350", "gray-300"],
  "--amber": ["role-accent-600"],
  "--amber-bright": ["role-accent-700"],
  "--amber-dim": ["role-accent-450", "role-accent-400"],
  "--amber-text": ["role-accent-600"],
  "--on-amber": ["gray-0"],
  "--lavender": ["role-pro-600"],
  "--lavender-bright": ["role-pro-700"],
  "--st-failed": ["role-danger-600"],
  "--st-done": ["role-success-600"],
  "--st-working": ["role-warning-600"],
  "--st-approval": ["role-warning-600"],
  "--add": ["text-git-added", "role-success-600"],
  "--del": ["text-git-removed", "role-danger-600"],
};
// Washes and lines follow the colours they come from.
const MIXES = [
  "--amber-glow: color-mix(in srgb, var(--amber) 18%, transparent)",
  "--amber-wash: color-mix(in srgb, var(--amber) 7%, transparent)",
  "--amber-line: color-mix(in srgb, var(--amber) 18%, transparent)",
  "--lavender-wash: color-mix(in srgb, var(--lavender) 8%, transparent)",
  "--lavender-line: color-mix(in srgb, var(--lavender) 18%, transparent)",
  "--st-failed-wash: color-mix(in srgb, var(--st-failed) 8%, transparent)",
  "--st-approval-wash: color-mix(in srgb, var(--st-approval) 6%, transparent)",
  "--st-approval-line: color-mix(in srgb, var(--st-approval) 25%, transparent)",
  "--add-bg: color-mix(in srgb, var(--add) 9%, transparent)",
  "--del-bg: color-mix(in srgb, var(--del) 9%, transparent)",
  "--composer: var(--bg-3)",
];

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function vars(colors: Record<string, string>, table: Record<string, string[]>): string[] {
  const out: string[] = [];
  for (const [name, keys] of Object.entries(table)) {
    const hit = keys.map((k) => colors[k]).find((c) => typeof c === "string" && HEX.test(c));
    if (hit) out.push(`${name}: ${hit}`);
  }
  return out.length ? [...out, ...MIXES] : out;
}

/** The theme as CSS: the dark colours on :root, the light ones under data-theme="light". */
export function themeCss(theme: ModTheme): string {
  const dark = vars(theme.dark, DARK);
  const light = vars(theme.light, LIGHT);
  return [dark.length ? `:root { ${dark.join("; ")}; }` : "", light.length ? `:root[data-theme="light"] { ${light.join("; ")}; }` : ""].join("\n");
}
