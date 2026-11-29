// Pair this machine with another Resonant.
//
//   npm run pair                 print a one-time pairing link (lasts 10 minutes)
//   npm run pair -- list         machines holding a key to this one
//   npm run pair -- revoke <id>  stop one of them getting in
//
// Paste the link into "Add machine" on the Resonant you want to reach this machine from.

import { execFileSync } from "node:child_process";
import { config } from "./config.js";
import { createPairingCode, peerKeys, revokePeerKey } from "./peers.js";

/** This machine's Tailscale HTTPS name, if Tailscale is up. */
function tailscaleName(): string | null {
  try {
    const out = execFileSync("tailscale", ["status", "--json"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    const name = (JSON.parse(out) as { Self?: { DNSName?: string } }).Self?.DNSName;
    return name ? name.replace(/\.$/, "") : null;
  } catch {
    return null;
  }
}

function address(): string {
  if (process.env.RESONANT_PUBLIC_URL) return process.env.RESONANT_PUBLIC_URL.replace(/\/+$/, "");
  const name = tailscaleName();
  if (name) return `https://${name}`;
  return `http://<this machine's address>:${config.port}`;
}

const [command, arg] = process.argv.slice(2);

if (!command) {
  if (!config.password) {
    console.error("Set APP_PASSWORD in .env first. Resonant won't answer anything, pairing included, without one.");
    process.exit(1);
  }
  const { code, expiresAt } = createPairingCode();
  const link = `${address()}/#pair=${code}`;
  const until = new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  console.log(`\nPairing link (one use, until ${until}):\n\n  ${link}\n`);
  console.log("On the Resonant you want to reach this machine from, open Machines (click the machine name at the bottom of the sidebar, or Ctrl K > Machines), paste it and choose Pair.");
  if (link.includes("<")) console.log("Replace <this machine's address> with an address the other machine can reach, or set RESONANT_PUBLIC_URL in .env.");
  else if (!process.env.RESONANT_PUBLIC_URL) console.log("This assumes `tailscale serve` passes that address to Resonant. If not, set RESONANT_PUBLIC_URL in .env.");
  console.log("Treat the link like a password until it's used.\n");
} else if (command === "list") {
  const keys = peerKeys();
  if (!keys.length) console.log("No other machine holds a key to this one.");
  for (const k of keys) {
    const used = k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "never";
    console.log(`${k.id}  ${k.name}  (paired ${new Date(k.createdAt).toLocaleDateString()}, last used ${used})`);
  }
} else if (command === "revoke" && arg) {
  console.log(revokePeerKey(arg) ? `Revoked ${arg}. That machine can't get in any more.` : `No key with id ${arg}. See: npm run pair -- list`);
} else {
  console.log("Usage: npm run pair | npm run pair -- list | npm run pair -- revoke <id>");
  process.exit(1);
}
