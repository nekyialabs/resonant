import { useCallback, useEffect, useState } from "react";
import { Check, Copy, MessageCircleQuestion, RotateCw, X } from "lucide-react";
import { newId, type ServerMessage, type Socket } from "../api";
import { Markdown } from "./Markdown";
import "../aside.css";

// "/btw": side questions about the conversation, answered just above the message box and never
// added to the conversation (server/aside.ts). Each stays until it's closed, and survives a
// reload of this tab (sessionStorage), but nothing about them is kept on the server.

export interface Aside {
  id: string;
  question: string;
  answer?: string;
  error?: string;
}

const MAX_SHOWN = 3;
const storeKey = (sessionId: string) => `clod.asides.${sessionId}`;

function load(sessionId: string): Aside[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(storeKey(sessionId)) ?? "[]") as Aside[];
    // One still waiting when the page went away won't be answered now.
    return Array.isArray(raw) ? raw.map((a) => (a.answer || a.error ? a : { ...a, error: "The page reloaded before the answer came." })) : [];
  } catch {
    return [];
  }
}

function save(sessionId: string, list: Aside[]) {
  try {
    if (list.length) sessionStorage.setItem(storeKey(sessionId), JSON.stringify(list));
    else sessionStorage.removeItem(storeKey(sessionId));
  } catch {
    // private mode or full: they just won't survive a reload
  }
}

/** The session's side questions, and the way to ask one. */
export function useAsides(socket: Socket, sessionId: string) {
  const [list, setList] = useState<Aside[]>(() => load(sessionId));

  useEffect(() => setList(load(sessionId)), [sessionId]);
  useEffect(() => save(sessionId, list), [sessionId, list]);

  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (msg.type !== "aside" || msg.sessionId !== sessionId) return;
        setList((l) => l.map((a) => (a.id === msg.id ? { ...a, answer: msg.answer, error: msg.answer ? undefined : (msg.error ?? "No answer came.") } : a)));
      }),
    [socket, sessionId],
  );

  const send = useCallback((a: Aside) => socket.send({ type: "aside", sessionId, id: a.id, question: a.question }), [socket, sessionId]);

  const ask = useCallback(
    (question: string) => {
      const a: Aside = { id: newId(), question };
      setList((l) => [...l, a].slice(-MAX_SHOWN));
      send(a);
    },
    [send],
  );

  const retry = useCallback(
    (id: string) => {
      setList((l) =>
        l.map((a) => {
          if (a.id !== id) return a;
          const again = { id: newId(), question: a.question };
          send(again);
          return again;
        }),
      );
    },
    [send],
  );

  const close = useCallback((id: string) => setList((l) => l.filter((a) => a.id !== id)), []);

  return { list, ask, retry, close };
}

/** The side questions, newest last, just above the message box. */
export function Asides({ list, agent, onRetry, onClose }: { list: Aside[]; agent: string; onRetry: (id: string) => void; onClose: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <div className="asides">
      {list.map((a) => (
        <AsideCard key={a.id} aside={a} agent={agent} onRetry={() => onRetry(a.id)} onClose={() => onClose(a.id)} />
      ))}
    </div>
  );
}

function AsideCard({ aside, agent, onRetry, onClose }: { aside: Aside; agent: string; onRetry: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const waiting = !aside.answer && !aside.error;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(aside.answer ?? "");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // the clipboard refused; nothing to undo
    }
  };
  return (
    <section className="aside-card" aria-label="Side question" aria-busy={waiting}>
      <header className="aside-head">
        <MessageCircleQuestion size={15} strokeWidth={1.75} aria-hidden="true" />
        <span className="aside-title">By the way</span>
        <span className="aside-note">Not part of the conversation</span>
        <span className="aside-acts">
          {aside.answer && (
            <button className="btn icon xs muted" onClick={copy} title="Copy the answer" aria-label="Copy the answer">
              {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
            </button>
          )}
          <button className="btn icon xs muted" onClick={onClose} title="Close" aria-label="Close the side question">
            <X size={14} strokeWidth={1.75} />
          </button>
        </span>
      </header>
      <p className="aside-question">{aside.question}</p>
      <div className="aside-answer" aria-live="polite">
        {aside.answer ? (
          <div className="a-prose">
            <Markdown text={aside.answer} />
          </div>
        ) : aside.error ? (
          <p className="aside-error">
            {aside.error}{" "}
            <button className="btn sm" onClick={onRetry}>
              <RotateCw size={13} strokeWidth={1.75} aria-hidden="true" /> Try again
            </button>
          </p>
        ) : (
          <p className="aside-waiting">{agent} is thinking about it…</p>
        )}
      </div>
    </section>
  );
}
