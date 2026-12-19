import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyze, geometrySignature, inQuietWindow, parseClock, segmentSeconds } from "../src/quiet.mjs";

const sample = readFileSync(new URL("../examples/sample-4colour.gcode", import.meta.url), "utf8");

test("quiet window wraps midnight", () => {
  assert.equal(inQuietWindow(parseClock("23:30"), parseClock("22:00"), parseClock("07:00")), true);
  assert.equal(inQuietWindow(parseClock("03:00"), parseClock("22:00"), parseClock("07:00")), true);
  assert.equal(inQuietWindow(parseClock("12:00"), parseClock("22:00"), parseClock("07:00")), false);
  assert.equal(inQuietWindow(parseClock("07:00"), parseClock("22:00"), parseClock("07:00")), false);
});

test("geometry and extrusion are byte-identical in sequence", () => {
  const { gcode } = analyze(sample, { start: "21:30" });
  assert.deepEqual(geometrySignature(gcode), geometrySignature(sample));
});

test("loud minutes drop and duration grows inside the window", () => {
  const { report } = analyze(sample, { start: "23:00" });
  assert.ok(report.loudMinutesAfter < report.loudMinutesBefore,
    `${report.loudMinutesAfter} !< ${report.loudMinutesBefore}`);
  assert.ok(report.durationAfterMin > report.durationBeforeMin);
  assert.ok(report.cappedMoves > 0);
  assert.ok(report.cappedFans > 0);
});

test("no caps are applied outside the quiet window", () => {
  const short = "G90\nM83\nM204 S20000\nM106 S255\nG0 X200 Y200 F30000\nG1 X210 Y200 E2 F9000\n";
  const { gcode, report } = analyze(short, { start: "12:00" });
  assert.equal(report.cappedMoves, 0);
  assert.equal(report.cappedFans, 0);
  assert.match(gcode, /F30000/);
  assert.match(gcode, /M106 S255/);
});

test("feedrate caps respect travel vs print limits", () => {
  const g = "G90\nM83\nM204 S20000\nG0 X250 Y10 F30000\nG1 X260 Y10 E3 F18000\n";
  const { gcode } = analyze(g, { start: "23:00", profile: "quiet" });
  assert.match(gcode, /G0 X250 Y10 F12000/); // 200 mm/s travel cap
  assert.match(gcode, /G1 X260 Y10 E3 F9000/); // 150 mm/s print cap = 9000, unchanged value stays
});

test("toolchanges inside the window are counted and warned about", () => {
  const { report } = analyze(sample, { start: "23:00" });
  assert.equal(report.toolchanges, 160);
  assert.ok(report.quietToolchanges > 0);
  assert.ok(report.warnings.some((w) => w.includes("toolchange")));
});

test("accel cap is inserted and restored", () => {
  const { gcode } = analyze(sample, { start: "23:00" });
  assert.match(gcode, /M204 S4000 ; QuietHours accel cap/);
  assert.match(gcode, /M204 S20000 ; QuietHours accel restore/);
});

test("relative extrusion and G92 do not break accounting", () => {
  const g = "G91\nM83\nG1 X100 E1 F600\nG92 E0\nG1 X100 E1 F600\n";
  const { report } = analyze(g, { start: "12:00" });
  assert.equal(report.moves, 2);
  assert.ok(report.durationBeforeMin > 0);
});

test("segment time model is monotonic in feedrate", () => {
  assert.ok(segmentSeconds(100, 30000, 20000) < segmentSeconds(100, 6000, 20000));
  assert.equal(segmentSeconds(0, 30000, 20000), 0);
});

test("deep profile caps harder than quiet", () => {
  const q = analyze(sample, { start: "23:00", profile: "quiet" }).report;
  const d = analyze(sample, { start: "23:00", profile: "deep" }).report;
  assert.ok(d.durationAfterMin > q.durationAfterMin);
  assert.ok(d.loudMinutesAfter <= q.loudMinutesAfter);
});
