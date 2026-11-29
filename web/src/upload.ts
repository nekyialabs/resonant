import { useEffect, useState } from "react";
import type { Socket } from "./api";
import type { SendMessage } from "./outbox";

// How far a message with files has got on its way up: the socket's own count of bytes it hasn't
// sent yet (bufferedAmount), against the message's size. Outgoing.tsx shows it as a percentage while some is still here,
// and outbox.ts waits for it before it starts counting down to "no answer".

interface Upload {
  socket: Socket;
  bytes: number;
}
const uploads = new Map<string, Upload>();

/** Roughly what a send weighs on the wire (its pictures and files are most of it). */
export function weightOf(msg: SendMessage): number {
  let n = 256 + msg.text.length;
  for (const a of msg.attachments ?? []) n += a.data.length + a.name.length + 64;
  return n;
}

/** A message with files just went into the socket. */
export function noteUpload(cid: string, socket: Socket, msg: SendMessage): void {
  if (!msg.attachments?.length) return;
  uploads.set(cid, { socket, bytes: weightOf(msg) });
}

export function forgetUpload(cid: string): void {
  uploads.delete(cid);
}

/** How much of it has left this device, 0 to 1, or null when it isn't being sent now. */
export function uploaded(cid: string): number | null {
  const u = uploads.get(cid);
  if (!u) return null;
  const left = u.socket.buffered;
  return Math.max(0, Math.min(1, 1 - left / u.bytes));
}

/** Still going up: give it time before taking the silence as a dead connection. */
export function stillUploading(cid: string): boolean {
  const done = uploaded(cid);
  return done !== null && done < 1;
}

/** The share sent so far, updated a few times a second while it's going; null when not sending. */
export function useUploaded(cid: string, active: boolean): number | null {
  const [, tick] = useState(0);
  const now = active ? uploaded(cid) : null;
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => tick((n) => n + 1), 200);
    return () => window.clearInterval(t);
  }, [active, cid]);
  return now;
}
