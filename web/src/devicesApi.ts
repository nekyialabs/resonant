import { requestError } from "./httpError";

// Settings › Devices: the iPhone app's keys. Server side: server/device-routes.ts.

export interface DeviceInfo {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** The device asking (only ever true for the app itself). */
  current: boolean;
}

export interface DevicePairing {
  /** resonant://pair?... for the QR code. */
  link: string;
  code: string;
  /** The address the phone will connect to. */
  server: string;
  expiresAt: number;
  machine: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw requestError(res.status, body);
  return body as T;
}
const send = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const listDevices = () => call<{ devices: DeviceInfo[] }>("/api/devices").then((r) => r.devices);
/** Whether Settings lists Devices: only where the iPhone app is in use (devicesListed in server/devices.ts). */
export const devicesListed = () => call<{ listed?: boolean }>("/api/devices").then((r) => r.listed === true);
/** A new one-time QR code for this page's own address. */
export const newPairing = () => call<DevicePairing>("/api/devices/pairing", send("POST", { origin: location.origin }));
export const cancelPairing = (code: string) => call<{ ok: true }>("/api/devices/pairing", send("DELETE", { code }));
export const renameDevice = (id: string, name: string) =>
  call<{ devices: DeviceInfo[] }>(`/api/devices/${encodeURIComponent(id)}`, send("PATCH", { name })).then((r) => r.devices);
export const revokeDevice = (id: string) => call<{ devices: DeviceInfo[] }>(`/api/devices/${encodeURIComponent(id)}`, send("DELETE")).then((r) => r.devices);
