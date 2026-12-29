// Status for sources that a Claude Duet scheduled task reads (scrape_sources
// method = 'claude_duet'). They are mode 'manual' so the Worker never runs them,
// but each run writes last_run_at / last_run_status / last_found / last_error.
// Judge them by that run, against their cadence, not by when an event was
// last approved (a monthly source would read "stale" between runs otherwise).

// Days a run may be late before it counts as missed. A little over one cycle,
// so a run that slips a day doesn't flag.
export function duetCadenceGraceDays(cadence) {
  const c = String(cadence || "").toLowerCase();
  if (c.startsWith("daily")) return 2;
  if (c.startsWith("weekly")) return 10;
  if (c.startsWith("monthly")) return 35;
  return 35;
}

export function isDuetSource(s) {
  return String(s && s.method || "") === "claude_duet";
}

// ageDays: whole days since last_run_at, or null if it never ran.
export function duetSourceStatus(s, ageDays) {
  const d = ageDays;
  const when = d === null ? "" : d === 0 ? " today" : ` ${d}d ago`;
  if (s.last_run_status === "error" || s.last_run_status === "partial_error") {
    return { status: "error", detail: `Claude run failed${when}` };
  }
  if (d === null) return { status: "stale", detail: "Claude task hasn't run yet" };
  const grace = duetCadenceGraceDays(s.cadence);
  if (d > grace) return { status: "stale", detail: `Claude task last ran${when}, expected ${s.cadence || "on schedule"}` };
  const found = s.last_found != null ? ` · ${s.last_found} found` : "";
  return { status: "fresh", detail: `Claude task ran${when}${found}` };
}
