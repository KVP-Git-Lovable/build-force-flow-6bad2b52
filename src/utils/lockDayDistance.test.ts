import { describe, it, expect, vi, beforeEach } from "vitest";

const state = {
  attendance: [] as unknown[],
  updates: [] as { values: unknown; filters: unknown[][] }[],
  updateError: null as unknown,
  selectError: null as unknown,
};
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      let mode: "select" | "update" = "select";
      let values: unknown;
      const filters: unknown[][] = [];
      const b: any = {
        select: () => b,
        update: (v: unknown) => { mode = "update"; values = v; return b; },
        eq: (...a: unknown[]) => { filters.push(["eq", ...a]); return b; },
        gte: () => b,
        lte: () => b,
        is: (...a: unknown[]) => { filters.push(["is", ...a]); return b; },
        then: (resolve: (v: unknown) => void) => {
          if (mode === "update") {
            state.updates.push({ values, filters });
            resolve({ error: state.updateError });
          } else resolve({ data: state.selectError ? null : state.attendance, error: state.selectError });
        },
      };
      return b;
    },
  },
}));

const fetchDayPoints = vi.fn();
const mapDistanceKm = vi.fn();
vi.mock("@/utils/unlockedDayDistance", () => ({
  fetchDayPoints: (...a: unknown[]) => fetchDayPoints(...a),
  mapDistanceKm: (...a: unknown[]) => mapDistanceKm(...a),
  shiftDate: (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  },
}));

import { lockDayDistanceIfUnlocked } from "./lockDayDistance";

const twoPoints = [{ latitude: 1, longitude: 1, timestamp: "t1" }, { latitude: 2, longitude: 2, timestamp: "t2" }];
const dayRow = (over: Record<string, unknown> = {}) => ({
  date: "2026-12-11",
  check_in_time: "2026-12-11T06:05:00Z",
  check_out_time: "2026-12-11T15:00:00Z", // regularised check-out
  total_distance_km: null,
  ...over,
});

beforeEach(() => {
  state.attendance = [dayRow()];
  state.updates = [];
  state.updateError = null;
  state.selectError = null;
  fetchDayPoints.mockReset().mockResolvedValue(twoPoints);
  mapDistanceKm.mockReset().mockResolvedValue(96.8734);
});

describe("lockDayDistanceIfUnlocked", () => {
  it("saves the GPS map distance (to 2 decimals) on a day with no saved distance", async () => {
    expect(await lockDayDistanceIfUnlocked("u1", "2026-12-11")).toBe(96.87);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].values).toEqual({ total_distance_km: 96.87 });
    // only fills an empty value
    expect(state.updates[0].filters).toContainEqual(["is", "total_distance_km", null]);
    expect(state.updates[0].filters).toContainEqual(["eq", "user_id", "u1"]);
    expect(state.updates[0].filters).toContainEqual(["eq", "date", "2026-12-11"]);
  });

  it("uses the regularised attendance times as the window", async () => {
    await lockDayDistanceIfUnlocked("u1", "2026-12-11");
    expect(mapDistanceKm).toHaveBeenCalledWith(twoPoints, state.attendance);
  });

  it("never changes a distance that is already saved", async () => {
    state.attendance = [dayRow({ total_distance_km: 41.2 })];
    expect(await lockDayDistanceIfUnlocked("u1", "2026-12-11")).toBeNull();
    expect(fetchDayPoints).not.toHaveBeenCalled();
    expect(state.updates).toHaveLength(0);
  });

  it("does nothing when there is no check-in or no attendance row", async () => {
    state.attendance = [dayRow({ check_in_time: null })];
    expect(await lockDayDistanceIfUnlocked("u1", "2026-12-11")).toBeNull();
    state.attendance = [];
    expect(await lockDayDistanceIfUnlocked("u1", "2026-12-11")).toBeNull();
    expect(state.updates).toHaveLength(0);
  });

  it("does nothing when the day has fewer than two GPS points", async () => {
    fetchDayPoints.mockResolvedValue([twoPoints[0]]);
    expect(await lockDayDistanceIfUnlocked("u1", "2026-12-11")).toBeNull();
    expect(state.updates).toHaveLength(0);
  });

  it("never throws, so it cannot block an approval", async () => {
    fetchDayPoints.mockRejectedValue(new Error("network"));
    await expect(lockDayDistanceIfUnlocked("u1", "2026-12-11")).resolves.toBeNull();
    fetchDayPoints.mockResolvedValue(twoPoints);
    mapDistanceKm.mockRejectedValue(new Error("engine"));
    await expect(lockDayDistanceIfUnlocked("u1", "2026-12-11")).resolves.toBeNull();
    state.selectError = { message: "rls" };
    await expect(lockDayDistanceIfUnlocked("u1", "2026-12-11")).resolves.toBeNull();
  });

  it("returns null when the save fails", async () => {
    state.updateError = { message: "denied" };
    expect(await lockDayDistanceIfUnlocked("u1", "2026-12-11")).toBeNull();
  });
});
