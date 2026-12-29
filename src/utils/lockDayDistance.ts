/**
 * Save a day's distance on its attendance record when a regularisation is approved.
 *
 * Regularising a forgotten check-out fills in the check-in/out times but never
 * saved a distance, so Expenses on every phone (old APKs included) kept using the
 * rough SQL fallback. Once the distance is saved on attendance.total_distance_km,
 * every client uses it, exactly as for a normal check-out.
 *
 * Only ever fills an EMPTY value — a distance already locked is never changed —
 * and it never throws, so it cannot block the approval it runs after.
 */

import { supabase } from "@/integrations/supabase/client";
import type { AttendanceRow } from "@/utils/attendanceGate";
import { fetchDayPoints, mapDistanceKm, shiftDate } from "@/utils/unlockedDayDistance";

export async function lockDayDistanceIfUnlocked(userId: string, date: string): Promise<number | null> {
  try {
    // Read after the attendance write so the regularised times define the window.
    const { data: rows, error } = await supabase
      .from("attendance")
      .select("date, check_in_time, check_out_time, total_distance_km, check_in_location, check_out_location")
      .eq("user_id", userId)
      .gte("date", shiftDate(date, -1))
      .lte("date", date);
    if (error || !rows) return null;
    const day = rows.find((r) => r.date === date);
    if (!day || !day.check_in_time || day.total_distance_km != null) return null;

    const points = await fetchDayPoints(userId, date);
    if (points.length < 2) return null;
    const km = Math.round((await mapDistanceKm(points, rows as AttendanceRow[])) * 100) / 100;
    if (!Number.isFinite(km)) return null;

    const { error: updErr } = await supabase
      .from("attendance")
      .update({ total_distance_km: km })
      .eq("user_id", userId)
      .eq("date", date)
      .is("total_distance_km", null);
    return updErr ? null : km;
  } catch (e) {
    console.warn("[lockDayDistance] could not save the day's distance:", e);
    return null;
  }
}
