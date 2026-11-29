import { useState } from "react";
import { Droplet, Footprints, Moon, Pill, Shapes, ShowerHead, Sparkle, Toothbrush, Utensils, type LucideIcon } from "lucide-react";
import type { Act } from "./keep-ui";
import { type CareKind, type LedgerDay } from "../keep-api";

// What the Ledger's parts share: the care kinds' names and icons, what each part is handed
// (Ctx), and the one-line form.

export const CARE: Record<CareKind, { label: string; short: string; Icon: LucideIcon }> = {
  meal: { label: "Meals", short: "meals", Icon: Utensils },
  water: { label: "Water", short: "water", Icon: Droplet },
  sleep: { label: "Sleep", short: "sleep", Icon: Moon },
  shower: { label: "Shower", short: "shower", Icon: ShowerHead },
  hygiene: { label: "Hygiene", short: "hygiene", Icon: Toothbrush },
  movement: { label: "Movement", short: "moving", Icon: Footprints },
  medication: { label: "Medication", short: "meds", Icon: Pill },
  other: { label: "Other care", short: "other", Icon: Shapes },
  energy: { label: "Energy", short: "energy", Icon: Sparkle },
  wellbeing: { label: "Wellbeing", short: "wellbeing", Icon: Sparkle },
  mood: { label: "Mood", short: "mood", Icon: Sparkle },
};

export interface Ctx {
  d: LedgerDay;
  name: string;
  act: Act;
  isToday: boolean;
  /** The day to send with a write: nothing for today, the day itself when looking back. */
  dayArg: string | undefined;
  /** Labels of your own care kinds ("other") from the last 30 days, for picking one again. */
  labels: string[];
}

export type RestKind = "tally" | "cycle" | "pet" | "rules" | "counts";

/** One line of words, for a door's tick. */
export function LineForm({ placeholder, label, submit, initial = "", onSubmit, onCancel }: { placeholder: string; label: string; submit: string; initial?: string; onSubmit: (line: string) => Promise<unknown>; onCancel?: () => void }) {
  const [line, setLine] = useState(initial);
  return (
    <form
      className="kp-add kp-open-more"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(line.trim());
      }}
    >
      <input className="field" autoFocus placeholder={placeholder} aria-label={label} value={line} onChange={(e) => setLine(e.target.value)} maxLength={200} />
      {onCancel && (
        <button className="btn sm ghost" type="button" onClick={onCancel}>
          Cancel
        </button>
      )}
      <button className="btn sm primary" type="submit">
        {submit}
      </button>
    </form>
  );
}
