import { describe, it, expect, vi, beforeEach } from "vitest";

const rpcMock = vi.fn();
const tables: Record<string, unknown[]> = {};
vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    const b: any = {};
    for (const m of ["select", "eq", "gte", "lte", "order", "range"]) b[m] = () => b;
    b.then = (resolve: (v: unknown) => void) => resolve({ data: tables[table] ?? [], error: null });
    return b;
  };
  return { supabase: { from: (t: string) => builder(t), rpc: (...a: unknown[]) => rpcMock(...a) } };
});
const snapMock = vi.fn();
vi.mock("@/utils/googleRoute", () => ({ getSnappedRoute: (...a: unknown[]) => snapMock(...a) }));

import { buildUnlockedDayDeps, correctUnlockedDays, type UnlockedDayDeps } from "./unlockedDayDistance";
import type { DailyBreakdownRow } from "@/hooks/useMonthlyExpenseSummary";

const row = (date: string, km: number, ta: number): DailyBreakdownRow => ({ date, present: 1, km, ta, da: 0, additional: 0 });

function deps(over: Partial<UnlockedDayDeps> = {}): UnlockedDayDeps {
  return {
    today: "2026-12-16",
    unlockedDates: new Set(["2026-12-11"]),
    mapKm: async () => 96,
    amount: async (_d, km) => km * 8,
    ...over,
  };
}

describe("correctUnlockedDays", () => {
  it("replaces a forgotten-check-out day's 0.4 km with the GPS map distance and re-prices it", async () => {
    const out = await correctUnlockedDays([row("2026-12-10", 7, 56), row("2026-12-11", 0.38, 3.05)], deps());
    expect(out[0]).toEqual(row("2026-12-10", 7, 56)); // locked day untouched
    expect(out[1]).toMatchObject({ date: "2026-12-11", km: 96, ta: 768 });
  });

  it("leaves days that have a locked distance exactly as the server returned them", async () => {
    const days = [row("2026-12-10", 7, 56)];
    expect(await correctUnlockedDays(days, deps({ unlockedDates: new Set() }))).toBe(days);
  });

  it("never touches today's still-open day", async () => {
    const days = [row("2026-12-16", 1, 8)];
    const out = await correctUnlockedDays(days, deps({ unlockedDates: new Set(["2026-12-16"]) }));
    expect(out).toEqual(days);
  });

  it("keeps the server's figures when the map distance can't be worked out", async () => {
    const days = [row("2026-12-11", 0.38, 3.05)];
    expect(await correctUnlockedDays(days, deps({ mapKm: async () => null }))).toEqual(days);
    expect(
      await correctUnlockedDays(days, deps({ mapKm: async () => { throw new Error("boom"); } }))
    ).toEqual(days);
  });

  it("keeps the server's amount (but shows the true distance) when TA is a fixed amount", async () => {
    const out = await correctUnlockedDays([row("2026-12-11", 0.38, 100)], deps({ amount: async () => null }));
    expect(out[0]).toMatchObject({ km: 96, ta: 100 });
  });

  it("corrects several days and keeps their order", async () => {
    const days = [row("2026-12-09", 0.1, 1), row("2026-12-10", 5, 40), row("2026-12-11", 0.4, 3), row("2026-12-12", 0.2, 2)];
    const out = await correctUnlockedDays(
      days,
      deps({ unlockedDates: new Set(["2026-12-09", "2026-12-11", "2026-12-12"]), mapKm: async (d) => Number(d.slice(-2)) })
    );
    expect(out.map((d) => d.date)).toEqual(days.map((d) => d.date));
    expect(out.map((d) => d.km)).toEqual([9, 5, 11, 12]);
  });

  it("does not modify the rows it was given", async () => {
    const days = [row("2026-12-11", 0.38, 3.05)];
    await correctUnlockedDays(days, deps());
    expect(days[0]).toEqual(row("2026-12-11", 0.38, 3.05));
  });
});

describe("buildUnlockedDayDeps", () => {
  beforeEach(() => {
    rpcMock.mockReset();
    snapMock.mockReset();
    for (const k of Object.keys(tables)) delete tables[k];
    // Rajendra, 11 Dec: checked in, never checked out, no locked distance; two fixes ~90 min apart
    tables.attendance = [
      { date: "2026-12-10", check_in_time: "2026-12-10T04:00:00Z", check_out_time: "2026-12-10T16:00:00Z", total_distance_km: 41 },
      { date: "2026-12-11", check_in_time: "2026-12-11T06:05:00Z", check_out_time: null, total_distance_km: null },
    ];
    tables.daily_vehicle_selections = [{ activity_date: "2026-12-11", vehicle_type_id: "car-id" }];
    tables.gps_tracking = [
      { latitude: 21.25, longitude: 81.63, timestamp: "2026-12-11T08:54:00Z", speed: null, accuracy: 10, heading: null, date: "2026-12-11" },
      { latitude: 21.5, longitude: 83.1, timestamp: "2026-12-11T14:47:00Z", speed: null, accuracy: 10, heading: null, date: "2026-12-11" },
    ];
  });

  it("flags only checked-in days with no locked distance", async () => {
    const d = await buildUnlockedDayDeps("u1", "2026-12-07", "2026-12-13", "2026-12-16");
    expect([...d.unlockedDates]).toEqual(["2026-12-11"]);
  });

  it("uses the road-snapped distance, like the GPS map", async () => {
    snapMock.mockResolvedValue({ distanceMeters: 96_000 });
    const d = await buildUnlockedDayDeps("u1", "2026-12-07", "2026-12-13", "2026-12-16");
    expect(await d.mapKm("2026-12-11")).toBe(96);
    expect(snapMock).toHaveBeenCalledTimes(1);
    await d.mapKm("2026-12-11"); // same points: remembered, no second Google call
    expect(snapMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the validated trajectory distance when snapping is unavailable", async () => {
    snapMock.mockRejectedValue(new Error("no route"));
    const d = await buildUnlockedDayDeps("u1", "2026-12-07", "2026-12-13", "2026-12-16");
    const km = await d.mapKm("2026-12-11");
    expect(typeof km).toBe("number");
  });

  it("prices the day with the server rate rules using the day's vehicle", async () => {
    rpcMock.mockResolvedValue({ data: { method: "from_gps", amount: 816 }, error: null });
    const d = await buildUnlockedDayDeps("u1", "2026-12-07", "2026-12-13", "2026-12-16");
    expect(await d.amount("2026-12-11", 96)).toBe(816);
    expect(rpcMock).toHaveBeenCalledWith("_resolve_travel_rate", {
      _user_id: "u1",
      _date: "2026-12-11",
      _vehicle_id: "car-id",
      _vehicle_source: "day",
      _km: 96,
    });
  });

  it("returns no new amount for a fixed TA or when the rate lookup fails", async () => {
    const d = await buildUnlockedDayDeps("u1", "2026-12-07", "2026-12-13", "2026-12-16");
    rpcMock.mockResolvedValueOnce({ data: { method: "fixed", amount: 100 }, error: null });
    expect(await d.amount("2026-12-11", 96)).toBeNull();
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    expect(await d.amount("2026-12-11", 96)).toBeNull();
  });

  it("gives up (null) when the day has fewer than two GPS points", async () => {
    tables.gps_tracking = [tables.gps_tracking[0]];
    const d = await buildUnlockedDayDeps("u1", "2026-12-07", "2026-12-13", "2026-12-16");
    expect(await d.mapKm("2026-12-11")).toBeNull();
  });
});
