import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import zlib from "node:zlib";
import type { Express } from "express";
import { config } from "./config.js";
import { SESSION_COOKIE, openSealed, readCookie, requireAuth, sealValue } from "./auth.js";
import { isSessionId, sessionInfo } from "./sessions.js";

// The Preview tab's own address. A second port (RESONANT_PREVIEW_PORT, 3198) serves two kinds
// of page into the side panel:
//
//   - a dev server on this computer (localhost:5173 and so on), proxied, websockets too,
//     so it works over Resonant's https address and from a phone, where "localhost" would
//     otherwise mean the phone;
//   - a session's folder as plain files, so a page Claude wrote loads with its own CSS,
//     scripts and images.
//
// It is a different port on purpose: a different origin, so a previewed page (and any
// script it pulls in) can't reach Resonant's page, its storage or its WebSocket. Over Tailscale,
// `tailscale serve --bg --https=8443 http://127.0.0.1:3198` gives it an https address.
//
// Nothing on that port works without a ticket. Resonant's page (signed in) asks
// POST /api/preview/open for one; the frame opens /__clod/enter?t=<ticket>, which sets a
// signed cookie for that preview port naming what to show, then redirects to the page.
// One preview per browser at a time: opening another replaces the cookie.

const COOKIE = "clod_preview";
const TICKET_MS = 60_000;
const COOKIE_MS = 12 * 60 * 60 * 1000;
const MAX_HTML = 10 * 1024 * 1024;

export type PreviewTarget =
  | { kind: "server"; protocol: "http:" | "https:"; host: string; port: number }
  | { kind: "folder"; sessionId: string; root: string };

// ---- What may be shown ----

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
const isLoopback = (host: string) => LOOPBACK.has(host) || /^127\.\d+\.\d+\.\d+$/.test(host) || host.endsWith(".localhost");

/** "1024-65535" or "3000-3999,5173" as ranges. Bad parts are skipped. */
export function parsePorts(spec: string): [number, number][] {
  const out: [number, number][] = [];
  for (const part of spec.split(/[,\s]+/)) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a >= 1 && b <= 65535 && a <= b) out.push([a, b]);
  }
  return out;
}

export interface PreviewRules {
  hosts: string[];
  ports: string;
  /** Ports that are never shown: Resonant's own two. */
  own: number[];
}

const rules = (): PreviewRules => ({ hosts: config.preview.hosts, ports: config.preview.ports, own: [config.port, config.preview.port] });

/**
 * Checks an address the person typed or Claude asked for. Only this computer (and hosts
 * listed in RESONANT_PREVIEW_HOSTS), only allowed ports, and never Resonant's own ports.
 */
export function checkAddress(raw: string, r: PreviewRules = rules()): { ok: true; target: Extract<PreviewTarget, { kind: "server" }>; path: string; url: string } | { ok: false; error: string } {
  let text = String(raw ?? "").trim();
  if (!text) return { ok: false, error: "Which address?" };
  if (/^:\d+/.test(text)) text = `localhost${text}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "That isn't an address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "Only http and https pages can be previewed." };
  if (url.username || url.password) return { ok: false, error: "Addresses with a user name or password can't be previewed." };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loop = isLoopback(host);
  if (!loop && !r.hosts.includes(host)) {
    return { ok: false, error: `Preview only shows this computer's own servers (localhost). Add ${host} to RESONANT_PREVIEW_HOSTS to allow it.` };
  }
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (r.own.includes(port) && loop) return { ok: false, error: "That's Resonant itself." };
  if (!parsePorts(r.ports).some(([a, b]) => port >= a && port <= b)) {
    return { ok: false, error: `Port ${port} isn't one Preview may show (RESONANT_PREVIEW_PORTS is ${r.ports}).` };
  }
  return {
    ok: true,
    target: { kind: "server", protocol: url.protocol as "http:" | "https:", host: loop ? "localhost" : host, port },
    path: `${url.pathname || "/"}${url.search}`,
    url: `${url.protocol}//${loop ? `localhost:${port}` : url.host}${url.pathname}${url.search}`,
  };
}

// ---- Tickets and the cookie ----

const tickets = new Map<string, { target: PreviewTarget; path: string; expires: number }>();

export function mintTicket(target: PreviewTarget, pathAndQuery: string): string {
  const now = Date.now();
  for (const [k, t] of tickets) if (t.expires < now) tickets.delete(k);
  const token = crypto.randomBytes(24).toString("base64url");
  tickets.set(token, { target, path: pathAndQuery.startsWith("/") ? pathAndQuery : `/${pathAndQuery}`, expires: now + TICKET_MS });
  return token;
}

function takeTicket(token: string | null) {
  if (!token) return null;
  const t = tickets.get(token);
  tickets.delete(token);
  return t && t.expires >= Date.now() ? t : null;
}

function cookieValue(target: PreviewTarget): string {
  const body = Buffer.from(JSON.stringify({ t: target, e: Date.now() + COOKIE_MS })).toString("base64url");
  return encodeURIComponent(sealValue(body));
}

export function targetFromCookie(header: string | undefined): PreviewTarget | null {
  const sealed = readCookie(header, COOKIE);
  if (!sealed) return null;
  const body = openSealed(sealed);
  if (!body) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { t: PreviewTarget; e: number };
    return v.e > Date.now() ? v.t : null;
  } catch {
    return null;
  }
}

/** The request's cookies minus Resonant's own, so a dev server never sees them. */
function strippedCookies(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const kept = header
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${COOKIE}=`) && !p.startsWith(`${SESSION_COOKIE}=`));
  return kept.length ? kept.join("; ") : undefined;
}

// ---- Routes on Resonant's own port ----

let listening = false;

export function registerPreview(app: Express): void {
  app.get("/api/preview", requireAuth, (_req, res) => {
    res.json({
      enabled: config.preview.enabled,
      listening,
      port: config.preview.port,
      httpsPort: config.preview.httpsPort,
      publicUrl: config.preview.publicUrl || null,
      hosts: config.preview.hosts,
      ports: config.preview.ports,
    });
  });

  // {address} for a dev server, or {sessionId, file} for a file in a session's folder.
  app.post("/api/preview/open", requireAuth, async (req, res, next) => {
    try {
      if (!config.preview.enabled || !listening) {
        res.status(503).json({ error: config.preview.enabled ? `The preview port (${config.preview.port}) isn't open. Is something else using it?` : "Preview is turned off (RESONANT_PREVIEW=off)." });
        return;
      }
      if (typeof req.body?.address === "string") {
        const checked = checkAddress(req.body.address);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }
        res.json({ enter: `/__clod/enter?t=${mintTicket(checked.target, checked.path)}`, url: checked.url });
        return;
      }
      const sessionId = req.body?.sessionId;
      const file = typeof req.body?.file === "string" ? req.body.file : "";
      if (!isSessionId(sessionId)) {
        res.status(400).json({ error: "Which address or file?" });
        return;
      }
      const target = await folderTarget(sessionId);
      if (!target) {
        res.status(404).json({ error: "This session has no folder on this computer." });
        return;
      }
      const narrowed = await narrowRoot(target.root, file);
      if ("error" in narrowed) {
        res.status(400).json({ error: narrowed.error });
        return;
      }
      const rel = narrowed.rel;
      res.json({
        enter: `/__clod/enter?t=${mintTicket({ ...target, root: narrowed.root }, "/" + rel.split("/").map(encodeURIComponent).join("/"))}`,
        url: rel || "/",
      });
    } catch (err) {
      next(err);
    }
  });
}

/** A folder too wide to serve whole: the home folder or a drive's root. */
export function tooWide(dir: string, home = os.homedir()): boolean {
  const key = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const r = path.resolve(dir);
  return path.parse(r).root === r || key(r) === key(home);
}

/**
 * Where a folder preview is served from. A session in the home folder or a drive's root
 * serves only the folder the page is in, so a page can't read the rest of the disk
 * (AppData, Documents) through the preview address.
 */
export async function narrowRoot(root: string, file: string): Promise<{ root: string; rel: string } | { error: string }> {
  const rel = file.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!tooWide(root)) return { root, rel };
  const wide = "This session's folder is your whole home folder or drive, which Preview doesn't serve.";
  if (!rel || rel.endsWith("/")) return { error: `${wide} Open a page inside a project folder.` };
  let dir: string;
  try {
    dir = await fs.promises.realpath(path.dirname(path.join(root, rel)));
  } catch {
    return { error: `${rel} isn't there.` };
  }
  const inside = dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  if (!inside || tooWide(dir)) return { error: `${wide} Move the page into a folder of its own to preview it.` };
  return { root: dir, rel: path.basename(rel) };
}

export async function folderTarget(sessionId: string): Promise<Extract<PreviewTarget, { kind: "folder" }> | null> {
  const info = await sessionInfo(sessionId).catch(() => undefined);
  if (!info?.cwd) return null;
  try {
    return { kind: "folder", sessionId, root: await fs.promises.realpath(info.cwd) };
  } catch {
    return null;
  }
}

// ---- The preview port ----

/**
 * "Pick element" (part of the bridge below). Resonant's Preview tab turns it on with
 * {clodPreview:1, type:"pick", on:true}; the page then outlines what's under the pointer and
 * a click (or a tap) sends back what was picked: a selector, its text and HTML, a few styles,
 * the React or Vue component when the page has one, and where it sits. The page's own
 * handlers don't see that click. Esc, or the tab, turns it off. {type:"view"} asks where the
 * page is scrolled, its size and colour scheme, for a screenshot that matches. Only the
 * frame's parent (Resonant's page) is listened to.
 */
const PICKER = String.raw`var pk=null;
var view=function(){return{w:innerWidth,h:innerHeight,sx:scrollX,sy:scrollY,dark:matchMedia("(prefers-color-scheme: dark)").matches}};
var here=function(){return location.pathname+location.search+location.hash};
addEventListener("message",function(e){if(e.source!==parent)return;var d=e.data;if(!d||!d.clodPreview)return;
if(d.type==="view")p({type:"view",id:d.id,view:view(),path:here(),title:document.title});
else if(d.type==="pick"){if(d.on)start();else stop(false)}});
var cssEsc=function(s){return window.CSS&&CSS.escape?CSS.escape(s):s};
var one=function(s){try{return document.querySelectorAll(s).length===1}catch(e){return false}};
var hashy=function(c){return c.length>32||/\d{4,}|^(css|sc|jsx|emotion|svelte|astro)-|__[a-zA-Z0-9]{5,}$/.test(c)};
function part(el){var t=el.tagName.toLowerCase(),tid=el.getAttribute("data-testid");
if(tid)return t+"[data-testid="+JSON.stringify(tid)+"]";
if(el.id&&!/\d{4,}|^:/.test(el.id))return"#"+cssEsc(el.id);
var s=t+[].filter.call(el.classList,function(c){return!hashy(c)}).slice(0,2).map(function(c){return"."+cssEsc(c)}).join("");
var pa=el.parentElement;if(pa){var same=[].filter.call(pa.children,function(x){return x.tagName===el.tagName});if(same.length>1)s+=":nth-of-type("+(same.indexOf(el)+1)+")"}
return s}
function sel(el){var parts=[],n=el;while(n&&n.nodeType===1&&n!==document.documentElement&&parts.length<7){parts.unshift(part(n));if(one(parts.join(" > ")))break;n=n.parentElement}return parts.join(" > ")}
function comp(el){try{for(var n=el;n&&n.nodeType===1;n=n.parentElement){for(var k in n){if(k.indexOf("__reactFiber$")===0){for(var f=n[k];f;f=f.return){var t=f.type;var nm=t&&typeof t!=="string"&&(t.displayName||t.name||(t.render&&(t.render.displayName||t.render.name)));if(nm&&nm.length>2)return nm}return null}}
var v=n.__vueParentComponent;if(v&&v.type){var vn=v.type.name||v.type.__name;if(vn)return vn}}}catch(e){}return null}
function info(el){var r=el.getBoundingClientRect(),cs=getComputedStyle(el),html=el.outerHTML;if(html.length>1500)html=html.slice(0,1500)+"\u2026";
var keys=["display","position","width","height","margin","padding","color","background-color","font-family","font-size","font-weight","line-height","border","border-radius","gap"];
var st=keys.map(function(k){var v=cs.getPropertyValue(k);return v&&!/^(none|normal|auto|0px|rgba\(0, 0, 0, 0\)|0px none.*|static)$/.test(v)?k+": "+v.slice(0,80):""}).filter(Boolean).join("; ");
return{type:"picked",selector:sel(el),tag:el.tagName.toLowerCase(),text:(el.innerText||el.textContent||"").replace(/\s+/g," ").trim().slice(0,300),html:html,styles:st,component:comp(el),
rect:{x:r.left,y:r.top,w:r.width,h:r.height},view:view(),path:here(),title:document.title}}
function short(el){var s=el.tagName.toLowerCase();if(el.id)return s+"#"+el.id;var c=[].filter.call(el.classList,function(x){return!hashy(x)}).slice(0,2);return c.length?s+"."+c.join("."):s}
function start(){if(pk)return;var d=document.documentElement,b=document.createElement("div"),l=document.createElement("div"),cur=null;
b.setAttribute("data-clod-pick","");l.setAttribute("data-clod-pick","");
b.style.cssText="position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;border:2px solid #e8b04a;background:rgba(232,176,74,.14);border-radius:3px;box-shadow:0 0 0 1px rgba(20,14,4,.45);display:none";
l.style.cssText="position:fixed;z-index:2147483647;pointer-events:none;font:500 11px/18px ui-monospace,Menlo,Consolas,monospace;color:#1a1408;background:#e8b04a;padding:0 6px;border-radius:4px;white-space:nowrap;max-width:80vw;overflow:hidden;text-overflow:ellipsis;display:none";
d.appendChild(b);d.appendChild(l);var cursor=d.style.cursor;d.style.cursor="crosshair";
var at=function(x,y){var el=document.elementFromPoint(x,y);return el&&el.hasAttribute("data-clod-pick")?null:el};
var show=function(el){cur=el;if(!el){b.style.display=l.style.display="none";return}var r=el.getBoundingClientRect();
b.style.display=l.style.display="block";b.style.left=r.left+"px";b.style.top=r.top+"px";b.style.width=r.width+"px";b.style.height=r.height+"px";
l.textContent=short(el)+"  "+Math.round(r.width)+"\u00d7"+Math.round(r.height);l.style.top=(r.top>22?r.top-21:Math.min(r.bottom+3,innerHeight-20))+"px";l.style.left=Math.max(2,Math.min(r.left,innerWidth-l.offsetWidth-2))+"px"};
var block=function(e){e.preventDefault();e.stopPropagation();e.stopImmediatePropagation()};
var hush=function(e){e.stopPropagation();e.stopImmediatePropagation()};
var evs=[["pointermove",function(e){show(at(e.clientX,e.clientY))}],["pointerdown",function(e){block(e);if(e.pointerType!=="mouse")show(at(e.clientX,e.clientY))}],
["pointerup",block],["mousedown",block],["mouseup",block],["dblclick",block],["contextmenu",block],["touchstart",hush],["touchend",hush],
["click",function(e){block(e);var el=cur||at(e.clientX,e.clientY);if(el){p(info(el));stop(true)}}],
["keydown",function(e){if(e.key==="Escape"){block(e);stop(false)}}],["scroll",function(){if(cur)show(cur)}]];
evs.forEach(function(x){addEventListener(x[0],x[1],true)});pk={b:b,l:l,evs:evs,cursor:cursor}}
function stop(picked){if(!pk)return;pk.evs.forEach(function(x){removeEventListener(x[0],x[1],true)});pk.b.remove();pk.l.remove();document.documentElement.style.cursor=pk.cursor;pk=null;if(!picked)p({type:"pickoff"})}
`;

/** Reports navigation and errors to Resonant's Preview tab, and picks elements. Added to every HTML page served. */
const BRIDGE = `<script>(function(){if(window.parent===window)return;var p=function(m){m.clodPreview=1;try{parent.postMessage(m,"*")}catch(e){}};
var nav=function(){p({type:"nav",path:location.pathname+location.search+location.hash,title:document.title})};
addEventListener("load",nav);addEventListener("popstate",nav);addEventListener("hashchange",nav);
["pushState","replaceState"].forEach(function(k){var f=history[k];history[k]=function(){var r=f.apply(this,arguments);nav();return r}});
addEventListener("error",function(e){p({type:"error",message:String(e.message||"Error")+(e.filename?" ("+e.filename.replace(location.origin,"")+":"+e.lineno+")":"")})});
addEventListener("unhandledrejection",function(e){var r=e.reason;p({type:"error",message:"Unhandled: "+String(r&&r.message||r)})});
var ce=console.error;console.error=function(){try{p({type:"error",message:[].map.call(arguments,function(a){return a&&a.message||String(a)}).join(" ").slice(0,500)})}catch(e){}return ce.apply(console,arguments)};
${PICKER}})();</script>`;

export function injectBridge(html: string): string {
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + BRIDGE + html.slice(head.index + head[0].length);
  const doc = /<html[^>]*>/i.exec(html);
  if (doc) return html.slice(0, doc.index + doc[0].length) + BRIDGE + html.slice(doc.index + doc[0].length);
  return BRIDGE + html;
}

function page(res: http.ServerResponse, status: number, title: string, body: string) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${BRIDGE}` +
      `<style>html{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px/1.6 system-ui,sans-serif;background:#0c0b09;color:#e2dbd0}@media (prefers-color-scheme:light){body{background:#f6f1e9;color:#2b241c}}div{max-width:30rem;padding:24px;text-align:center}h1{font:500 18px Georgia,serif;margin:0 0 6px}p{margin:0;opacity:.75}code{font-size:13px}</style></head>` +
      `<body><div><h1>${esc(title)}</h1><p>${body}</p></div></body></html>`,
  );
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function previewHandler(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://preview.invalid");
  if (url.pathname === "/__clod/ping") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: true, clod: "preview" }));
    return;
  }
  if (url.pathname === "/__clod/enter") {
    const ticket = takeTicket(url.searchParams.get("t"));
    if (!ticket) {
      page(res, 403, "This preview link has run out", "Open it again from Resonant's Preview tab.");
      return;
    }
    const secure = String(req.headers["x-forwarded-proto"] ?? "").includes("https");
    res.writeHead(302, {
      "Set-Cookie": `${COOKIE}=${cookieValue(ticket.target)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MS / 1000}${secure ? "; Secure" : ""}`,
      Location: ticket.path,
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }
  const target = targetFromCookie(req.headers.cookie);
  if (!target) {
    page(res, 401, "Nothing to preview here", "Open a page from Resonant's Preview tab first.");
    return;
  }
  if (target.kind === "folder") void serveFolder(req, res, target, url);
  else proxy(req, res, target);
}

// ---- Dev servers ----

function upstreamHeaders(req: http.IncomingMessage, target: Extract<PreviewTarget, { kind: "server" }>) {
  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  const origin = `${target.protocol}//${target.host}:${target.port}`;
  // Dev servers check Host (Vite refuses unknown ones), so it reads as the address itself.
  headers.host = `${target.host}:${target.port}`;
  if (headers.origin) headers.origin = origin;
  if (typeof headers.referer === "string") {
    try {
      const r = new URL(headers.referer);
      headers.referer = origin + r.pathname + r.search;
    } catch {
      delete headers.referer;
    }
  }
  const cookie = strippedCookies(req.headers.cookie);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  for (const h of Object.keys(headers)) if (h.startsWith("x-forwarded-") || h.startsWith("tailscale-")) delete headers[h];
  return headers;
}

function cleanResponseHeaders(raw: http.IncomingHttpHeaders, target: Extract<PreviewTarget, { kind: "server" }>) {
  const headers: http.OutgoingHttpHeaders = { ...raw };
  delete headers["x-frame-options"];
  const csp = headers["content-security-policy"];
  if (typeof csp === "string") {
    const kept = csp
      .split(";")
      .filter((d) => !/^\s*frame-ancestors\b/i.test(d))
      .join(";");
    if (kept.trim()) headers["content-security-policy"] = kept;
    else delete headers["content-security-policy"];
  }
  const loc = headers.location;
  if (typeof loc === "string") {
    try {
      const u = new URL(loc, "http://x");
      // A redirect to the dev server itself stays on the preview port.
      if (/^https?:\/\//i.test(loc) && isLoopback(u.hostname.replace(/^\[|\]$/g, "")) && Number(u.port || 80) === target.port) headers.location = u.pathname + u.search + u.hash;
    } catch {
      // leave it
    }
  }
  const cookies = headers["set-cookie"];
  if (Array.isArray(cookies)) headers["set-cookie"] = cookies.map((c) => c.replace(/;\s*domain=[^;]*/gi, ""));
  return headers;
}

function proxy(req: http.IncomingMessage, res: http.ServerResponse, target: Extract<PreviewTarget, { kind: "server" }>) {
  const lib = target.protocol === "https:" ? https : http;
  const up = lib.request(
    {
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req, target),
      // Local dev servers often use a self-signed certificate.
      rejectUnauthorized: false,
    },
    (upRes) => {
      const headers = cleanResponseHeaders(upRes.headers, target);
      const type = String(upRes.headers["content-type"] ?? "");
      const status = upRes.statusCode ?? 502;
      if (!/text\/html/i.test(type) || req.method === "HEAD" || status === 204 || status === 304) {
        res.writeHead(status, upRes.statusMessage, headers);
        upRes.pipe(res);
        return;
      }
      // HTML: add the bridge, so Resonant's tab can follow the address and see errors.
      const chunks: Buffer[] = [];
      let size = 0;
      let tooBig = false;
      upRes.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_HTML) tooBig = true;
        else chunks.push(c);
      });
      upRes.on("end", () => {
        if (tooBig) {
          page(res, 502, "That page is too big", "Preview passes pages up to 10 MB.");
          return;
        }
        let body: Buffer;
        try {
          body = decode(Buffer.concat(chunks), String(upRes.headers["content-encoding"] ?? ""));
        } catch {
          body = Buffer.concat(chunks);
          res.writeHead(status, upRes.statusMessage, headers);
          res.end(body);
          return;
        }
        const out = Buffer.from(injectBridge(body.toString("utf8")), "utf8");
        delete headers["content-encoding"];
        delete headers["content-length"];
        delete headers["transfer-encoding"];
        headers["content-length"] = String(out.length);
        res.writeHead(status, upRes.statusMessage, headers);
        res.end(out);
      });
      upRes.on("error", () => res.destroy());
    },
  );
  up.setTimeout(60_000, () => up.destroy(new Error("timeout")));
  up.on("error", (err: NodeJS.ErrnoException) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const where = `${target.host}:${target.port}`;
    if (err.code === "ECONNREFUSED") page(res, 502, `Nothing is answering at ${where}`, "Is the dev server running? Start it, then reload.");
    else page(res, 502, `Couldn't reach ${where}`, esc(err.message));
  });
  req.pipe(up);
}

function decode(buf: Buffer, encoding: string): Buffer {
  const e = encoding.toLowerCase().trim();
  if (!e || e === "identity") return buf;
  if (e === "gzip" || e === "x-gzip") return zlib.gunzipSync(buf);
  if (e === "br") return zlib.brotliDecompressSync(buf);
  if (e === "deflate") return zlib.inflateSync(buf);
  throw new Error(`unknown encoding ${e}`);
}

/** Websockets (a dev server's hot reload) go through too. */
export function previewUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
  const target = targetFromCookie(req.headers.cookie);
  if (!target || target.kind !== "server") {
    socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    return;
  }
  const lib = target.protocol === "https:" ? https : http;
  const up = lib.request({ host: target.host, port: target.port, method: req.method, path: req.url, headers: upstreamHeaders(req, target), rejectUnauthorized: false });
  up.on("upgrade", (upRes, upSocket, upHead) => {
    const lines = [`HTTP/1.1 ${upRes.statusCode ?? 101} ${upRes.statusMessage ?? "Switching Protocols"}`];
    for (let i = 0; i < upRes.rawHeaders.length; i += 2) lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`);
    socket.write(lines.join("\r\n") + "\r\n\r\n");
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    upSocket.pipe(socket).pipe(upSocket);
    const close = () => {
      upSocket.destroy();
      socket.destroy();
    };
    upSocket.on("error", close);
    socket.on("error", close);
    upSocket.on("close", close);
    socket.on("close", close);
  });
  up.on("response", (upRes) => {
    socket.end(`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}\r\nConnection: close\r\n\r\n`);
    upRes.resume();
  });
  up.on("error", () => socket.destroy());
  up.end();
}

// ---- A session's folder ----

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".xml": "application/xml",
};

async function serveFolder(req: http.IncomingMessage, res: http.ServerResponse, target: Extract<PreviewTarget, { kind: "folder" }>, url: URL) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    page(res, 400, "That address doesn't read right", "");
    return;
  }
  // No hidden files or folders (.env, .git), and nothing outside the session's folder.
  if (rel.split("/").some((seg) => seg.startsWith(".") && seg !== "")) {
    page(res, 404, "Not shown", "Preview doesn't serve hidden files.");
    return;
  }
  let full: string;
  try {
    full = await fs.promises.realpath(path.join(target.root, rel));
  } catch {
    page(res, 404, "Not found", `<code>${esc(rel)}</code> isn't in this session's folder.`);
    return;
  }
  const inside = full === target.root || full.startsWith(target.root.endsWith(path.sep) ? target.root : target.root + path.sep);
  if (!inside) {
    page(res, 403, "Outside the folder", "Preview only serves files inside this session's folder.");
    return;
  }
  let stat = await fs.promises.stat(full);
  if (stat.isDirectory()) {
    if (!url.pathname.endsWith("/")) {
      res.writeHead(302, { Location: url.pathname + "/" + url.search }).end();
      return;
    }
    const index = path.join(full, "index.html");
    if (fs.existsSync(index)) {
      full = index;
      stat = await fs.promises.stat(full);
    } else {
      const names = (await fs.promises.readdir(full, { withFileTypes: true })).filter((d) => !d.name.startsWith(".")).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      const items = names
        .slice(0, 500)
        .map((d) => `<li><a href="${encodeURIComponent(d.name)}${d.isDirectory() ? "/" : ""}">${esc(d.name)}${d.isDirectory() ? "/" : ""}</a></li>`)
        .join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${BRIDGE}<title>${esc(rel)}</title>` +
          `<style>html{color-scheme:light dark}body{font:14px/1.7 system-ui,sans-serif;margin:24px}a{color:inherit}</style><h3>${esc(rel)}</h3><ul>${items}</ul>`,
      );
      return;
    }
  }
  if (!stat.isFile()) {
    page(res, 404, "Not found", "");
    return;
  }
  const type = TYPES[path.extname(full).toLowerCase()] ?? "application/octet-stream";
  const headers = { "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
  if (type.startsWith("text/html") && stat.size <= MAX_HTML) {
    const out = Buffer.from(injectBridge(await fs.promises.readFile(full, "utf8")), "utf8");
    res.writeHead(200, { ...headers, "Content-Length": String(out.length) });
    res.end(req.method === "HEAD" ? undefined : out);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Length": String(stat.size) });
  if (req.method === "HEAD") res.end();
  else fs.createReadStream(full).on("error", () => res.destroy()).pipe(res);
}

/** Opens the preview port. Returns null when Preview is off or the port is taken. */
export function startPreviewServer(): Promise<http.Server | null> {
  if (!config.preview.enabled) return Promise.resolve(null);
  const server = http.createServer(previewHandler);
  server.on("upgrade", previewUpgrade);
  return new Promise((resolve) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      console.warn(`Preview port ${config.preview.port} couldn't open (${err.code ?? err.message}). Set RESONANT_PREVIEW_PORT to another port.`);
      resolve(null);
    });
    server.listen(config.preview.port, config.host, () => {
      listening = true;
      console.log(`Preview is listening on http://${config.host}:${config.preview.port}`);
      resolve(server);
    });
  });
}

export const isPreviewListening = () => listening;

/** For tests: pretend the preview port is open. */
export function setListening(on: boolean) {
  listening = on;
}
