#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { analyze } from "./quiet.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const opt = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=")[1] : dflt;
};
if (!file) {
  console.error("Usage: node src/cli.mjs <file.gcode> [--start=21:30] [--quiet=22:00-07:00] [--profile=quiet|deep] [--out=quiet.gcode]");
  process.exit(2);
}
const [qs, qe] = opt("quiet", "22:00-07:00").split("-");
const { gcode, report } = analyze(readFileSync(file, "utf8"), {
  start: opt("start", "21:30"), quietStartText: qs, quietEndText: qe,
  profile: opt("profile", "quiet"),
});
const out = opt("out", null);
if (out) writeFileSync(out, gcode);
console.log(JSON.stringify(report, null, 2));
if (out) console.error(`wrote ${out}`);
