import { describe, it, expect } from "vitest";
import { withAttendanceAnchors } from "./attendanceGate";
import { processTrajectory } from "./gpsDistance";

const home = { latitude: 12.8908, longitude: 77.5759, accuracy: 18 };
const mk = (t: string, lat: number, lng: number) => ({ latitude: lat, longitude: lng, timestamp: t, accuracy: 12, date: "2026-12-28" });
const row = {
  date: "2026-12-28",
  check_in_time: "2026-12-28T03:59:00Z", // 09:29 IST
  check_out_time: "2026-12-28T12:48:00Z", // 18:18 IST
  check_in_location: home,
  check_out_location: { ...home, latitude: 12.891, longitude: 77.576 },
};
const pts = [
  mk("2026-12-28T07:25:00Z", 12.9953, 77.5994), // first fix 12:55 IST
  mk("2026-12-28T07:25:30Z", 12.9951, 77.5993),
  mk("2026-12-28T10:30:00Z", 12.9702, 77.5872),
  mk("2026-12-28T12:48:00Z", 12.891, 77.576),
];

describe("withAttendanceAnchors", () => {
  it("adds check-in anchor when nothing was recorded after check-in", () => {
    const out = withAttendanceAnchors(pts, [row]);
    expect(out.some((p) => p.timestamp === row.check_in_time)).toBe(true);
    const t = processTrajectory(out);
    // The anchor survives validation and sits in the first segment, so the
    // road bridge to the first real fix measures the unrecorded morning leg.
    const first = t.segments[0][0];
    expect(first.timestamp).toBe(row.check_in_time);
    expect(t.segments.length).toBeGreaterThanOrEqual(2);
    const hav = (a: any, b: any) => {
      const R = 6371, d = Math.PI / 180;
      const x = Math.sin(((b.latitude - a.latitude) * d) / 2) ** 2 + Math.cos(a.latitude * d) * Math.cos(b.latitude * d) * Math.sin(((b.longitude - a.longitude) * d) / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(x));
    };
    expect(hav(t.segments[0][t.segments[0].length - 1], t.segments[1][0])).toBeGreaterThan(8);
  });
  it("adds nothing when first fix is right after check-in or location unusable", () => {
    const early = [mk("2026-12-28T04:00:00Z", 12.8909, 77.5759), ...pts];
    expect(withAttendanceAnchors(early, [row]).some((p) => p.timestamp === row.check_in_time)).toBe(false);
    const bad = { ...row, check_in_location: { ...home, accuracy: 750 } };
    expect(withAttendanceAnchors(pts, [bad]).some((p) => p.timestamp === row.check_in_time)).toBe(false);
  });
  it("does nothing for days without points", () => {
    expect(withAttendanceAnchors([], [row])).toEqual([]);
  });
});
