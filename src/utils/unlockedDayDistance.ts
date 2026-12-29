/**
 * Expenses distance for days whose distance was never locked.
 *
 * The day's distance is normally locked at check-out (attendance.total_distance_km)
 * with the same engine the GPS map uses. A day that was never checked out has no
 * locked value, so get_monthly_expense_summary falls back to the SQL
 * compute_filtered_distance_km approximation, which ignores every stretch where
 * GPS points are more than 3 minutes apart — a day with sparse points can read
 * 0.4 km in Expenses while the GPS map shows 96 km.
 *
 * correctUnlockedDays() replaces the distance of those days with the number the
 * GPS map shows (same attendance filter, trajectory engine and road snapping) and
 * re-prices the day with the server's own rate rules (_resolve_travel_rate).
 * Locked days, today's open day, fixed-amount TA and any failure are left exactly
 * as the server returned them.
 */

import { supabase } from "@/integrations/supabase/client";
import { filterPointsByAttendance, withAttendanceAnchors, type AttendanceRow, type AttendanceAnchorRow } from "@/utils/attendanceGate";
import { processTrajectory, type TrackPoint } from "@/utils/gpsDistance";
import { getSnappedRoute } from "@/utils/googleRoute";
import type { DailyBreakdownRow } from "@/hooks/useMonthlyExpenseSummary";

export interface UnlockedDayDeps {
  /** yyyy-MM-dd of today — the still-open day is never touched. */
  today: string;
  /** Dates with a check-in and no locked distance. */
  unlockedDates: Set<string>;
  /** The distance the GPS map shows for that date, or null when it can't be worked out. */
  mapKm: (date: string) => Promise<number | null>;
  /** The server's travel amount for that date and distance, or null to keep the server's amount. */
  amount: (date: string, km: number) => Promise<number | null>;
}

const DAY_TIMEOUT_MS = 20_000;
const CONCURRENCY = 3;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

export async function correctUnlockedDays(
  daily: DailyBreakdownRow[],
  deps: UnlockedDayDeps
): Promise<DailyBreakdownRow[]> {
  const todo = daily.filter((d) => deps.unlockedDates.has(d.date) && d.date < deps.today);
  if (todo.length === 0) return daily;

  const fixed = new Map<string, DailyBreakdownRow>();
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const row = todo[next++];
      try {
        const km = await withTimeout(deps.mapKm(row.date), DAY_TIMEOUT_MS);
        if (km == null || !Number.isFinite(km)) continue;
        const amount = await withTimeout(deps.amount(row.date, km), DAY_TIMEOUT_MS);
        fixed.set(row.date, { ...row, km, ta: amount != null && Number.isFinite(amount) ? amount : row.ta });
      } catch {
        /* keep the server's figure for this day */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));

  return daily.map((d) => fixed.get(d.date) ?? d);
}

// ---------------------------------------------------------------------------
// Real dependencies (Supabase + the same engine as the GPS map)
// ---------------------------------------------------------------------------

const GPS_PAGE_SIZE = 1000;
const GPS_MAX_PAGES = 30;

type DayPoint = TrackPoint & { date?: string };

// Same select, ordering and paging as the GPS map (GPSTracking.tsx fetchAllGpsRows).
export async function fetchDayPoints(userId: string, date: string): Promise<DayPoint[]> {
  const rows: DayPoint[] = [];
  for (let page = 0; page < GPS_MAX_PAGES; page++) {
    const { data, error } = await supabase
      .from("gps_tracking")
      .select("latitude, longitude, timestamp, speed, accuracy, heading, date")
      .eq("user_id", userId)
      .eq("date", date)
      .order("timestamp", { ascending: true })
      .order("id", { ascending: true })
      .range(page * GPS_PAGE_SIZE, (page + 1) * GPS_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as DayPoint[]));
    if (!data || data.length < GPS_PAGE_SIZE) break;
  }
  return rows;
}

export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The distance the GPS map shows for a day: attendance filter -> trajectory engine ->
 * road snapping (validated trajectory distance when snapping is unavailable).
 */
export async function mapDistanceKm(points: DayPoint[], attendance: AttendanceRow[]): Promise<number> {
  const sessionFiltered = withAttendanceAnchors(
    filterPointsByAttendance(points as (TrackPoint & { date?: string })[], attendance),
    attendance as AttendanceAnchorRow[]
  );
  const trajectory = processTrajectory(sessionFiltered);
  let km = trajectory.trackedDistanceKm ?? 0;
  if (trajectory.points.length >= 2) {
    try {
      const route = await getSnappedRoute(trajectory.segments);
      if (route.distanceMeters != null) km = route.distanceMeters / 1000;
    } catch {
      /* snapping unavailable: validated trajectory distance, as on the map */
    }
  }
  return km;
}

// Snapping calls Google, so a result is remembered until new points arrive for the day.
const mapKmCache = new Map<string, number>();

export async function buildUnlockedDayDeps(
  userId: string,
  startStr: string,
  endStr: string,
  today: string
): Promise<UnlockedDayDeps> {
  // One day of margin each side so the overnight rules in attendanceGate behave as on the map.
  const { data: att, error: attErr } = await supabase
    .from("attendance")
    .select("date, check_in_time, check_out_time, total_distance_km, check_in_location, check_out_location")
    .eq("user_id", userId)
    .gte("date", shiftDate(startStr, -1))
    .lte("date", shiftDate(endStr, 1));
  if (attErr) throw attErr;
  const attendance = (att ?? []) as (AttendanceRow & { total_distance_km: number | null })[];

  const unlockedDates = new Set(
    attendance
      .filter((a) => a.date >= startStr && a.date <= endStr && a.check_in_time && a.total_distance_km == null)
      .map((a) => a.date)
  );

  // The day's vehicle, for pricing (same source the server's day TA uses).
  const vehicleByDate = new Map<string, string>();
  if (unlockedDates.size > 0) {
    const { data: veh } = await (supabase as any)
      .from("daily_vehicle_selections")
      .select("activity_date, vehicle_type_id")
      .eq("user_id", userId)
      .gte("activity_date", startStr)
      .lte("activity_date", endStr);
    (veh ?? []).forEach((v: any) => v.vehicle_type_id && vehicleByDate.set(v.activity_date, v.vehicle_type_id));
  }

  return {
    today,
    unlockedDates,
    mapKm: async (date) => {
      const points = await fetchDayPoints(userId, date);
      if (points.length < 2) return null;
      const attKey = JSON.stringify(attendance.filter((a) => a.date >= shiftDate(date, -1) && a.date <= date));
      const cacheKey = `${userId}|${date}|${points.length}|${points[points.length - 1].timestamp}|${attKey}`;
      const cached = mapKmCache.get(cacheKey);
      if (cached != null) return cached;

      const km = await mapDistanceKm(points, attendance);
      mapKmCache.set(cacheKey, km);
      return km;
    },
    amount: async (date, km) => {
      const vehicleId = vehicleByDate.get(date) ?? null;
      const { data, error } = await supabase.rpc("_resolve_travel_rate" as any, {
        _user_id: userId,
        _date: date,
        _vehicle_id: vehicleId,
        _vehicle_source: vehicleId ? "day" : null,
        _km: km,
      });
      if (error || !data) return null;
      const r = data as { method?: string; amount?: number | string | null };
      // Only a per-km TA changes with distance; a fixed TA keeps the server's amount.
      return r.method === "from_gps" && r.amount != null ? Number(r.amount) : null;
    },
  };
}
