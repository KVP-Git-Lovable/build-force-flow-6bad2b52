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
    expect(day.findings[0].text).toMatch(/No health snapshots/);
  });
});
