// U1 QuietHours core: time-of-day aware, geometry-preserving G-code planner.
// It never changes coordinates or extrusion. During the quiet window it only
// caps feedrate (F), part-cooling fan (M106 S) and acceleration (M204 S).

export const PROFILES = {
  quiet: { label: "Quiet", travelCapMmS: 200, printCapMmS: 150, fanCap: 0.5, accelCap: 4000 },
  deep: { label: "Deep Quiet", travelCapMmS: 120, printCapMmS: 90, fanCap: 0.35, accelCap: 2500 },
};

const WORD = /([A-Z])(-?\d+(?:\.\d+)?)/g;

export function parseClock(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text).trim());
  if (!m) throw new Error(`Bad clock "${text}", expected HH:MM`);
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`Bad clock "${text}"`);
  return h * 60 + min;
}

export function formatClock(minutes) {
  const t = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export function inQuietWindow(clockMinutes, quietStart, quietEnd) {
  const t = ((clockMinutes % 1440) + 1440) % 1440;
  if (quietStart === quietEnd) return false;
  return quietStart < quietEnd
    ? t >= quietStart && t < quietEnd
    : t >= quietStart || t < quietEnd; // wraps midnight, e.g. 22:00-07:00
}

function wordsOf(code) {
  const out = {};
  for (const m of code.matchAll(WORD)) out[m[1]] = Number(m[2]);
  return out;
}

// Trapezoidal segment time (seconds). Deliberately simple and explainable:
// it is a planning estimate, not a firmware motion-planner replica.
export function segmentSeconds(distanceMm, feedMmMin, accelMmS2) {
  if (distanceMm <= 0) return 0;
  const v = Math.max(feedMmMin, 1) / 60;
  const a = Math.max(accelMmS2, 1);
  return distanceMm >= (v * v) / a
    ? distanceMm / v + v / a
    : 2 * Math.sqrt(distanceMm / a);
}

// Relative noise proxy (NOT decibels). Owners can calibrate the caps; the
// proxy only ranks segments so "loud minutes" can be compared before/after.
export function noiseProxy(speedMmS, fan01, accelMmS2) {
  return (
    8 * Math.log10(1 + (speedMmS / 60) ** 2) +
    4 * fan01 +
    2 * Math.log10(Math.max(accelMmS2, 1) / 1000)
  );
}

// Calibrated so stock 500 mm/s travel at full fan is loud (~21), capped
// 200 mm/s travel at half fan is not (~12, matching owner reports that
// 200 mm/s is "very quiet"), and normal 150 mm/s printing sits below (~13.5).
const LOUD_PROXY = 14;

function simulate(lines, opts, transform) {
  const profile = PROFILES[opts.profile] ?? PROFILES.quiet;
  let x = 0, y = 0, z = 0, e = 0;
  let feed = 1500, accel = opts.defaultAccel, fan = 0;
  let absoluteE = true, absoluteXYZ = true;
  let clock = opts.startMinutes;
  let seconds = 0, loudSeconds = 0, loudMoveSeconds = 0, cappedMoves = 0, cappedFans = 0;
  let toolchanges = 0, quietToolchanges = 0, moves = 0;
  let accelCapped = false, lastAccel = null;
  const out = [];
  const layers = new Set();

  for (const raw of lines) {
    const semi = raw.indexOf(";");
    const code = (semi >= 0 ? raw.slice(0, semi) : raw).trim().toUpperCase();
    const comment = semi >= 0 ? raw.slice(semi) : "";
    const layerMatch = /LAYER[:_ ](\d+)/i.exec(comment);
    if (layerMatch) layers.add(Number(layerMatch[1]));
    if (!code) { out.push(raw); continue; }
    const w = wordsOf(code);
    const cmd = code.split(/\s+/)[0];
    const quiet = inQuietWindow(clock, opts.quietStart, opts.quietEnd);

    if (cmd === "G90") absoluteXYZ = true;
    if (cmd === "G91") absoluteXYZ = false;
    if (cmd === "M82") absoluteE = true;
    if (cmd === "M83") absoluteE = false;
    if (cmd === "G92") {
      if (w.X !== undefined) x = w.X;
      if (w.Y !== undefined) y = w.Y;
      if (w.Z !== undefined) z = w.Z;
      if (w.E !== undefined) e = w.E;
    }
    if (cmd === "M204" && w.S !== undefined) { accel = w.S; lastAccel = w.S; }
    if (/^T[0-3]$/.test(cmd)) {
      toolchanges++;
      if (quiet) quietToolchanges++;
      seconds += opts.toolchangeSeconds;
      clock += opts.toolchangeSeconds / 60;
      if (quiet) loudSeconds += opts.toolchangeSeconds; // swaps stay audible
      out.push(raw);
      continue;
    }
    if (cmd === "M106") {
      fan = w.S !== undefined ? Math.min(w.S, 255) / 255 : 1;
      if (transform && quiet && fan > profile.fanCap) {
        const capped = Math.round(profile.fanCap * 255);
        out.push(`M106 S${capped} ; QuietHours fan cap (was S${w.S ?? 255})`);
        fan = profile.fanCap;
        cappedFans++;
        continue;
      }
      out.push(raw);
      continue;
    }
    if (cmd === "M107") fan = 0;

    if (cmd === "G0" || cmd === "G1" || cmd === "G00" || cmd === "G01") {
      moves++;
      if (w.F !== undefined) feed = w.F;
      const nx = w.X !== undefined ? (absoluteXYZ ? w.X : x + w.X) : x;
      const ny = w.Y !== undefined ? (absoluteXYZ ? w.Y : y + w.Y) : y;
      const nz = w.Z !== undefined ? (absoluteXYZ ? w.Z : z + w.Z) : z;
      const dE = w.E !== undefined ? (absoluteE ? w.E - e : w.E) : 0;
      const dist = Math.hypot(nx - x, ny - y, nz - z) || Math.abs(dE);
      const printing = dE > 0;
      let effFeed = feed, effAccel = accel;

      if (transform) {
        if (quiet && !accelCapped && accel > profile.accelCap) {
          out.push(`M204 S${profile.accelCap} ; QuietHours accel cap`);
          accelCapped = true;
        } else if (!quiet && accelCapped) {
          out.push(`M204 S${lastAccel ?? opts.defaultAccel} ; QuietHours accel restore`);
          accelCapped = false;
        }
        if (accelCapped) effAccel = Math.min(accel, profile.accelCap);
        const cap = (printing ? profile.printCapMmS : profile.travelCapMmS) * 60;
        if (quiet && feed > cap) effFeed = cap;
      }

      const secs = segmentSeconds(dist, effFeed, effAccel);
      const speed = effFeed / 60;
      if (noiseProxy(speed, fan, effAccel) >= LOUD_PROXY) { loudSeconds += secs; loudMoveSeconds += secs; }
      seconds += secs;
      clock += secs / 60;
      x = nx; y = ny; z = nz;
      if (w.E !== undefined) e = absoluteE ? w.E : e + w.E;

      if (transform && effFeed !== feed) {
        cappedMoves++;
        const cappedLine = raw.replace(/F-?\d+(?:\.\d+)?/i, `F${Math.round(effFeed)}`);
        out.push(cappedLine === raw ? `${raw.split(";")[0].trim()} F${Math.round(effFeed)} ${comment}`.trim()
                                   : cappedLine);
        feed = effFeed; // modal feedrate now capped; later F words re-raise it
      } else {
        out.push(raw);
      }
      continue;
    }
    out.push(raw);
  }
  if (transform && accelCapped) {
    out.push(`M204 S${lastAccel ?? opts.defaultAccel} ; QuietHours accel restore (end)`);
  }
  return {
    out, seconds, loudSeconds, loudMoveSeconds, cappedMoves, cappedFans,
    toolchanges, quietToolchanges, moves, layers: layers.size,
    finishMinutes: clock,
  };
}

export function normalizeOpts(input = {}) {
  return {
    startMinutes: input.startMinutes ?? parseClock(input.start ?? "21:30"),
    quietStart: input.quietStart ?? parseClock(input.quietStartText ?? "22:00"),
    quietEnd: input.quietEnd ?? parseClock(input.quietEndText ?? "07:00"),
    profile: input.profile ?? "quiet",
    toolchangeSeconds: input.toolchangeSeconds ?? 8,
    defaultAccel: input.defaultAccel ?? 20000,
  };
}

export function analyze(text, input = {}) {
  const opts = normalizeOpts(input);
  const lines = String(text).split(/\r?\n/);
  const before = simulate(lines, opts, false);
  const after = simulate(lines, opts, true);
  const header = [
    "; U1 QuietHours output - geometry and extrusion unchanged",
    `; quiet window ${formatClock(opts.quietStart)}-${formatClock(opts.quietEnd)}, profile ${opts.profile}, start ${formatClock(opts.startMinutes)}`,
    "; only F (feedrate), M106 S (fan) and M204 S (accel) were capped inside the window",
  ];
  const warnings = [];
  if (after.quietToolchanges > 0) {
    warnings.push(
      `${after.quietToolchanges} toolchange(s) still fall inside the quiet window. ` +
      `A tool swap is a mechanical dock/undock and stays audible; consider delaying the start ` +
      `or accepting those clicks. QuietHours does not move toolchanges across layers.`);
  }
  warnings.push("Noise figures are a relative proxy for ranking segments, not measured decibels. " +
    "Validate caps on your own U1 with a short test print before an overnight job.");
  warnings.push("Fan caps can affect overhangs and bridging. The default 50% cap is a starting point, " +
    "not a quality guarantee for every material.");
  return {
    gcode: [...header, ...after.out].join("\n"),
    report: {
      profile: opts.profile,
      start: formatClock(opts.startMinutes),
      quietWindow: `${formatClock(opts.quietStart)}-${formatClock(opts.quietEnd)}`,
      moves: before.moves,
      layers: before.layers,
      toolchanges: before.toolchanges,
      quietToolchanges: after.quietToolchanges,
      durationBeforeMin: +(before.seconds / 60).toFixed(1),
      durationAfterMin: +(after.seconds / 60).toFixed(1),
      addedMinutes: +((after.seconds - before.seconds) / 60).toFixed(1),
      finishBefore: formatClock(before.finishMinutes),
      finishAfter: formatClock(after.finishMinutes),
      loudMinutesBefore: +(before.loudSeconds / 60).toFixed(1),
      loudMinutesAfter: +(after.loudSeconds / 60).toFixed(1),
      loudMoveMinutesBefore: +(before.loudMoveSeconds / 60).toFixed(1),
      loudMoveMinutesAfter: +(after.loudMoveSeconds / 60).toFixed(1),
      cappedMoves: after.cappedMoves,
      cappedFans: after.cappedFans,
      warnings,
    },
  };
}

// Invariant check used by tests and offered to users: the sequence of
// coordinates and extrusion words must be identical before/after.
export function geometrySignature(text) {
  const sig = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const code = raw.split(";")[0].trim().toUpperCase();
    if (!/^G0?1?\b/.test(code) && !/^G0\b/.test(code)) continue;
    const w = wordsOf(code);
    sig.push([w.X ?? "", w.Y ?? "", w.Z ?? "", w.E ?? ""].join(","));
  }
  return sig;
}
