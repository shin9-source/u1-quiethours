# U1 QuietHours 🌙

**Will tonight's Snapmaker U1 print keep the house awake — and what would a
quiet version cost in time?**

U1 QuietHours reads a sliced `.gcode`, simulates it against your quiet hours
(e.g. 22:00–07:00), and produces a **geometry-identical night version**:
inside the window it caps only feedrate (`F`), part-cooling fan (`M106 S`)
and acceleration (`M204 S`). Coordinates and extrusion are never changed —
that invariant is enforced by the test suite.

Everything runs locally (browser or Node CLI). Nothing is uploaded.

## Why

U1 owners already hand-roll this: a special overnight profile with
`SET_VELOCITY_LIMIT` in start G-code, restored in end G-code, because stock
500 mm/s travel and tool swaps are audible through apartment walls, and
200 mm/s is reported "very quiet". A static profile slows the *whole* print,
including the evening hours when nobody is asleep, and tells you nothing
about the time cost or how many audible tool swaps still land at 3 a.m.

QuietHours is time-of-day aware instead:

- caps apply **only inside your quiet window**, then restore automatically;
- the report states added minutes and the new finish time up front;
- toolchanges inside the window are **counted and warned about**, not hidden
  (a dock/undock stays audible; the tool never moves swaps across layers);
- two profiles: **Quiet** (travel 200, print 150 mm/s, fan 50%, accel 4000)
  and **Deep Quiet** (120 / 90 mm/s, fan 35%, accel 2500).

## Try it

Browser: serve this folder (`python3 -m http.server`) and open `index.html`.
The built-in sample is a synthetic 4-colour plate, labelled SAMPLE.

CLI:

```bash
node src/cli.mjs examples/sample-4colour.gcode --start=23:00 --out=quiet.gcode
node src/cli.mjs my-print.gcode --start=21:30 --quiet=22:00-07:00 --profile=deep
npm test   # 10 tests, node:test, zero dependencies
```

Sample result (synthetic file, start 23:00, Quiet profile): loud move
minutes **1.0 → 0.0** (relative proxy), **+4.3 min** added, 160 toolchanges
still inside the window and reported as such.

## How it works

- Modal G-code simulation: `G90/G91`, `M82/M83`, `G92`, modal feedrate,
  `M204` acceleration, `M106/M107` fan, `T0–T3` toolchanges, layer comments.
- Trapezoidal segment timing (planning estimate, not a firmware replica).
- A relative **noise proxy** ranks segments (speed, fan, acceleration);
  it is calibrated so stock 500 mm/s travel is loud and capped 200 mm/s
  travel is not, matching owner reports. It is **not** decibels.

## Honest limits

- **Not yet validated on physical U1 hardware.** The author does not own a
  U1 yet. Owner test reports (phone dB app at a fixed distance + a short
  print at each profile) are exactly what would calibrate the proxy.
- Fan caps can affect overhangs and bridging; 50% is a starting point.
- Tool swaps cannot be silenced by feedrate caps; if the count in your
  window is high, delaying the start may beat capping.
- Acceleration restore uses the last `M204` seen in the file
  (default 20000 mm/s², the U1 profile maximum) — check the header comment
  in the output before printing.

## License

MIT. Independent community project, not affiliated with Snapmaker.
AI coding assistance was used and is disclosed.
