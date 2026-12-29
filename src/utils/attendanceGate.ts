/**
 * Attendance-window gating for GPS points (Day Tracking).
 *
 * Source of truth for tracking windows is the `attendance` table
 * (check_in_time / check_out_time) — activity_sessions is unused.
 *
 * Rules (preserving the Aug-27/28 fixes):
 *  - A point whose date has NO attendance row is kept unconditionally —
 *    missing attendance must never blank the trail.
 *  - A grace window absorbs the minutes between the first location fix and
 *    the check-in write (and the same at check-out).
 *  - An open session (no checkout) extends to infinity, and still admits
 *    next-day points (overnight shifts) via the carryover rule.
 *  - Windows are date-scoped: a CLOSED session on day A can no longer admit
 *    day-B points (that leak was a bug); multiple sessions on one day are a
 *    union of that day's windows, and a point is only ever kept or dropped —
 *    never duplicated — so overlapping windows cannot double-count.
 */

import { GPS_PROCESSING_CONFIG } from "@/utils/gpsDistance";

export interface AttendanceRow {
  date: string; // yyyy-MM-dd
  check_in_time: string | null;
  check_out_time: string | null;
}

interface Window {
  start: number;
  end: number; // Infinity for an open session
}

function prevDateStr(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function filterPointsByAttendance<
  P extends { timestamp: string; date?: string }
>(
  points: P[],
  attendanceRows: AttendanceRow[],
  graceMs: number = GPS_PROCESSING_CONFIG.SESSION_GRACE_MS
): P[] {
  const windowsByDate = new Map<string, Window[]>();
  for (const a of attendanceRows) {
    if (!a.check_in_time) continue;
    const start = new Date(a.check_in_time).getTime() - graceMs;
    const end = a.check_out_time
      ? new Date(a.check_out_time).getTime() + graceMs
      : Infinity;
    const list = windowsByDate.get(a.date);
    if (list) list.push({ start, end });
    else windowsByDate.set(a.date, [{ start, end }]);
  }

  const isInActiveSession = (p: { timestamp: string; date?: string }): boolean => {
    // Missing attendance for the day ⇒ keep the day's points (critical fallback).
    if (!p.date || !windowsByDate.has(p.date)) return true;
    const t = new Date(p.timestamp).getTime();
    const own = windowsByDate.get(p.date)!;
    if (own.some((w) => t >= w.start && t <= w.end)) return true;
    // Overnight carryover: an OPEN session started the previous date still
    // covers points after midnight. Closed prior-day sessions do not leak.
    const prev = windowsByDate.get(prevDateStr(p.date));
    return !!prev?.some((w) => w.end === Infinity && t >= w.start);
  };

  return points.filter(isInActiveSession);
}

/**
 * Anchor each attendance session with its recorded check-in / check-out
 * location. When the phone recorded nothing for a long stretch after check-in
 * (tracking not started / killed) or before check-out, the trip between that
 * location and the first / last GPS fix was never measured, so the day showed
 * a partial distance. The check-in / check-out fix is a real, timestamped
 * location, so adding it lets the engine bridge the gap as an "estimated" leg
 * (same gap handling as any other blackout). Only added when that location is
 * usable (accuracy within the engine limit) and the nearest real point is more
 * than a normal GPS gap away — otherwise nothing changes.
 */
export interface AttendanceAnchorRow extends AttendanceRow {
  check_in_location?: unknown;
  check_out_location?: unknown;
}

function readFix(loc: unknown): { lat: number; lng: number; acc: number | null } | null {
  let o: any = loc;
  if (typeof o === "string") {
    try { o = JSON.parse(o); } catch { return null; }
  }
  const lat = Number(o?.latitude ?? o?.lat);
  const lng = Number(o?.longitude ?? o?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  const acc = o?.accuracy != null && Number.isFinite(Number(o.accuracy)) ? Number(o.accuracy) : null;
  return { lat, lng, acc };
}

export function withAttendanceAnchors<
  P extends { latitude: number; longitude: number; timestamp: string; accuracy?: number | null; date?: string }
>(points: P[], rows: AttendanceAnchorRow[]): P[] {
  const cfg = GPS_PROCESSING_CONFIG;
  const gapMs = cfg.MAX_NORMAL_GPS_GAP_SECONDS * 1000;
  const extra: P[] = [];
  for (const a of rows) {
    if (!a.check_in_time) continue;
    const start = new Date(a.check_in_time).getTime();
    const end = a.check_out_time ? new Date(a.check_out_time).getTime() : null;
    const own = points
      .filter((p) => p.date === a.date)
      .map((p) => new Date(p.timestamp).getTime())
      .filter((t) => t >= start - cfg.SESSION_GRACE_MS && (end == null || t <= end + cfg.SESSION_GRACE_MS));
    if (!own.length) continue; // nothing recorded: no trail to complete
    const usable = (f: { acc: number | null } | null) => !!f && f.acc != null && f.acc <= cfg.MAX_ACCURACY_METERS;
    const inFix = readFix(a.check_in_location);
    if (usable(inFix) && Math.min(...own) - start > gapMs) {
      extra.push({ latitude: inFix!.lat, longitude: inFix!.lng, timestamp: a.check_in_time, accuracy: inFix!.acc, date: a.date } as P);
    }
    const outFix = a.check_out_time ? readFix(a.check_out_location) : null;
    if (end != null && usable(outFix) && end - Math.max(...own) > gapMs) {
      extra.push({ latitude: outFix!.lat, longitude: outFix!.lng, timestamp: a.check_out_time!, accuracy: outFix!.acc, date: a.date } as P);
    }
  }
  return extra.length ? [...points, ...extra] : points;
}
