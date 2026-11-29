import path from "node:path";
import { Invalid } from "./home.js";
import { KeepStore } from "./keep.js";

// npm run keep -- export <folder>   one plain JSON file per part of Keep, and a README
// npm run keep -- check <folder>    what an import would do, without writing anything
// npm run keep -- import <folder>   reads them back: adds what isn't here, overwrites nothing
//
// Run it on the machine whose Keep it is, from Resonant's folder. Resonant can keep running meanwhile:
// it reads a part of Keep again whenever its file has changed on disk, so its next write builds
// on what came in rather than putting its older copy back, and the page shows the import the
// next time it reads.
//
// Every record that comes in passes the same checks as the page and the agent's tools. If any
// fails, nothing comes in and the problems are listed. A second win or true thing for the same
// day and side (and the like) is left out and named.

const [cmd, dir] = process.argv.slice(2);
if ((cmd !== "export" && cmd !== "import" && cmd !== "check") || !dir) {
  console.error("Use: npm run keep -- export <folder>   or   npm run keep -- check <folder>   or   npm run keep -- import <folder>");
  process.exit(2);
}
const store = new KeepStore();
const broken = store.errors();
if (broken.length) {
  for (const e of broken) console.error(e.error);
  process.exit(1);
}
const where = path.resolve(dir);
if (cmd === "export") {
  const files = store.exportTo(where);
  console.log(`Wrote ${files.length} files to ${where}`);
} else {
  try {
    const report = store.importBundle(KeepStore.readFolder(where), { check: cmd === "check" });
    if (cmd === "check") console.log("Checked only: nothing was written. An import would do this:");
    for (const r of report) {
      console.log(
        `${r.part}: ${r.added} ${cmd === "check" ? "to add" : "added"}, ${r.kept} already here${r.skipped.length ? `, ${r.skipped.length} left out` : ""}`,
      );
      for (const s of r.skipped) console.log(`  left out ${r.part}.${s.list} ${s.id}: ${s.why}`);
    }
  } catch (err) {
    if (!(err instanceof Invalid)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}
