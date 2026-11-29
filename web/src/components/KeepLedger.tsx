import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "./ui/toast";
import { I, PartError, Section, SheetView, dayName, daysBetween, plural, shift, weekdayName, word, type Act, type Socket } from "./keep-ui";
import { KeepQueued, hasCounts, useKeep, type CareKind, type LedgerResponse, type Part } from "../keep-api";
import { CARE, type Ctx, type RestKind } from "./keep-ledger-ui";
import { Strip, Ribbon, OtherLine, CareSheet } from "./KeepToday";
import { Open, Manage } from "./KeepOpen";
import { Feel, Spread, WeekLine, Weekly } from "./KeepPages";
import { Rest, Tally, Cycle, Pets, Rules, CountsSheet } from "./KeepRest";

// The Ledger, laid out as a day: the date, a greeting and a plain line, then each part in turn
// (KeepToday, KeepOpen, KeepPages, KeepRest), and the sheet that opens over it.

function useLedger(socket: Socket) {
  const keepApi = useKeep();
  const [day, setDay] = useState<string | null>(null);
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [error, setError] = useState("");
  const dayRef = useRef(day);
  dayRef.current = day;
  const refresh = useCallback(
    () =>
      keepApi
        .ledger(dayRef.current ?? undefined)
        .then((r) => {
          setData(r);
          setError("");
        })
        .catch((err: Error) => setError(err.message)),
    [keepApi],
  );
  useEffect(() => {
    void refresh();
  }, [day, refresh]);
  useEffect(() => socket.on((msg) => msg.type === "keep_changed" && void refresh()), [socket, refresh]);
  const act: Act = useCallback(
    (fn) =>
      fn()
        .then(() => refresh())
        .catch((err: Error) => {
          // Saved on this device until the machine is back (outbox.ts): done, as far as you're concerned.
          if (err instanceof KeepQueued) return void toast({ text: err.message, kind: "info" });
          toast({ text: err.message, kind: "error" });
          throw err;
        }),
    [refresh],
  );
  return { data, error, setDay, act, refresh };
}

type Sheet = { kind: "care"; care: CareKind } | { kind: RestKind | "weekly" | "manage" };

export function Ledger({ socket, onSettings }: { socket: Socket; onSettings: () => void }) {
  const keepApi = useKeep();
  const { data, error, setDay, act, refresh } = useLedger(socket);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const close = useCallback(() => setSheet(null), []);
  if (!data)
    return (
      <div className="bn-empty" role={error ? "alert" : undefined}>
        {error ? (
          <>
            {error}{" "}
            {/off on this machine/.test(error) && (
              <button className="linkish" onClick={onSettings}>
                Open Settings
              </button>
            )}
          </>
        ) : (
          "Opening the Ledger…"
        )}
      </div>
    );
  const d = data.ledger;
  const isToday = d.day === d.today;
  const labels = [...new Set([...(d.care ?? []).filter((e) => e.kind === "other" && e.label).map((e) => e.label!), ...(hasCounts(data.month) ? (data.month.custom ?? []).map((c) => c.label) : [])])];
  const ctx: Ctx = { d, name: data.agent, act, isToday, dayArg: isToday ? undefined : d.day, labels };
  const err = (p: Part) => d.errors.find((e) => e.part === p)?.error;
  const retry = () => void act(() => keepApi.reload());
  const hour = Number(d.now.slice(0, 2));
  const evening = isToday && hour >= 18;
  const sheetPart = (k: string): Part | null => (k === "pet" ? "pets" : k === "tally" || k === "cycle" || k === "rules" || k === "weekly" ? k : null);

  return (
    <div className="kp">
      <div className="kp-date" role="group" aria-label="Day">
        <button className="kp-step" aria-label="The day before" onClick={() => setDay(shift(d.day, -1))}>
          <ChevronLeft {...I} size={16} />
        </button>
        <span aria-live="polite">{dayName(d.day, true)}</span>
        <button className="kp-step" aria-label="The day after" disabled={isToday} onClick={() => setDay(shift(d.day, 1))}>
          <ChevronRight {...I} size={16} />
        </button>
        {!isToday && (
          <button className="kp-back" onClick={() => setDay(null)}>
            Back to today
          </button>
        )}
      </div>
      <h1 className="kp-greet">{isToday ? (hour < 12 ? "Good morning." : hour < 18 ? "Good afternoon." : "Good evening.") : `${weekdayName(d.day)}, looking back.`}</h1>
      <p className="kp-plain">{plainLine(ctx)}</p>
      {error && <p className="error small">{error}</p>}

      {err("today") ? <PartError text={err("today")!} onRetry={retry} /> : <Strip ctx={ctx} hour={hour} />}

      {err("care") ? (
        <PartError text={err("care")!} onRetry={retry} />
      ) : (
        <>
          <Ribbon ctx={ctx} onOpen={(k) => setSheet({ kind: "care", care: k })} />
          <OtherLine ctx={ctx} onOpen={() => setSheet({ kind: "care", care: "other" })} />
        </>
      )}

      <Section label={isToday ? "Still open" : "That day"}>
        {err("routines") || err("doors") ? <PartError text={(err("routines") ?? err("doors"))!} onRetry={retry} /> : <Open ctx={ctx} onManage={() => setSheet({ kind: "manage" })} />}
      </Section>

      <Section label={isToday ? "How today is" : "How it was"}>{err("care") ? <p className="kp-quiet">This needs the care log, above.</p> : <Feel ctx={ctx} />}</Section>

      <Section label={evening ? "Tonight's pages" : isToday ? "Today's pages" : "That day's pages"}>
        {err("pairs") ? <PartError text={err("pairs")!} onRetry={retry} /> : <Spread ctx={ctx} />}
      </Section>

      <Section label="This week">{err("weekly") ? <PartError text={err("weekly")!} onRetry={retry} /> : <WeekLine ctx={ctx} onOpen={() => setSheet({ kind: "weekly" })} />}</Section>

      <Section label="The rest of the Ledger">
        <Rest ctx={ctx} err={err} onOpen={(kind) => setSheet({ kind })} />
      </Section>

      {sheet && (
        <SheetView title={sheetTitle(sheet, ctx)} onClose={close}>
          {sheet.kind === "care" ? (
            err("care") ? (
              <PartError text={err("care")!} onRetry={retry} />
            ) : (
              <CareSheet ctx={ctx} kind={sheet.care} />
            )
          ) : sheet.kind === "manage" ? (
            <Manage ctx={ctx} />
          ) : sheet.kind === "counts" ? (
            <CountsSheet data={data} onRetry={() => void refresh()} />
          ) : sheetPart(sheet.kind) && err(sheetPart(sheet.kind)!) ? (
            <PartError text={err(sheetPart(sheet.kind)!)!} onRetry={retry} />
          ) : sheet.kind === "weekly" ? (
            <Weekly ctx={ctx} />
          ) : sheet.kind === "tally" ? (
            <Tally ctx={ctx} />
          ) : sheet.kind === "cycle" ? (
            <Cycle ctx={ctx} />
          ) : sheet.kind === "pet" ? (
            <Pets ctx={ctx} />
          ) : (
            <Rules ctx={ctx} />
          )}
        </SheetView>
      )}
    </div>
  );
}

function sheetTitle(s: Sheet, { d, isToday }: Ctx): string {
  switch (s.kind) {
    case "care":
      return `${CARE[s.care].label}, ${isToday ? "today" : dayName(d.day)}`;
    case "weekly":
      return "This week's question";
    case "tally":
      return "Tally";
    case "cycle":
      return "Cycle";
    case "pet":
      return d.pets?.[0]?.name ?? "Pet";
    case "rules":
      return "Our rules";
    case "counts":
      return "Counts";
    case "manage":
      return "Routines and doors";
  }
}

/** One or two plain sentences about the day, from what's kept. Never a score. */
function plainLine({ d, isToday, name }: Ctx): string {
  const out: string[] = [];
  const unseen = isToday ? (d.strip?.slips.filter((x) => !x.seen).length ?? 0) : 0;
  if (unseen) out.push(`${word(unseen)} ${plural(unseen, "slip")} from ${name}.`);
  if (d.routines && d.doors) {
    const total = d.routines.length + d.doors.length;
    const open = d.routines.filter((r) => r.status.state === "pending" || r.status.state === "later").length + d.doors.filter((x) => !x.tick).length;
    if (isToday && total) out.push(open ? `${word(open)} ${plural(open, "thing")} still open.` : "Nothing left open.");
    if (!isToday && total) {
      const done = d.routines.filter((r) => r.status.state === "done").length + d.doors.filter((x) => x.tick).length;
      const missed = d.routines.filter((r) => r.status.state === "missed").length;
      out.push(`${word(done)} done${missed ? `, ${word(missed, true)} missed` : ""}.`);
    }
  }
  if (d.care) {
    const glasses = d.care.filter((e) => e.kind === "water").reduce((a, e) => a + (e.value ?? 1), 0);
    out.push(glasses ? `${word(glasses)} ${plural(glasses, "glass", "glasses")} of water${isToday ? " so far" : ""}.` : isToday ? "No water yet." : "No water logged.");
  }
  if (isToday && d.pets) {
    for (const p of d.pets) {
      const next = p.due[0];
      if (!next?.due) continue;
      const n = daysBetween(d.today, next.due);
      if (n > 7) continue;
      const what = next.kind === "other" ? (next.note ?? "something") : next.kind;
      out.push(
        n < 0
          ? `${p.name}'s ${what} was due ${word(-n, true)} ${plural(-n, "day")} ago.`
          : n === 0
            ? `${p.name}'s ${what} is today.`
            : n === 1
              ? `${p.name}'s ${what} is tomorrow.`
              : `${p.name}'s ${what} is in ${word(n, true)} days.`,
      );
    }
  }
  return out.join(" ") || (isToday ? "A clean page so far." : "Nothing was kept that day.");
}
