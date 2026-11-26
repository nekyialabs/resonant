import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, startRegistration, WebAuthnAbortService } from "@simplewebauthn/browser";

// Passkeys (Face ID, Touch ID, Windows Hello, a password manager) as another way to sign in.
// The password keeps working on its own. Server side: server/passkeys.ts.

export interface PasskeyInfo {
  id: string;
  name: string;
  /** The address it works at. */
  host: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** Synced through iCloud Keychain, Google or a password manager. */
  synced: boolean;
}

/** Passkeys need a secure page: https, or localhost. */
export const passkeysPossible = () => window.isSecureContext && location.hostname !== "127.0.0.1" && browserSupportsWebAuthn();

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return body as T;
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** What the browser says when the person closes its passkey sheet: not worth showing as an error. */
export const cancelled = (err: unknown) => err instanceof Error && /NotAllowedError|AbortError|cancel|timed out|not allowed/i.test(`${err.name} ${err.message}`);

/** Sign in with a passkey. `autofill`: offer it in the password field's suggestions instead of a sheet. */
export async function signInWithPasskey(autofill = false): Promise<void> {
  const optionsJSON = await call<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/login/passkey/options", post({}));
  const response = await startAuthentication({ optionsJSON, useBrowserAutofill: autofill });
  await call("/api/login/passkey", post({ response }));
}

/** Starts the quiet kind of passkey sign-in that shows in the password field's suggestions. */
export async function passkeyAutofill(): Promise<boolean> {
  if (!passkeysPossible() || !(await browserSupportsWebAuthnAutofill())) return false;
  await signInWithPasskey(true);
  return true;
}
export const stopPasskeyAutofill = () => WebAuthnAbortService.cancelCeremony();

export const listPasskeys = () => call<{ passkeys: PasskeyInfo[]; host: string }>("/api/passkeys");

/** Make a passkey for this address on this device (or a phone nearby, or a password manager). */
export async function addPasskey(): Promise<PasskeyInfo[]> {
  const optionsJSON = await call<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/passkeys/register/options", post({}));
  const response = await startRegistration({ optionsJSON });
  return (await call<{ passkeys: PasskeyInfo[] }>("/api/passkeys/register", post({ response }))).passkeys;
}

export const renamePasskey = (id: string, name: string) => call<{ passkeys: PasskeyInfo[] }>(`/api/passkeys/${encodeURIComponent(id)}`, post({ name })).then((r) => r.passkeys);
export const removePasskey = (id: string) => call<{ passkeys: PasskeyInfo[] }>(`/api/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => r.passkeys);
