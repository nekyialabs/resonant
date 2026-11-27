// "Tool calls in chat": how much of Claude's work the conversation shows. Saved per device,
// like the theme, so a phone can stay quiet while the desk shows every step.

import { useEffect, useState } from "react";
import type { ToolCalls } from "./transcript";

const KEY = "clod-tool-calls";
const EVENT = "clod-tool-calls";

export const TOOL_CALLS: { id: ToolCalls; label: string; hint: string }[] = [
  { id: "all", label: "Show all", hint: "Every command, edit and search, folded under each reply." },
  { id: "failed", label: "Hide successful", hint: "Only steps that are running or went wrong." },
  { id: "final", label: "Final reply only", hint: "Just the replies, with one line for what's happening now." },
];

export function readToolCalls(): ToolCalls {
  try {
    const v = localStorage.getItem(KEY);
    return v === "failed" || v === "final" ? v : "all";
  } catch {
    return "all";
  }
}

export function setToolCalls(value: ToolCalls) {
  try {
    if (value === "all") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, value);
  } catch {
    // private window: this visit only
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: value }));
}

/** The setting, kept in step with Settings and with other tabs. */
export function useToolCalls(): [ToolCalls, (value: ToolCalls) => void] {
  const [value, setValue] = useState<ToolCalls>(readToolCalls);
  useEffect(() => {
    const here = (e: Event) => setValue((e as CustomEvent<ToolCalls>).detail);
    const other = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) setValue(readToolCalls());
    };
    window.addEventListener(EVENT, here);
    window.addEventListener("storage", other);
    return () => {
      window.removeEventListener(EVENT, here);
      window.removeEventListener("storage", other);
    };
  }, []);
  return [value, setToolCalls];
}
