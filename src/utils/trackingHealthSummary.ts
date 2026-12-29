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

export const SILENT_GAP_MIN = 30;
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

export function summarizeTrackingHealth(rows: HealthEventRow[]): DayHealth[] {
  const byDay = new Map<string, HealthEventRow[]>();
  for (const r of rows) {
    const k = dayOf(r.occurred_at);
    byDay.set(k, [...(byDay.get(k) || []), r]);
  }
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
    const platform = last?.platform ?? sorted[sorted.length - 1]?.platform ?? null;
    const findings: Finding[] = last ? findingsFromHeartbeat(last.details, platform) : [];
    if (!hb.length) {
      findings.push({ side: "unknown", text: "No health snapshots this day (older app version, app never opened, or app killed before the first one)." });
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
