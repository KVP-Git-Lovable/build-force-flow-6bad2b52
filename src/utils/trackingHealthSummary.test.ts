import { describe, it, expect } from "vitest";
import { summarizeTrackingHealth, findingsFromHeartbeat } from "./trackingHealthSummary";

const hb = (t: string, details: any = {}, platform = "android-native") => ({ event: "tracker_heartbeat", details, platform, occurred_at: t });

describe("findingsFromHeartbeat", () => {
  it("flags phone-side settings", () => {
    const f = findingsFromHeartbeat({ bg_location: "denied", fg_location: "granted", precise: false, battery_exempt: false, location_services: true }, "android-native");
    expect(f.map((x) => x.side)).toEqual(["phone", "phone", "phone"]);
  });
  it("flags web platform", () => {
    expect(findingsFromHeartbeat({}, "web-web")[0].text).toMatch(/web version/i);
  });
  it("flags app-side watcher problem when settings are fine", () => {
    const f = findingsFromHeartbeat({ fg_location: "granted", bg_location: "granted", precise: true, battery_exempt: true, tracking_active: true, watcher_alive: false }, "android-native");
    expect(f).toHaveLength(1);
    expect(f[0].side).toBe("app");
  });
});

describe("summarizeTrackingHealth", () => {
  it("detects silent gaps and restarts", () => {
    const rows = [
      hb("2026-12-28T04:00:00Z", { model: "SM-A1", manufacturer: "samsung", os_version: "14", app_version: "45" }),
      hb("2026-12-28T04:10:00Z"),
      hb("2026-12-28T06:10:00Z"),
      ...Array.from({ length: 6 }, (_, i) => ({ event: "tracker_started", details: {}, platform: "android-native", occurred_at: `2026-12-28T07:0${i}:00Z` })),
    ];
    const [day] = summarizeTrackingHealth(rows);
    expect(day.heartbeats).toBe(3);
    expect(day.maxGapMin).toBe(120);
    expect(day.findings.some((f) => /silent/.test(f.text))).toBe(true);
    expect(day.findings.some((f) => /restarted 6 times/.test(f.text))).toBe(true);
  });
  it("says so when a day has no snapshots", () => {
    const [day] = summarizeTrackingHealth([{ event: "tracker_started", details: {}, platform: "web-web", occurred_at: "2026-12-28T04:00:00Z" }]);
    expect(day.heartbeats).toBe(0);
    expect(day.findings.some((f) => /no health snapshots/i.test(f.text))).toBe(true);
  });
});

describe("coverage verdict without snapshots", () => {
  const D = (h: number, m = 0) => new Date(2026, 11, 28, h, m).toISOString();
  it("explains a late start and a gap resumed by app reopen", () => {
    const rows = [{ event: "tracker_started", details: {}, platform: "web-web", occurred_at: D(12, 55) }];
    const [day] = summarizeTrackingHealth(rows, {
      attendance: [{ date: "2026-12-28", check_in_time: D(9, 29), check_out_time: D(18, 18) }],
      pointTimes: [D(12, 55), D(12, 56), D(13, 40), D(16, 0), D(18, 18)],
    });
    const text = day.findings.map((f) => f.text).join("\n");
    expect(text).toMatch(/WEB version/);
    expect(text).toMatch(/began 206 min after check-in/);
    expect(text).toMatch(/No GPS points 16:00–18:18/);
  });
  it("gives a verdict for a checked-in day with no points and no events", () => {
    const [day] = summarizeTrackingHealth([], {
      attendance: [{ date: "2026-12-28", check_in_time: D(9, 16), check_out_time: null }],
    });
    expect(day.findings[0].text).toMatch(/NO GPS points reached the server/);
  });
});
