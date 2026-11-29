import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { requireAuth } from "./auth.js";
import { agentName, keepSettings, setKeepSettings } from "./clod-settings.js";
import { Invalid, NotFound, type By } from "./home.js";
import { KeepStore, Unreadable } from "./keep.js";
import { once, onceId } from "./once.js";

// Keep, from the page. index.ts calls registerKeep before its /api 404 handler.
//
// Someone signed in to this machine, or a paired Resonant with its peer key passing a signed-in
// person's request through (/api/m/<id>/keep/...), so each machine's Keep can be opened from any
// of your Clods. A peer key already opens that machine's sessions, so this gives it nothing more.
// The records stay on this machine and are never copied anywhere. Off until turned on (here or
// from a paired Resonant's Settings › Keep); while off, everything but the switch answers 404.
//
//   GET    /api/keep/settings                  { on, shelves, note }; PATCH to change
//   GET    /api/keep/ledger?day=YYYY-MM-DD     the day, with 7 and 30 days of counts
//   POST   /api/keep/reload                    read the files again (after "couldn't read")
//   POST   /api/keep/care                      { kind, label?, value?, note?, day?, time? }; PATCH /api/keep/care/:id { value?, note?, label?, day?, time? }; DELETE /api/keep/care/:id
//   POST   /api/keep/routines                  { label, kind|null, from|null, to|null, days }; PATCH/DELETE /api/keep/routines/:id
//   POST   /api/keep/routines/:id/tick         { day?, time?, note?, value? }; POST /api/keep/routines/:id/untick { day? }
//   PUT    /api/keep/routines/:id/skip         { on, day?, note? }
//   POST   /api/keep/doors                     { label }; PATCH/DELETE /api/keep/doors/:id
//   PUT    /api/keep/doors/:id/tick            { done, day?, note?, time? }
//   PUT    /api/keep/doors/:id/greeting        { greeting } words that tick it from a message; "" turns it off
//   PUT    /api/keep/words                     { kind: win|true, text, day? } your own side
//   POST   /api/keep/tally                     { what, owes }; POST /api/keep/tally/:id/settle { how }; DELETE /api/keep/tally/:id
//   POST   /api/keep/rules                     { text }; PATCH/DELETE /api/keep/rules/:id
//   POST   /api/keep/cycle/start | /end        { day?, note? (start) }; PUT /api/keep/cycle/note { note }; PUT /api/keep/cycle/day { day?, flow?, symptoms?, mood?, energy?, note? }
//   POST   /api/keep/pets                      { name, kind?, born?, notes? }; PATCH /api/keep/pets/:id
//   POST   /api/keep/pets/:id/events           { kind, day?, note?, weightKg?, due? }; DELETE /api/keep/pet-events/:id
//   PUT    /api/keep/weekly/question           { question }; PUT /api/keep/weekly/answer { text }
//   GET    /api/keep/export                    everything, as one JSON file
//   POST   /api/keep/import[?check=1]          an export; adds what isn't here, overwrites nothing (check: says what it would do)
//
// Any write may carry ?once=<id> (once.ts): the page's own id for that tap, so when it sends the
// tap again because the answer got lost, the second copy gets the first one's answer and logs
// nothing. GET /settings says once: true, so the page knows this machine does that.

const YOU: By = { kind: "you" };

export function registerKeep(app: Express, store: KeepStore): void {
  const handle =
    (fn: (req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof Invalid) res.status(400).json({ error: err.message });
        else if (err instanceof NotFound) res.status(404).json({ error: err.message });
        else if (err instanceof Unreadable) res.status(503).json({ error: err.message, part: err.part });
        else if (err instanceof Error && (req.path.endsWith("/settings") || err.message.startsWith("Shelves"))) res.status(400).json({ error: err.message });
        else next(err);
      }
    };
  const on = (_req: Request, res: Response, next: NextFunction) => {
    if (keepSettings().on) return next();
    res.status(404).json({ error: "Keep is off on this machine. Turn it on in Settings › Keep." });
  };
  const body = (req: Request) => (req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {});
  const id = (req: Request) => String(req.params.id);
  const ok = (res: Response) => res.json({ ok: true });
  const r = express.Router();
  r.use(requireAuth);

  // A tap sent again with the same id: answered as the first time, and nothing more is written.
  r.use((req, res, next) => {
    const wid = req.method === "GET" || req.method === "HEAD" ? null : onceId(req.query.once);
    if (!wid) return next();
    const seen = once.seen(wid);
    if (seen) {
      // Still being written (the store is synchronous, so only a crash leaves one like this).
      if (seen.status === undefined) return res.json({ ok: true, again: true });
      return res.status(seen.status).json(seen.answer);
    }
    once.take(wid);
    const send = res.json.bind(res);
    res.json = (answer: unknown) => {
      // A refusal (400, 404) is kept too: the same tap would be refused the same way. A
      // failure (500s) is forgotten, so the tap can be tried again.
      if (res.statusCode < 500) once.answered(wid, res.statusCode, answer);
      else once.forget(wid);
      return send(answer);
    };
    res.on("finish", () => {
      if (res.statusCode >= 500) once.forget(wid);
    });
    next();
  });

  r.get("/settings", handle((_req, res) => res.json({ ...keepSettings(), once: true })));
  r.patch("/settings", handle((req, res) => res.json(setKeepSettings(body(req)))));

  r.use(on);

  r.get("/ledger", handle((req, res) => {
    const day = store.day(req.query.day, "you");
    const counts = (n: number) => {
      try {
        return store.counts(n, day.day);
      } catch (err) {
        if (err instanceof Unreadable) return { error: err.message };
        throw err;
      }
    };
    res.json({ ledger: day, agent: agentName(), week: counts(7), month: counts(30) });
  }));
  r.post("/reload", handle((_req, res) => res.json({ errors: store.reload() })));

  r.post("/care", handle((req, res) => res.json({ entry: store.logCare(body(req) as never, YOU) })));
  r.patch("/care/:id", handle((req, res) => res.json({ entry: store.editCare(id(req), body(req), YOU) })));
  r.delete("/care/:id", handle((req, res) => res.json({ entry: store.removeCare(id(req), YOU) })));

  r.post("/routines", handle((req, res) => res.json({ routine: store.addRoutine(body(req), YOU) })));
  r.patch("/routines/:id", handle((req, res) => res.json({ routine: store.editRoutine(id(req), body(req), YOU) })));
  r.delete("/routines/:id", handle((req, res) => res.json({ routine: store.retireRoutine(id(req), YOU) })));
  r.post("/routines/:id/tick", handle((req, res) => res.json({ entry: store.tickRoutine(id(req), body(req), YOU) })));
  r.post("/routines/:id/untick", handle((req, res) => res.json({ taken: store.untickRoutine(id(req), YOU, body(req).day) })));
  r.put("/routines/:id/skip", handle((req, res) => res.json({ mark: store.skipRoutine(id(req), body(req).on !== false, body(req), YOU) })));

  r.post("/doors", handle((req, res) => res.json({ door: store.addDoor(body(req).label, YOU) })));
  r.patch("/doors/:id", handle((req, res) => res.json({ door: store.renameDoor(id(req), body(req).label, YOU) })));
  r.delete("/doors/:id", handle((req, res) => res.json({ door: store.retireDoor(id(req), YOU) })));
  r.put("/doors/:id/greeting", handle((req, res) => res.json({ door: store.setDoorGreeting(id(req), body(req).greeting, YOU) })));
  r.put("/doors/:id/tick", handle((req, res) => res.json({ tick: store.tickDoor(id(req), body(req).done !== false, YOU, body(req).day, { note: body(req).note, time: body(req).time }) })));

  r.put("/words", handle((req, res) => res.json({ word: store.writeWord(body(req).kind, body(req).text, YOU, body(req).day) })));

  r.post("/tally", handle((req, res) => res.json({ owed: store.addOwed(body(req) as never, YOU) })));
  r.post("/tally/:id/settle", handle((req, res) => res.json({ owed: store.settleOwed(id(req), body(req).how, YOU) })));
  r.delete("/tally/:id", handle((req, res) => res.json({ owed: store.removeOwed(id(req), YOU) })));

  r.post("/rules", handle((req, res) => res.json({ rule: store.addRule(body(req).text, YOU) })));
  r.patch("/rules/:id", handle((req, res) => res.json({ rule: store.editRule(id(req), body(req).text, YOU) })));
  r.delete("/rules/:id", handle((req, res) => res.json({ rule: store.retireRule(id(req), YOU) })));

  r.post("/cycle/start", handle((req, res) => res.json({ period: store.startPeriod(body(req).day, YOU, body(req).note) })));
  r.put("/cycle/note", handle((req, res) => res.json({ period: store.notePeriod(body(req).note ?? null, YOU) })));
  r.post("/cycle/end", handle((req, res) => res.json({ period: store.endPeriod(body(req).day, YOU) })));
  r.put("/cycle/day", handle((req, res) => res.json({ day: store.logCycleDay(body(req), YOU) })));

  r.post("/pets", handle((req, res) => res.json({ pet: store.setPet(null, body(req), YOU) })));
  r.patch("/pets/:id", handle((req, res) => res.json({ pet: store.setPet(id(req), body(req), YOU) })));
  r.post("/pets/:id/events", handle((req, res) => res.json({ event: store.addPetEvent(id(req), body(req) as never, YOU) })));
  r.delete("/pet-events/:id", handle((req, res) => res.json({ event: store.removePetEvent(id(req), YOU) })));

  r.put("/weekly/question", handle((req, res) => res.json({ week: store.ask(body(req).question, YOU) })));
  r.put("/weekly/answer", handle((req, res) => {
    store.answer(body(req).text, YOU);
    ok(res);
  }));

  r.post("/slips/:id/seen", handle((req, res) => res.json({ slip: store.seeSlip(id(req), YOU) })));
  r.put("/slips/:id/heart", handle((req, res) => res.json({ slip: store.heartSlip(id(req), body(req).on !== false, YOU) })));
  r.put("/want", handle((req, res) => res.json({ want: store.setWant(body(req).text, YOU, body(req).day) })));
  r.post("/want/close", handle((req, res) => res.json({ want: store.closeWant(body(req).whose, body(req).how, YOU, body(req).day) })));

  r.get("/shelf", handle((_req, res) => res.json({ items: store.shelf(), agent: agentName() })));
  r.post("/shelf", handle((req, res) => res.json({ item: store.addShelf(body(req), YOU) })));
  r.patch("/shelf/:id", handle((req, res) => res.json({ item: store.editShelf(id(req), body(req), YOU) })));
  r.put("/shelf/:id/state", handle((req, res) => res.json({ item: store.moveShelf(id(req), body(req).state, YOU) })));
  r.put("/shelf/:id/thought", handle((req, res) => res.json({ item: store.thinkShelf(id(req), body(req).text, YOU) })));
  r.post("/shelf/:id/cooked", handle((req, res) => res.json({ item: store.cookedShelf(id(req), YOU, body(req).day) })));
  r.delete("/shelf/:id", handle((req, res) => res.json({ item: store.removeShelf(id(req), YOU) })));

  r.get("/stickers", handle((_req, res) => res.json({ ...store.stickerBook(), agent: agentName() })));
  r.post("/stickers", handle((req, res) => res.json({ sticker: store.giveSticker(body(req), YOU) })));
  r.delete("/stickers/:id", handle((req, res) => res.json({ sticker: store.takeBackSticker(id(req), YOU) })));
  r.put("/pages/:id/fill", handle((req, res) => res.json({ page: store.colour(id(req), body(req).shape, body(req).colour ?? null, YOU) })));

  r.get("/export", handle((_req, res) => {
    const b = store.bundle();
    res.setHeader("Content-Disposition", `attachment; filename="keep-${b.exportedAt.slice(0, 10)}.json"`);
    res.json(b);
  }));
  r.post("/import", handle((req, res) => res.json({ imported: store.importBundle(req.body, { check: req.query.check === "1" }) })));

  app.use("/api/keep", r);
}
