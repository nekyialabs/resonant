// Resonant's service worker: keeps the built files on the device so the page opens fast on a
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
    data = { title: "Resonant", body: event.data ? event.data.text() : "" };
  }
  const sessionId = data.sessionId || "";
  const machine = data.machine || "";
  const tag = sessionId ? `clod-${sessionId}` : "clod";
  // Sessions on a paired machine live at #<machine>/<sessionId>.
  const hash = sessionId ? `#${machine ? `${machine}/` : ""}${sessionId}` : "";
  event.waitUntil(
    (async () => {
      await badge(data.needsYou);

      // An approval was answered somewhere else: take its notification down. The server only
      // sends this to devices that are not Apple ones, and only for approvals it pushed.
      if (data.kind === "resolved") {
        for (const n of await self.registration.getNotifications({ tag })) {
          if (n.data && n.data.requestId === data.requestId) n.close();
        }
        return;
      }

      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // This device already has the session on screen: the page shows it, so stay quiet.
      const looking = Boolean(sessionId) && windows.some((w) => w.visibilityState === "visible" && w.focused && new URL(w.url).hash === hash);
      if (looking && !appleWebKit) return;
      const approval = data.kind === "approval" && Boolean(data.requestId);
      // A question from Claude needs its card: tapping opens it, with no Allow or Deny here.
      const canAnswer = approval && !data.question && !machine && !appleWebKit;
      await self.registration.showNotification(data.title || "Resonant", {
        body: data.body || "",
        tag,
        // A new approval should buzz again even if an older one from the same session is showing.
        renotify: approval && !data.silent,
        // Quiet hours, or already on screen: no sound or vibration.
        silent: looking || Boolean(data.silent),
        // An approval stays up until it is answered (on desktops that honour this).
        requireInteraction: approval,
        // Android and desktop browsers show these as buttons. iPhone ignores them; tapping opens Resonant.
        actions: canAnswer
          ? [
              { action: "allow", title: "Allow" },
              { action: "deny", title: "Deny" },
            ]
          : [],
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        data: { sessionId, machine, requestId: data.requestId || null },
      });
      // Safari stops push for sites that receive one without showing anything, so on Apple
      // devices show it and take it straight down again.
      if (looking) for (const n of await self.registration.getNotifications({ tag })) n.close();
    })(),
  );
});

/** The number on the app icon: sessions waiting for an approval. */
async function badge(n) {
  if (typeof n !== "number" || !("setAppBadge" in self.navigator)) return;
  try {
    if (n > 0) await self.navigator.setAppBadge(n);
    else await self.navigator.clearAppBadge();
  } catch {
    // not installed, or the platform has no badges
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { sessionId = "", machine = "", requestId = null } = event.notification.data || {};

  // Allow or Deny, tapped on the notification itself.
  if ((event.action === "allow" || event.action === "deny") && sessionId && requestId && !machine) {
    event.waitUntil(answer(sessionId, requestId, event.action === "allow", event.notification));
    return;
  }

  const target = sessionId ? `/#${machine ? `${machine}/` : ""}${sessionId}` : "/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = windows[0];
      if (win) {
        await win.focus();
        win.postMessage({ type: "open-session", sessionId, machine: machine || undefined });
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

async function answer(sessionId, requestId, allow, notification) {
  let problem = "";
  try {
    const res = await fetch("/api/push/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, requestId, allow }),
    });
    if (res.status === 401) problem = "Resonant signed you out on this device. Open it to sign in and answer.";
    else if (!res.ok) problem = (await res.json().catch(() => ({}))).error || "Resonant couldn't take the answer.";
  } catch {
    problem = "Couldn't reach Resonant. Open it to answer when it's back.";
  }
  if (!problem) return;
  // Say what went wrong where the notification was, so a tap still leads somewhere useful.
  await self.registration.showNotification(notification.title, {
    body: problem,
    tag: notification.tag,
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    data: { sessionId, requestId: null },
  });
}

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
