/**
 * Turns raw gps_tracker_events (heartbeats + start/stop) into a per-day
 * verdict: is a tracking gap a phone-side problem or an app-side one?
 */
export interface HealthEventRow {
  event: string;
  details: any;
  platform: string | null;
  occurred_at: string;
}

export type Side = "phone" | "app" | "unknown";
export interface Finding { side: Side; text: string }

export interface DayHealth {
  date: string; // yyyy-MM-dd (viewer's local day)
  heartbeats: number;
  starts: number;
  firstAt: string | null;
  lastAt: string | null;
  maxGapMin: number;
  platform: string | null;
  device: string | null;
  appVersion: string | null;
  findings: Finding[];
}

const dayOf = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export interface AttendanceDay { date: string; check_in_time: string | null; check_out_time: string | null }
export interface CoverageInput { attendance?: AttendanceDay[]; pointTimes?: string[] }
export interface CoverageGap { from: string; to: string; minutes: number; resumedByAppOpen: boolean }

export const SILENT_GAP_MIN = 30;
export const COVERAGE_GAP_MIN = 30;
export const NO_FIX_MIN = 15;

export function findingsFromHeartbeat(d: any, platform: string | null): Finding[] {
  const out: Finding[] = [];
  const web = !!platform && /web/i.test(platform) && !/native/i.test(platform);
  if (web) out.push({ side: "phone", text: "Using the web version (browser) — it cannot track in the background. Install/use the Android app." });
  if (d?.location_services === false) out.push({ side: "phone", text: "Phone location services were OFF." });
  if (d?.fg_location && d.fg_location !== "granted") out.push({ side: "phone", text: "Location permission not granted." });
  else if (d?.bg_location && d.bg_location !== "granted") out.push({ side: "phone", text: "Location is not set to 'Allow all the time'." });
  if (d?.precise === false) out.push({ side: "phone", text: "Precise location is OFF (approximate only)." });
  if (d?.battery_exempt === false) out.push({ side: "phone", text: "Battery optimisation is ON for the app (Android may stop it in the background)." });
  if (d?.notifications === false) out.push({ side: "phone", text: "Notifications are off (the tracking notification is hidden)." });
  if (d?.foreground_only === true) out.push({ side: "app", text: "Background watcher could not start; running screen-on tracking only." });
  if (d?.tracking_active && d?.watcher_alive === false && !web && !d?.foreground_only) out.push({ side: "app", text: "Tracking is active but the background watcher is not running." });
  if (typeof d?.queue === "number" && d.queue >= 20) out.push({ side: d.online === false ? "phone" : "app", text: `${d.queue} GPS points are waiting to upload${d.online === false ? " (phone offline)" : ""}.` });
  if (d?.tracking_active && typeof d?.last_fix_age_s === "number" && d.last_fix_age_s > NO_FIX_MIN * 60 && d.visible) {
    out.push({ side: "unknown", text: `Tracking active but no GPS fix for ${Math.round(d.last_fix_age_s / 60)} min.` });
  }
  return out;
}

const hmm = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * Works from data that always exists (check-in, GPS points, app restarts,
 * platform), so a day gives an answer even with no health snapshots.
 */
export function coverageFindings(
  att: AttendanceDay | undefined,
  points: string[],
  startTimes: string[],
  platform: string | null
): { findings: Finding[]; gaps: CoverageGap[] } {
  const findings: Finding[] = [];
  const gaps: CoverageGap[] = [];
  const web = !!platform && /web/i.test(platform) && !/native/i.test(platform);
  if (web) {
    findings.push({
      side: "phone",
      text: "This user is on the WEB version (browser). It cannot record location while the browser/app is in the background or the screen is locked, so gaps are expected. They need the Android app.",
    });
  }
  const pts = [...points].sort();
  const t = (iso: string) => new Date(iso).getTime();
  const checkIn = att?.check_in_time ?? null;
  const end = att?.check_out_time ?? null;
  if (checkIn && !pts.length) {
    findings.push({
      side: startTimes.length && !web ? "unknown" : "phone",
      text: `Checked in at ${hmm(checkIn)} but NO GPS points reached the server${startTimes.length ? ` (the tracker started ${startTimes.length} time${startTimes.length === 1 ? "" : "s"}, last ${hmm(startTimes[startTimes.length - 1])})` : " and the tracker never started"}.`,
    });
  }
  if (checkIn && pts.length) {
    const lead = (t(pts[0]) - t(checkIn)) / 60000;
    if (lead > 15) {
      findings.push({ side: "phone", text: `Tracking began ${Math.round(lead)} min after check-in (check-in ${hmm(checkIn)}, first point ${hmm(pts[0])}) — that stretch was never recorded.` });
    }
  }
  for (let i = 1; i < pts.length; i++) {
    const m = (t(pts[i]) - t(pts[i - 1])) / 60000;
    if (m > COVERAGE_GAP_MIN) {
      const resumed = startTimes.some((s) => Math.abs(t(s) - t(pts[i])) <= 3 * 60000);
      gaps.push({ from: pts[i - 1], to: pts[i], minutes: Math.round(m), resumedByAppOpen: resumed });
    }
  }
  const big = [...gaps].sort((a, b) => b.minutes - a.minutes).slice(0, 3);
  for (const g of big) {
    findings.push({
      side: web ? "phone" : g.resumedByAppOpen ? "phone" : "unknown",
      text: `No GPS points ${hmm(g.from)}–${hmm(g.to)} (${g.minutes >= 60 ? `${Math.floor(g.minutes / 60)}h ${g.minutes % 60}m` : `${g.minutes} min`})${g.resumedByAppOpen ? " — tracking resumed only when the app was reopened, so the phone had suspended/closed it in the background." : "."}`,
    });
  }
  if (gaps.length > 3) findings.push({ side: "unknown", text: `${gaps.length - 3} more gaps over ${COVERAGE_GAP_MIN} min.` });
  const lastPt = pts[pts.length - 1];
  const stop = end ?? null;
  if (checkIn && lastPt && stop && (t(stop) - t(lastPt)) / 60000 > COVERAGE_GAP_MIN) {
    findings.push({ side: web ? "phone" : "unknown", text: `Last GPS point ${hmm(lastPt)} but checked out at ${hmm(stop)} — the final ${Math.round((t(stop) - t(lastPt)) / 60000)} min were not recorded.` });
  }
  if (checkIn && !end && lastPt && (Date.now() - t(lastPt)) / 60000 > 120 && dayOf(checkIn) === dayOf(new Date().toISOString())) {
    findings.push({ side: "unknown", text: `Still checked in, but the last GPS point was at ${hmm(lastPt)} (${Math.round((Date.now() - t(lastPt)) / 3600000)}h ago).` });
  }
  return { findings, gaps };
}

export function summarizeTrackingHealth(rows: HealthEventRow[], extra: CoverageInput = {}): DayHealth[] {
  const byDay = new Map<string, HealthEventRow[]>();
  for (const r of rows) {
    const k = dayOf(r.occurred_at);
    byDay.set(k, [...(byDay.get(k) || []), r]);
  }
  // A checked-in day with no events at all must still get a verdict.
  for (const a of extra.attendance ?? []) if (a.check_in_time && !byDay.has(a.date)) byDay.set(a.date, []);
  const pointsByDay = new Map<string, string[]>();
  for (const p of extra.pointTimes ?? []) pointsByDay.set(dayOf(p), [...(pointsByDay.get(dayOf(p)) || []), p]);
  const days: DayHealth[] = [];
  for (const [date, list] of byDay) {
    const sorted = [...list].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    const hb = sorted.filter((r) => r.event === "tracker_heartbeat");
    const starts = sorted.filter((r) => r.event === "tracker_started").length;
    let maxGap = 0;
    for (let i = 1; i < hb.length; i++) {
      const g = (new Date(hb[i].occurred_at).getTime() - new Date(hb[i - 1].occurred_at).getTime()) / 60000;
      if (g > maxGap) maxGap = g;
    }
    const last = hb[hb.length - 1];
    const platform = last?.platform ?? sorted[sorted.length - 1]?.platform ?? rows[rows.length - 1]?.platform ?? null;
    const startTimes = sorted.filter((r) => r.event === "tracker_started").map((r) => r.occurred_at);
    const att = (extra.attendance ?? []).find((a) => a.date === date);
    const cov = coverageFindings(att, pointsByDay.get(date) ?? [], startTimes, platform);
    const findings: Finding[] = last ? findingsFromHeartbeat(last.details, platform) : [];
    // Settings-level findings cover "web" already; avoid repeating the same warning.
    const hasWeb = findings.some((f) => /web version/i.test(f.text));
    findings.push(...cov.findings.filter((f) => !(hasWeb && /WEB version/.test(f.text))));
    if (!hb.length) {
      findings.push({ side: "unknown", text: "Phone settings could not be read for this day: no health snapshots yet (the user's app/site has not been updated or opened since the log was added). The points above are what the data itself shows." });
    } else if (maxGap > SILENT_GAP_MIN) {
      findings.push({ side: "phone", text: `App went silent for up to ${Math.round(maxGap)} min — it was likely suspended/killed by the phone in the background.` });
    }
    if (starts >= 6) findings.push({ side: "phone", text: `Tracker was restarted ${starts} times — the app keeps being closed and reopened.` });
    const d = last?.details || {};
    days.push({
      date,
      heartbeats: hb.length,
      starts,
      firstAt: hb[0]?.occurred_at ?? null,
      lastAt: last?.occurred_at ?? null,
      maxGapMin: Math.round(maxGap),
      platform,
      device: d.model ? [d.manufacturer, d.model].filter(Boolean).join(" ") + (d.os_version ? ` · Android ${d.os_version}` : "") : null,
      appVersion: d.app_version ? `${d.app_version}${d.app_build ? ` (${d.app_build})` : ""}` : null,
      findings,
    });
  }
  return days.sort((a, b) => (a.date < b.date ? 1 : -1));
}
