import fs from "node:fs";
import path from "node:path";
import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// The speed bench: how quickly a conversation opens, and how much work the page does while
// Claude works in it, at two sizes. Run it with `npm run perf` (after `npm run build`), once on
// main and once on a branch, and compare the two (scripts/perf.mjs prints the difference).
//
// Sizes, after OpenCode Rune's bench: small is a 5-turn conversation, big a 400-turn one (2,400
// saved lines) with every earlier message shown. Each is measured on a desktop and with the CPU
// slowed 4x, about a phone.
//
// It only measures. It never fails on a number, and the normal page tests skip it: a busy
// computer gives different numbers, so compare two runs made on the same one.

test.skip(!process.env.RESONANT_PERF, "The speed bench runs with npm run perf");
test.skip(({ browserName }) => browserName !== "chromium", "CPU throttling needs Chromium");
test.describe.configure({ mode: "serial" });

const SIZES = [
  { name: "small", turns: 5 },
  { name: "big", turns: 400 },
] as const;
const CPU = [
  { name: "desktop", rate: 1 },
  { name: "phone-class", rate: 4 },
] as const;
const OPENS = 3;
const TURNS = 3;
const STEPS = 20;

/** The page's milestones (web/src/perfMarks.ts), ms from when the page started loading. */
const MILESTONES = ["clod:boot", "clod:first-frame", "clod:ready", "clod:messages", "clod:live"] as const;

type Numbers = Record<string, number>;
const results: Record<string, Numbers> = {};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const round = (n: number) => Math.round(n * 10) / 10;

/** Chromium's own counters: time spent running script, laying out and styling, in ms. */
async function cpu(cdp: CDPSession): Promise<Numbers> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const get = (name: string) => (metrics.find((m) => m.name === name)?.value ?? 0) * 1000;
  return { script: get("ScriptDuration"), layout: get("LayoutDuration"), style: get("RecalcStyleDuration"), task: get("TaskDuration") };
}
const minus = (a: Numbers, b: Numbers): Numbers => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] - (b[k] ?? 0)]));

/** Open the session again from scratch and read when each milestone came. */
async function open(page: Page): Promise<Numbers> {
  await page.reload();
  await page.waitForFunction((names) => names.every((n) => performance.getEntriesByName(n, "mark").length), [...MILESTONES], { timeout: 60_000, polling: 100 });
  return page.evaluate(
    (names) => Object.fromEntries(names.map((n) => [n.replace("clod:", ""), performance.getEntriesByName(n, "mark")[0].startTime])),
    [...MILESTONES],
  );
}

/** Watch frames and long tasks from now until `done` shows. */
async function watchFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __perf: { frames: number[]; tasks: number[]; on: boolean } };
    const b = (w.__perf = { frames: [], tasks: [], on: true });
    new PerformanceObserver((list) => {
      if (b.on) for (const e of list.getEntries()) b.tasks.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
    let last = performance.now();
    const tick = (t: number) => {
      if (!b.on) return;
      b.frames.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Numbers> => {
    const b = await page.evaluate(() => {
      const w = window as unknown as { __perf: { frames: number[]; tasks: number[]; on: boolean } };
      w.__perf.on = false;
      return w.__perf;
    });
    return {
      worstFrame: Math.max(0, ...b.frames.slice(1)),
      slowFrames: b.frames.slice(1).filter((f) => f > 50).length,
      blocked: b.tasks.reduce((a, x) => a + Math.max(0, x - 50), 0),
    };
  };
}

/** One working turn (STEPS tool calls, each with its result, then a reply): the page's work while it runs. */
async function workingTurn(page: Page, cdp: CDPSession): Promise<Numbers> {
  // Waits by looking at the newest reply only: matching text across every message, as a locator
  // would, costs more than the page's own work in a big conversation and would swamp it.
  const replies = () => page.evaluate(() => document.querySelectorAll(".column > .a-msg").length);
  const before = await replies();
  // The message box by its class: finding it by its role reads every row's role, which in a big
  // conversation is more work than the page does.
  const box = page.locator(".composer-wrap textarea").first();
  await box.fill(`bench steps ${STEPS} 100`);
  const frames = await watchFrames(page);
  const start = await cpu(cdp);
  await box.press("Enter");
  await page.waitForFunction(
    ({ before, said }) => {
      const all = document.querySelectorAll(".column > .a-msg");
      return all.length > before && Boolean(all[all.length - 1].textContent?.includes(said));
    },
    { before, said: `Went through ${STEPS} steps.` },
    { timeout: 60_000, polling: 250 },
  );
  // The turn's last update lands with the reply: let its frame finish.
  await page.waitForTimeout(300);
  const used = minus(await cpu(cdp), start);
  const f = await frames();
  return { ...used, ...f };
}

for (const size of SIZES) {
  test(`speed: ${size.name} conversation (${size.turns} turns)`, async ({ page }) => {
    test.setTimeout(600_000);
    await signIn(page);
    await page.getByRole("button", { name: "New session" }).first().click();
    const box = page.getByPlaceholder("Describe what you want Claude to do");
    await box.fill(`bench seed ${size.turns}`);
    await box.press("Enter");
    await expect(page.getByText("Seeded.")).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");

    for (const c of CPU) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: c.rate });
      const key = `${size.name} · ${c.name}`;
      const out: Numbers = {};

      // Opening it.
      const opens: Numbers[] = [];
      for (let i = 0; i < OPENS; i++) opens.push(await open(page));
      for (const m of Object.keys(opens[0])) out[`open: ${m}`] = median(opens.map((o) => o[m]));

      // Every earlier message shown, as someone reading back through a long conversation would.
      const more = page.getByRole("button", { name: /Show \d+ earlier messages?/ });
      const presses: number[] = [];
      const pressCpu: Numbers[] = [];
      while (await more.count()) {
        const done = await page.evaluate(() => performance.getEntriesByName("clod:earlier", "measure").length);
        const start = await cpu(cdp);
        await more.click();
        await page.waitForFunction((n) => performance.getEntriesByName("clod:earlier", "measure").length > n, done, { timeout: 60_000, polling: 50 });
        pressCpu.push(minus(await cpu(cdp), start));
        presses.push(await page.evaluate(() => performance.getEntriesByName("clod:earlier", "measure").at(-1)!.duration));
      }
      if (presses.length) {
        out["show earlier: presses"] = presses.length;
        out["show earlier: median press, ms"] = median(presses);
        out["show earlier: last press, ms"] = presses[presses.length - 1];
        out["show earlier: script+layout, last press, ms"] =
          pressCpu[pressCpu.length - 1].script + pressCpu[pressCpu.length - 1].layout + pressCpu[pressCpu.length - 1].style;
      }
      out["rows shown"] = await page.locator(".column > *").count();

      // Claude working in it.
      const turns: Numbers[] = [];
      for (let i = 0; i < TURNS; i++) turns.push(await workingTurn(page, cdp));
      for (const m of Object.keys(turns[0])) out[`working turn: ${m}`] = median(turns.map((t) => t[m]));

      results[key] = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, round(v)]));
      console.log(`[perf] ${key} ${JSON.stringify(results[key])}`);
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });
}

test.afterAll(() => {
  const file = process.env.RESONANT_PERF_OUT;
  if (!file || !Object.keys(results).length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Merged into what's there, so the two sizes can be run apart.
  const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  fs.writeFileSync(file, JSON.stringify({ ...before, ...results }, null, 2) + "\n");
});
