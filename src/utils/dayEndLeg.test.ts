import { describe, it, expect } from "vitest";
import { dayEndLegKm, sumActivityLegKm } from "./dayEndLeg";

describe("dayEndLegKm", () => {
  it("uses the stored leg when positive", () => {
    expect(dayEndLegKm(100, 12.345, [10, 20])).toBe(12.35);
  });
  it("derives the leg from day total minus activity legs when stored is null/0", () => {
    // 15 Dec: legs 37.97 + 26.36, GPS day 128.67
    expect(dayEndLegKm("128.67", null, ["37.97", "26.36"])).toBe(64.34);
    expect(dayEndLegKm(128.67, 0, [37.97, 26.36])).toBe(64.34);
  });
  it("is 0 without a day total or when remainder is negative/noise", () => {
    expect(dayEndLegKm(null, null, [5])).toBe(0);
    expect(dayEndLegKm(13.85, null, [14.7])).toBe(0);
    expect(dayEndLegKm(10.03, null, [10])).toBe(0);
  });
  it("sums safely", () => {
    expect(sumActivityLegKm([1, "2.5", null, undefined, "x"])).toBe(3.5);
  });
});
