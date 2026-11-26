import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import "./helpers.ts";

// A software authenticator: makes a P-256 key, answers registration and sign-in the way a
// phone or Windows Hello would, so the real WebAuthn checks run end to end.

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const passkeys = await import("../server/passkeys.ts");

const app = express();
app.set("trust proxy", "loopback");
app.use(express.json());
app.post("/api/login", (req, res) => {
  if (!auth.passwordMatches(req.body?.password)) return void res.status(401).json({});
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
app.get("/api/me", (req, res) => res.json({ authenticated: auth.isAuthenticated(req), passkeys: passkeys.hasPasskeys(req.get("host")) }));
passkeys.registerPasskeys(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const port = (server.address() as AddressInfo).port;
const base = `http://localhost:${port}`;
// The page is at http://localhost:<port>, which browsers treat as a secure address.
const ORIGIN = `http://localhost:${port}`;
after(() => server.close());

// --- A tiny CBOR encoder: enough for COSE keys and attestation objects. ---
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const b = Buffer.alloc(3);
  b[0] = (major << 5) | 25;
  b.writeUInt16BE(n, 1);
  return b;
}
function cbor(v: unknown): Buffer {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("unsupported");
}

const b64 = (b: Buffer) => b.toString("base64url");
const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest();
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = publicKey.export({ format: "jwk" });
const credId = crypto.randomBytes(16);
let counter = 0;

function authData(rpID: string, flags: number, extra = Buffer.alloc(0)) {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  return Buffer.concat([sha(rpID), Buffer.from([flags]), count, extra]);
}

function register(challenge: string, origin = ORIGIN) {
  const rpID = new URL(origin).hostname;
  const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
  const len = Buffer.alloc(2);
  len.writeUInt16BE(credId.length);
  const aaguid = Buffer.from("08987058cadc4b81b6e130de50dcbe96", "hex"); // Windows Hello
  const data = authData(rpID, 0x45, Buffer.concat([aaguid, len, credId, cose]));
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
  const attestation = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", data]]));
  return {
    id: b64(credId),
    rawId: b64(credId),
    type: "public-key",
    response: { clientDataJSON: b64(clientData), attestationObject: b64(attestation), transports: ["internal"] },
    clientExtensionResults: {},
  };
}

function signIn(challenge: string, origin = ORIGIN) {
  counter += 1;
  const data = authData(new URL(origin).hostname, 0x05);
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
  const signature = crypto.sign("sha256", Buffer.concat([data, sha(clientData)]), privateKey);
  return {
    id: b64(credId),
    rawId: b64(credId),
    type: "public-key",
    response: { clientDataJSON: b64(clientData), authenticatorData: b64(data), signature: b64(signature) },
    clientExtensionResults: {},
  };
}

const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + route, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const cookieOf = (r: Response) => r.headers.get("set-cookie")?.split(";")[0] ?? "";

let cookie = "";

test("adding a passkey needs a password sign-in first", async () => {
  assert.equal((await post("/api/passkeys/register/options", {})).status, 401);
  cookie = cookieOf(await post("/api/login", { password: "test-password" }));
  assert.ok(cookie);
});

test("a passkey made here is saved with a readable name", async () => {
  const options = await (await post("/api/passkeys/register/options", {}, { cookie })).json();
  assert.equal(options.rp.id, "localhost");
  assert.equal(options.authenticatorSelection.residentKey, "required");
  const res = await post("/api/passkeys/register", { response: register(options.challenge) }, { cookie });
  assert.equal(res.status, 200, await res.clone().text());
  const { passkeys: list } = await res.json();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Windows Hello on a browser");
  assert.equal(list[0].host, "localhost");
  // The same challenge can't be used twice.
  assert.equal((await post("/api/passkeys/register", { response: register(options.challenge) }, { cookie })).status, 400);
});

test("the sign-in page learns this address has a passkey", async () => {
  const me = await (await fetch(`${base}/api/me`)).json();
  assert.deepEqual(me, { authenticated: false, passkeys: true });
});

test("signing in with the passkey sets a session cookie", async () => {
  const options = await (await post("/api/login/passkey/options", {})).json();
  const res = await post("/api/login/passkey", { response: signIn(options.challenge) });
  assert.equal(res.status, 200, await res.clone().text());
  const fresh = cookieOf(res);
  assert.ok(fresh.startsWith("clod_session="));
  const me = await (await fetch(`${base}/api/me`, { headers: { cookie: fresh } })).json();
  assert.equal(me.authenticated, true);
});

test("a replayed, forged or wrong-site sign-in is refused", async () => {
  const options = await (await post("/api/login/passkey/options", {})).json();
  const good = signIn(options.challenge);
  assert.equal((await post("/api/login/passkey", { response: good })).status, 200);
  // The challenge is spent.
  assert.equal((await post("/api/login/passkey", { response: good })).status, 401);
  // A bad signature.
  const o2 = await (await post("/api/login/passkey/options", {})).json();
  const forged = signIn(o2.challenge);
  forged.response.signature = b64(crypto.randomBytes(70));
  assert.equal((await post("/api/login/passkey", { response: forged })).status, 401);
  // Another site's page.
  assert.equal((await post("/api/login/passkey/options", {}, { origin: "https://evil.example" })).status, 400);
  // A plain http address that isn't "localhost".
  const ip = await fetch(`http://127.0.0.1:${port}/api/login/passkey/options`, { method: "POST", headers: { origin: `http://127.0.0.1:${port}` } });
  assert.equal(ip.status, 400);
});

test("a passkey can be renamed and removed", async () => {
  const list = (await (await fetch(`${base}/api/passkeys`, { headers: { cookie } })).json()).passkeys;
  const id = list[0].id;
  const renamed = await (await post(`/api/passkeys/${id}`, { name: "Robin's PC" }, { cookie })).json();
  assert.equal(renamed.passkeys[0].name, "Robin's PC");
  assert.ok(renamed.passkeys[0].lastUsedAt > 0);
  const gone = await (await fetch(`${base}/api/passkeys/${id}`, { method: "DELETE", headers: { cookie } })).json();
  assert.deepEqual(gone.passkeys, []);
  const options = await (await post("/api/login/passkey/options", {})).json();
  assert.equal((await post("/api/login/passkey", { response: signIn(options.challenge) })).status, 401);
});
