/**
 * Distance from the last activity to the end of the day.
 *
 * The check-out leg is measured from the last activity's check-out, so when the
 * person has already reached home before completing that activity the measured
 * leg is 0/blank even though the drive home is inside the day's GPS total.
 * The day total (attendance.total_distance_km, same figure as the GPS tab) is
 * the source of truth, so the unmeasured remainder is the day total minus the
 * GPS distance already attributed to the activity legs.
 */
export const DAY_END_MIN_KM = 0.05;

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function sumActivityLegKm(activityKms: Array<number | string | null | undefined>): number {
  return activityKms.reduce<number>((s, v) => s + (num(v) ?? 0), 0);
}

/**
 * Day-end km: the stored last leg when it is positive, otherwise the day total
 * minus the activity legs. 0 when nothing can be attributed (no day total,
 * remainder negative or just noise).
 */
export function dayEndLegKm(
  dayTotalKm: number | string | null | undefined,
  storedLegKm: number | string | null | undefined,
  activityKms: Array<number | string | null | undefined>
): number {
  const stored = num(storedLegKm);
  if (stored != null && stored > DAY_END_MIN_KM) return Math.round(stored * 100) / 100;
  const day = num(dayTotalKm);
  if (day == null) return 0;
  const rest = day - sumActivityLegKm(activityKms);
  return rest > DAY_END_MIN_KM ? Math.round(rest * 100) / 100 : 0;
}
