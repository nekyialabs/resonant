import type { SessionStatus } from "../../../server/protocol";

/** Whose move it is, most urgent first. Colours follow this, and so does the tab title. */
export type State = "approval" | "input" | "working";

export const STATE_LABEL: Record<State, string> = {
  approval: "Needs approval",
  input: "Your turn",
  working: "Working",
};

export function stateOf(status: SessionStatus | null | undefined, live: boolean): State | null {
  if (status === "waiting") return "approval";
  if (status === "running") return "working";
  if (live) return "input";
  return null;
}

export function StatusLabel({ state, className }: { state: State; className?: string }) {
  return (
    <span className={`status s-${state} ${state === "input" ? "" : "pulse"}${className ? ` ${className}` : ""}`}>
      <span className="dot" aria-hidden="true" />
      {STATE_LABEL[state]}
    </span>
  );
}
