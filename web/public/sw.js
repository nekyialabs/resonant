// Clod's service worker: keeps the built files on the device so the page opens fast on a
// phone, and shows notifications pushed by the server (see server/push.ts).
//
// Built files under /assets have a content hash in their name, so they never change: they
// come from the cache first. The page itself always tries the network first, so a new
// build shows up on the next open, and falls back to the copy here when the server can't
// be reached. Nothing under /api or /ws is ever cached.

const SHELL = "clod-shell-v1";
const ASSETS = "clod-assets-v1";
const MAX_ASSETS = 120;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.add(new Request("/", { cache: "reload" })))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== SHELL && key !== ASSETS) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws") return;

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put("/", copy));
          }
          return res;
        } catch {
          return (await caches.match("/", { cacheName: SHELL })) || Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSETS);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) {
          await cache.put(req, res.clone());
          trim(cache);
        }
        return res;
      })(),
    );
  }
});

/** Old builds leave files behind; keep the newest few. */
async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ASSETS))) await cache.delete(key);
}

// Notifications ------------------------------------------------------------------------

const appleWebKit = /iPhone|iPad|Macintosh/.test(self.navigator.userAgent) && !/Chrome|Android/.test(self.navigator.userAgent);

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Clod", body: event.data ? event.data.text() : "" };
  }
  const sessionId = data.sessionId || "";
  const tag = sessionId ? `clod-${sessionId}` : "clod";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // This device already has the session on screen: the page shows it, so stay quiet.
      const looking = Boolean(sessionId) && windows.some((w) => w.visibilityState === "visible" && w.focused && new URL(w.url).hash === `#${sessionId}`);
      if (looking && !appleWebKit) return;
      await self.registration.showNotification(data.title || "Clod", {
        body: data.body || "",
        tag,
        // A new approval should buzz again even if an older one from the same session is showing.
        renotify: data.kind === "approval",
        silent: looking,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        data: { sessionId },
      });
      // Safari stops push for sites that receive one without showing anything, so on Apple
      // devices show it and take it straight down again.
      if (looking) for (const n of await self.registration.getNotifications({ tag })) n.close();
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const sessionId = (event.notification.data && event.notification.data.sessionId) || "";
  const target = sessionId ? `/#${sessionId}` : "/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = windows[0];
      if (win) {
        await win.focus();
        win.postMessage({ type: "open-session", sessionId });
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

// The browser replaced the subscription (keys expire on some platforms): sign the new one up.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch("/api/push/key");
      if (!res.ok) return;
      const { publicKey } = await res.json();
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
    })().catch(() => {}),
  );
});

function urlBase64ToUint8Array(base64) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
