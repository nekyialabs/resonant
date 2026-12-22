import dns from "node:dns";
import net from "node:net";
import { checkAddress } from "./preview.js";

// What a page in the headless browser may reach (preview-check.ts). Claude renders pages
// without asking, so a page gets what Preview itself could show (this computer's dev servers,
// RESONANT_PREVIEW_HOSTS) and the public internet (fonts, CDNs), and never Resonant's own
// ports, the LAN, the tailnet or a cloud's metadata address.
//
// The rule is enforced where connections are made, not where the page asks for them: each
// check gets a small SOCKS proxy on this computer, and the browser has no other way out. So it
// holds for everything a page can start, redirects and workers included. The proxy looks a
// name up once and connects to the address it checked, so the answer can't change in between.

/** Whether an address isn't on the public internet, in any of the ways to write it. */
export function isPrivateAddress(ip: string): boolean {
  const bare = ip.replace(/%.*$/, "");
  const kind = net.isIP(bare);
  if (kind === 4) return isPrivateIPv4(bare.split(".").map(Number));
  return kind === 6 && isPrivateIPv6(hextets(bare));
}

/** This computer, private networks, Tailscale (CGNAT), link-local (cloud metadata), multicast and reserved. */
function isPrivateIPv4([a, b, c]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    a! >= 224
  );
}

function isPrivateIPv6(h: number[]): boolean {
  const starts = (...prefix: number[]) => prefix.every((n, i) => h[i] === n);
  // An IPv4 address inside counts as that address: mapped (::ffff:0:0/96), and NAT64
  // (64:ff9b::/96), which is how a network without IPv4 reaches ordinary sites.
  if (starts(0, 0, 0, 0, 0, 0xffff) || starts(0x64, 0xff9b, 0, 0, 0, 0)) return isPrivateIPv4([h[6]! >> 8, h[6]! & 255, h[7]! >> 8, h[7]! & 255]);
  return (
    starts(0, 0, 0, 0, 0, 0) || // ::, ::1 and the old IPv4-compatible form (::/96)
    starts(0, 0, 0, 0, 0xffff, 0) || // IPv4-translated (::ffff:0:0:0/96)
    starts(0x64, 0xff9b, 1) || // a network's own NAT64 (64:ff9b:1::/48)
    starts(0x2001, 0) || // Teredo
    starts(0x2002) || // 6to4
    (h[0]! & 0xfe00) === 0xfc00 || // unique local, Tailscale's too (fc00::/7)
    (h[0]! & 0xff80) === 0xfe80 || // link-local and the old site-local (fe80::/10, fec0::/10)
    (h[0]! & 0xff00) === 0xff00 // multicast (ff00::/8)
  );
}

/** A valid IPv6 address as its eight 16-bit numbers, so how it was written no longer matters. */
function hextets(ip: string): number[] {
  const parse = (part: string) =>
    part
      .split(":")
      .filter(Boolean)
      .flatMap((g) => {
        if (!g.includes(".")) return [parseInt(g, 16)];
        const [a, b, c, d] = g.split(".").map(Number) as [number, number, number, number];
        return [(a << 8) | b, (c << 8) | d];
      });
  const [head, tail] = ip.split("::") as [string, string?];
  const start = parse(head);
  const end = parse(tail ?? "");
  return [...start, ...new Array<number>(8 - start.length - end.length).fill(0), ...end];
}

type Lookup = (host: string) => Promise<string[]>;
const resolveAll: Lookup = async (host) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address);

/**
 * The addresses a checked page may connect to for `host:port`; none when it may not. Addresses
 * Preview may show pass, and so does `also` (the preview port, for a file). Other private
 * addresses don't, by number or by what the name resolves to.
 */
export async function reachable(host: string, port: number, also: string[] = [], lookup: Lookup = resolveAll): Promise<string[]> {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  const kind = net.isIP(name);
  const local = name === "localhost" || name.endsWith(".localhost");
  if (also.includes(`${name}:${port}`) || checkAddress(`http://${kind === 6 ? `[${name}]` : name}:${port}/`).ok) {
    if (local) return ["127.0.0.1", "::1"];
    return kind ? [name] : lookup(name);
  }
  if (local) return [];
  const ips = kind ? [name] : await lookup(name);
  return ips.some(isPrivateAddress) ? [] : ips;
}

/** The same question for a URL, as a page would ask for it. */
export async function mayReach(raw: string, also?: string[], lookup?: Lookup): Promise<boolean> {
  return (await reachable(...hostAndPort(raw), also, lookup)).length > 0;
}

function hostAndPort(raw: string): [string, number] {
  const url = new URL(raw);
  return [url.hostname.replace(/^\[|\]$/g, ""), Number(url.port || (/^(https|wss):$/.test(url.protocol) ? 443 : 80))];
}

export interface Gate {
  /** The proxy's address, for the browser context's `proxy` option. */
  proxy: { server: string; bypass: string };
  /** Chromium only says that the proxy failed: puts the reason in its error for a request to `url`. */
  explain(error: string, url: string): string;
  close(): void;
}

const BLOCKED = "blocked, a checked page can't reach this address";
const HANDSHAKE_MS = 10_000;
const CONNECT_MS = 20_000;

/** Opens the way out for one check. Close it when the check is over. */
export async function openGate(also: string[] = [], lookup?: Lookup): Promise<Gate> {
  const failures = new Map<string, string>();
  const sockets = new Set<net.Socket>();
  const track = (s: net.Socket) => {
    sockets.add(s);
    s.on("error", () => s.destroy());
    s.on("close", () => sockets.delete(s));
  };

  const server = net.createServer((client) => {
    track(client);
    client.setTimeout(HANDSHAKE_MS, () => client.destroy());
    void readRequest(client).then(async (to) => {
      if (!to) return client.destroy();
      client.setTimeout(0);
      const key = `${to.host}:${to.port}`;
      const refuse = (why: string) => {
        failures.set(key, why);
        client.end(reply(why === BLOCKED ? 2 : 5));
      };
      let ips: string[];
      try {
        ips = await reachable(to.host, to.port, also, lookup);
      } catch {
        return refuse("net::ERR_NAME_NOT_RESOLVED");
      }
      if (!ips.length) return refuse(BLOCKED);
      const up = await connectFirst(ips, to.port, track);
      if (typeof up === "string") return refuse(up);
      if (client.destroyed) return up.destroy();
      failures.delete(key);
      client.on("close", () => up.destroy());
      up.on("close", () => client.destroy());
      client.write(reply(0));
      client.pipe(up).pipe(client);
    });
  });
  server.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  return {
    // Chromium skips a proxy for localhost unless told not to.
    proxy: { server: `socks5://127.0.0.1:${(server.address() as net.AddressInfo).port}`, bypass: "<-loopback>" },
    explain(error, url) {
      if (!error.includes("net::ERR_SOCKS_CONNECTION_FAILED")) return error;
      const why = failures.get(hostAndPort(url).join(":"));
      return why ? error.replace("net::ERR_SOCKS_CONNECTION_FAILED", why) : error;
    },
    close() {
      server.close();
      for (const s of sockets) s.destroy();
    },
  };
}

/** Tries each address in turn, as a name can have an IPv6 one that leads nowhere. */
async function connectFirst(ips: string[], port: number, track: (s: net.Socket) => void): Promise<net.Socket | string> {
  let why = "net::ERR_CONNECTION_FAILED";
  for (const host of ips) {
    const socket = net.connect({ host, port, noDelay: true });
    track(socket);
    const error = await new Promise<string | null>((resolve) => {
      socket.once("connect", () => resolve(null));
      socket.once("error", (err: NodeJS.ErrnoException) => resolve(err.code ?? "failed"));
      socket.setTimeout(CONNECT_MS / ips.length, () => resolve("ETIMEDOUT"));
    });
    if (error === null) {
      socket.setTimeout(0);
      return socket;
    }
    socket.destroy();
    if (error === "ECONNREFUSED") why = "net::ERR_CONNECTION_REFUSED";
    else if (error === "ETIMEDOUT" && !why.endsWith("REFUSED")) why = "net::ERR_CONNECTION_TIMED_OUT";
  }
  return why;
}

// ---- SOCKS5 (RFC 1928): no sign-in, CONNECT only ----

const reply = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);

/** Reads the greeting and the request; null for anything that isn't a SOCKS5 CONNECT. */
async function readRequest(client: net.Socket): Promise<{ host: string; port: number } | null> {
  let held = Buffer.alloc(0);
  const take = async (n: number): Promise<Buffer> => {
    while (held.length < n) {
      const chunk = await new Promise<Buffer | null>((resolve) => {
        const done = (b: Buffer | null) => {
          client.off("data", done);
          client.off("close", closed);
          client.pause();
          resolve(b);
        };
        const closed = () => done(null);
        client.on("data", done);
        client.on("close", closed);
        client.resume();
      });
      if (!chunk || client.destroyed) throw new Error("closed");
      held = Buffer.concat([held, chunk]);
    }
    const out = held.subarray(0, n);
    held = held.subarray(n);
    return out;
  };
  try {
    const [version, methods] = await take(2);
    if (version !== 5) return null;
    await take(methods!);
    client.write(Buffer.from([5, 0]));
    const [v, command, , type] = await take(4);
    if (v !== 5 || command !== 1) return null;
    let host: string;
    if (type === 1) host = [...(await take(4))].join(".");
    else if (type === 3) host = (await take((await take(1))[0]!)).toString("latin1");
    else if (type === 4) host = (await take(16)).toString("hex").match(/.{4}/g)!.join(":");
    else return null;
    const port = (await take(2)).readUInt16BE(0);
    if (held.length) client.unshift(held);
    return { host, port };
  } catch {
    return null;
  }
}
