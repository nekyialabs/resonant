import type { CloudVoiceInfo } from "../api";
import type { CloudModel } from "../../../server/protocol";
import type { SelectOption } from "../components/ui/Select";

// The cloud voice (OpenRouter, server/cloud-voice.ts) in Settings › Hearing: the model pickers and
// this month's use. The rows themselves are in Hearing.tsx, Speaking.tsx and VoiceKeys.tsx.

/** "$0.09 an hour", "$13 per million characters": a model's rough price, for the picker. */
function price(m: CloudModel): string | undefined {
  if (m.perHour !== undefined) return `about $${m.perHour.toFixed(2)} an hour`;
  if (m.perMillionChars !== undefined) return `$${m.perMillionChars} per million characters`;
  return undefined;
}

/** The offered models, and the chosen one when it isn't among them (any OpenRouter id works). */
export function modelOptions(models: CloudModel[], current: string): SelectOption[] {
  const opts: SelectOption[] = models.map((m) => ({ value: m.id, label: m.label, sub: price(m) }));
  if (current && !models.some((m) => m.id === current)) opts.push({ value: current, label: current });
  return opts;
}

const hours = (seconds: number) => (seconds < 360 ? `${Math.round(seconds / 60)} min` : `${(seconds / 3600).toFixed(1)} h`);

/** "This month: $0.42. 1.3 h written down, 40 min listened to, 12,400 characters spoken." */
export function usageLine(c: CloudVoiceInfo): string {
  const u = c.usage;
  const bits = [
    u.words.seconds ? `${hours(u.words.seconds)} written down` : "",
    u.listening.seconds ? `${hours(u.listening.seconds)} listened to` : "",
    u.songs?.seconds ? `${hours(u.songs.seconds)} of songs heard` : "",
    u.speaking.characters ? `${u.speaking.characters.toLocaleString("en")} characters spoken` : "",
  ].filter(Boolean);
  const cap = c.capUsd !== null ? ` of a $${c.capUsd} cap${c.capReached ? ", reached: everything is done here until next month" : ""}` : "";
  return `This month: $${c.spentUsd.toFixed(2)}${cap}.${bits.length ? ` ${bits.join(", ")}.` : " Nothing sent yet."}`;
}
