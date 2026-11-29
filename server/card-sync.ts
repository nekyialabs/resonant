import fs from "node:fs";
import { call, pairedMachines } from "./machines.js";
import { sameCard, type Card, type HomeFile, type HomeStore } from "./home.js";

// Your Home card is the same on every machine. The rest of Home stays with each machine.
//
// Each Resonant shares the card with the machines it holds a key to (the ones you added under
// Machines). It hears about changes over the socket it already keeps open to each of them for
// notifications, so nothing polls:
//
//   - your card changes here          → send it to every paired machine
//   - a paired machine says "home_card" → fetch its card, merge, and pass any news on
//   - the socket to a machine (re)opens → the same, since either side may have changed meanwhile
//
// Merging is per part (each field and the selfie): the newer change wins, a clear included,
// so a machine that was off loses nothing it changed and doesn't bring back what you cleared.
// The selfie's picture travels before the card that names it.

/** What sharing needs from another machine. machinePeer() makes one that speaks HTTP. */
export interface CardPeer {
  id: string;
  name: string;
  getCard(): Promise<Card>;
  /** The picture behind a selfie, from that machine. */
  getFile(file: HomeFile): Promise<Buffer>;
  /** Give that machine a picture under the same id, before a card that names it. */
  putFile(file: HomeFile, data: Buffer): Promise<void>;
  /** Give that machine the card; it merges it with its own and answers with the result. */
  putCard(card: Card): Promise<Card>;
}

export class CardSync {
  /** Machines being synced now, and whether another round is wanted after. */
  private readonly running = new Map<string, { again: boolean; done: Promise<void> }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: HomeStore,
    private readonly peers: () => CardPeer[] = () => pairedMachines().map(machinePeer),
    private readonly log: (message: string) => void = (m) => console.error(`[card] ${m}`),
  ) {}

  /** Your card changed here: tell every paired machine, a moment later so a burst is one round. */
  changed(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncAll();
    }, 200);
    this.timer.unref?.();
  }

  async syncAll(): Promise<void> {
    await Promise.all(this.peers().map((p) => this.sync(p)));
  }

  /** Sync with one paired machine by id (it said its card changed, or it came back). */
  async syncWith(id: string): Promise<void> {
    const peer = this.peers().find((p) => p.id === id);
    if (peer) await this.sync(peer);
  }

  /** One machine at a time per peer; a change during a round asks for one more round. */
  private sync(peer: CardPeer): Promise<void> {
    const busy = this.running.get(peer.id);
    if (busy) {
      busy.again = true;
      return busy.done;
    }
    const entry = { again: false, done: Promise.resolve() };
    entry.done = (async () => {
      try {
        do {
          entry.again = false;
          await this.round(peer).catch((err) => this.log(`Couldn't share your card with ${peer.name}: ${err instanceof Error ? err.message : String(err)}`));
        } while (entry.again);
      } finally {
        this.running.delete(peer.id);
      }
    })();
    this.running.set(peer.id, entry);
    return entry.done;
  }

  private async round(peer: CardPeer): Promise<void> {
    const theirs = await peer.getCard();
    const merged = this.store.mergedCard(theirs);
    // Theirs has something newer: bring its picture first, then take it in here.
    if (!sameCard(merged, this.store.get().card)) {
      if (merged.selfie && !this.store.filePath(merged.selfie.id)) this.store.saveFileAs(merged.selfie, await peer.getFile(merged.selfie));
      this.store.adoptCard(theirs); // tells the other machines through onCardChange
    }
    // Ours has something newer: send the picture first, then the card.
    if (!sameCard(merged, theirs)) {
      if (merged.selfie && merged.selfie.id !== theirs.selfie?.id) {
        const p = this.store.filePath(merged.selfie.id);
        if (p) await peer.putFile(merged.selfie, await fs.promises.readFile(p));
      }
      await peer.putCard(merged);
    }
  }
}

/** A paired machine, reached with the key this one holds for it. */
export function machinePeer(machine: { id: string; name: string; url: string; key: string }): CardPeer {
  const ok = async (res: Response) => {
    if (res.ok) return res;
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `It answered ${res.status}`);
  };
  const json = { "content-type": "application/json" };
  return {
    id: machine.id,
    name: machine.name,
    getCard: async () => ((await (await ok(await call(machine, "/api/home/card"))).json()) as { card: Card }).card,
    getFile: async (file) => Buffer.from(await (await ok(await call(machine, `/api/home/files/${encodeURIComponent(file.id)}`))).arrayBuffer()),
    putFile: async (file, data) => {
      const q = new URLSearchParams({ name: file.name });
      await ok(await call(machine, `/api/home/card/files/${encodeURIComponent(file.id)}?${q}`, { method: "PUT", headers: { "content-type": file.mime }, body: new Uint8Array(data) }));
    },
    putCard: async (card) =>
      ((await (await ok(await call(machine, "/api/home/card/shared", { method: "PUT", headers: json, body: JSON.stringify({ card }) }))).json()) as { card: Card }).card,
  };
}
