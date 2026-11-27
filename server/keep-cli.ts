import path from "node:path";
import { KeepStore } from "./keep.js";

// npm run keep -- export <folder>   one plain JSON file per part of Keep, and a README
// npm run keep -- import <folder>   reads them back: adds what isn't here, overwrites nothing
//
// Run it on the machine whose Keep it is, from Clod's folder. Clod can keep running meanwhile;
// an import shows on the page the next time it reads (Try again, or a restart).

const [cmd, dir] = process.argv.slice(2);
if ((cmd !== "export" && cmd !== "import") || !dir) {
  console.error("Use: npm run keep -- export <folder>   or   npm run keep -- import <folder>");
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
  for (const r of store.importBundle(KeepStore.readFolder(where))) console.log(`${r.part}: ${r.added} added, ${r.kept} already here`);
}
