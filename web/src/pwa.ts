import { useEffect, useState } from "react";

// Installing Clod as an app, and push notifications for this device.
// The service worker is web/public/sw.js; the server side is server/push.ts.

const nav = navigator as Navigator & { standalone?: boolean };

/** Opened from the home screen or as an installed app, not in a browser tab. */
export const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;

/** iPhone and iPad, including iPads that say they are Macs. */
export const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// --- Service worker -------------------------------------------------------------------

export function registerServiceWorker() {
  // The dev server rebuilds files under the same names, which a cache would hide.
  if (import.meta.env.DEV || !("serviceWorker" in navigator) || !window.isSecureContext) return;
  const register = () => navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("Service worker:", err));
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

/** A notification was tapped while Clod was already open: show that session. */
export function onOpenSession(fn: (sessionId: string, machine?: string) => void) {
  if (!("serviceWorker" in navigator)) return () => {};
  const handler = (e: MessageEvent) => {
    if (e.data?.type !== "open-session" || typeof e.data.sessionId !== "string" || !e.data.sessionId) return;
    fn(e.data.sessionId, typeof e.data.machine === "string" && e.data.machine ? e.data.machine : undefined);
  };
  navigator.serviceWorker.addEventListener("message", handler);
  return () => navigator.serviceWorker.removeEventListener("message", handler);
}

// --- Install --------------------------------------------------------------------------

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let installEvent: InstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
const changed = () => installListeners.forEach((fn) => fn());

window.addEventListener("beforeinstallprompt", (e) => {
  // Keep it for the "Install Clod" button instead of the browser's own banner.
  e.preventDefault();
  installEvent = e as InstallPromptEvent;
  changed();
});
window.addEventListener("appinstalled", () => {
  installEvent = null;
  changed();
});

export type InstallState =
  /** The browser can install it with one tap. */
  | "ready"
  /** iPhone or iPad in Safari: Share, then Add to Home Screen. */
  | "ios"
  | "installed"
  /** This browser doesn't offer it (or already did and was told no). */
  | "unavailable";

export function installState(): InstallState {
  if (isStandalone()) return "installed";
  if (installEvent) return "ready";
  if (isIOS) return "ios";
  return "unavailable";
}

export async function promptInstall(): Promise<boolean> {
  const e = installEvent;
  if (!e) return false;
  installEvent = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  changed();
  return outcome === "accepted";
}

export function useInstallState(): InstallState {
  const [state, setState] = useState(installState);
  useEffect(() => {
    const fn = () => setState(installState());
    installListeners.add(fn);
    const media = window.matchMedia("(display-mode: standalone)");
    media.addEventListener("change", fn);
    return () => {
      installListeners.delete(fn);
      media.removeEventListener("change", fn);
    };
  }, []);
  return state;
}

// --- Push notifications ---------------------------------------------------------------

export type PushState =
  | "checking"
  | "on"
  | "off"
  /** The person said no in the browser's prompt; only the browser's site settings can undo it. */
  | "blocked"
  /** iPhone and iPad only allow it once Clod is on the home screen. */
  | "needs-install"
  /** Plain http on another device: browsers only allow it over https (the Tailscale address). */
  | "insecure"
  | "unsupported";

const pushListeners = new Set<(s: PushState) => void>();
let pushState: PushState = "checking";
function setPushState(s: PushState) {
  pushState = s;
  pushListeners.forEach((fn) => fn(s));
}

function supported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

async function registration() {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

export async function refreshPushState(): Promise<PushState> {
  let s: PushState;
  if (!window.isSecureContext) s = "insecure";
  else if (isIOS && !isStandalone()) s = "needs-install";
  else if (!supported()) s = "unsupported";
  else if (Notification.permission === "denied") s = "blocked";
  else {
    const reg = await registration();
    const sub = await reg?.pushManager.getSubscription();
    s = sub && Notification.permission === "granted" ? "on" : "off";
  }
  setPushState(s);
  return s;
}

function keyBytes(base64: string) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  return data;
}

/** Asks the browser, then signs this device up with the server. Must run from a tap or click. */
export async function enablePush(): Promise<PushState> {
  const now = await refreshPushState();
  if (now !== "off") return now;
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return refreshPushState();
  const reg = (await registration()) ?? (await navigator.serviceWorker.register("/sw.js"));
  await navigator.serviceWorker.ready;
  const { publicKey } = await fetch("/api/push/key").then((r) => {
    if (!r.ok) throw new Error("Couldn't reach Clod to sign up for notifications.");
    return r.json();
  });
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key can't be used; replace it.
  if (sub && sub.options.applicationServerKey) {
    const old = new Uint8Array(sub.options.applicationServerKey);
    const want = keyBytes(publicKey);
    if (old.length !== want.length || old.some((b, i) => b !== want[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  // Settings this device had before (kept by the server), or the defaults in this time zone.
  await post("/api/push/subscribe", { subscription: sub.toJSON() });
  const prefs = await getPushPrefs().catch(() => null);
  if (prefs && prefs.timeZone !== localZone()) await savePushPrefs({ ...prefs, timeZone: localZone() }).catch(() => {});
  return refreshPushState();
}

export async function disablePush(): Promise<PushState> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await post("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
  return refreshPushState();
}

export async function testPush(): Promise<void> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) throw new Error("Turn notifications on first.");
  await post("/api/push/test", { endpoint: sub.endpoint });
}

export function usePushState(): PushState {
  const [state, setState] = useState(pushState);
  useEffect(() => {
    pushListeners.add(setState);
    if (pushState === "checking") void refreshPushState();
    // Permission can change in the browser's settings while Clod is open.
    const onVisible = () => document.visibilityState === "visible" && void refreshPushState();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      pushListeners.delete(setState);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return state;
}

/** One sentence for each state, for the notifications card and the palette. */
export const PUSH_HINT: Record<PushState, string> = {
  checking: "Checking…",
  on: "This device gets a notification when Claude needs approval or finishes.",
  off: "Get a notification on this device when Claude needs approval or finishes, even with Clod closed.",
  blocked: "Notifications are blocked for Clod in this browser. Allow them in the site settings (the icon left of the address), then come back.",
  "needs-install": "On iPhone and iPad, add Clod to your Home Screen first (Share, then Add to Home Screen), then open it from there.",
  insecure: "Browsers only allow notifications over https. Open Clod at its Tailscale https address.",
  unsupported: "This browser can't show notifications from Clod.",
};

// --- What this device is told about --------------------------------------------------

export interface PushPrefs {
  approval: boolean;
  done: boolean;
  failed: boolean;
  quiet: { on: boolean; from: string; to: string };
  timeZone: string;
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

async function endpoint() {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) throw new Error("Turn notifications on first.");
  return sub.endpoint;
}

export async function getPushPrefs(): Promise<PushPrefs> {
  const res = await fetch(`/api/push/prefs?${new URLSearchParams({ endpoint: await endpoint() })}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Couldn't load the settings.");
  return data.prefs;
}

export async function savePushPrefs(prefs: PushPrefs): Promise<PushPrefs> {
  const data = await post("/api/push/prefs", { endpoint: await endpoint(), prefs: { ...prefs, timeZone: localZone() } });
  return (data as { prefs: PushPrefs }).prefs;
}

// --- App icon badge -------------------------------------------------------------------

const nb = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** The number on the installed app's icon: sessions waiting for an approval. */
export function setBadge(n: number) {
  if (!nb.setAppBadge) return;
  (n > 0 ? nb.setAppBadge(n) : nb.clearAppBadge!()).catch(() => {});
}

// --- Every device that gets notifications (Settings › Notifications) -------------------

export interface PushDevice {
  id: string;
  name: string;
  device: string;
  browser: string | null;
  addedAt: number;
  lastSentAt: number | null;
  prefs: PushPrefs;
  /** This browser. */
  current: boolean;
}

/** This browser's endpoint, if it's signed up, so the server can mark it. */
async function myEndpoint(): Promise<string> {
  try {
    return (await (await registration())?.pushManager.getSubscription())?.endpoint ?? "";
  } catch {
    return "";
  }
}

async function devicesFrom(res: Response): Promise<PushDevice[]> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  return (data as { devices: PushDevice[] }).devices;
}

export async function listPushDevices(): Promise<PushDevice[]> {
  const mine = await myEndpoint();
  return devicesFrom(await fetch(`/api/push/devices${mine ? `?${new URLSearchParams({ endpoint: mine })}` : ""}`));
}

export async function renamePushDevice(id: string, name: string): Promise<PushDevice[]> {
  const data = await post(`/api/push/devices/${encodeURIComponent(id)}`, { name, endpoint: await myEndpoint() });
  return (data as { devices: PushDevice[] }).devices;
}

export async function testPushDevice(id: string): Promise<void> {
  await post(`/api/push/devices/${encodeURIComponent(id)}/test`, {});
}

/** Stop notifications to a device. For this browser, it also unsubscribes here. */
export async function removePushDevice(device: PushDevice): Promise<PushDevice[]> {
  if (device.current) await disablePush();
  const mine = await myEndpoint();
  return devicesFrom(await fetch(`/api/push/devices/${encodeURIComponent(device.id)}${mine ? `?${new URLSearchParams({ endpoint: mine })}` : ""}`, { method: "DELETE" }));
}
