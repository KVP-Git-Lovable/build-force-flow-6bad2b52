import { describe, it, expect } from "vitest";
import { addressTextMatch, extractPin, geocodeCandidates, normalizeAddress } from "./geoStampMatch";

// Addresses taken from real Geo Stamp cards that showed "Not verifiable".
describe("addressTextMatch", () => {
  it("treats identical addresses as the same, ignoring punctuation, spacing and case", () => {
    expect(
      addressTextMatch(
        "Raipur, Raipur Tahsil, Raipur, Chhattisgarh, 493332, India",
        "raipur raipur tahsil  raipur chhattisgarh 493332 india"
      )
    ).toBe("same");
  });

  it("matches the same area when the PIN codes agree (Raipur / Birgain Tahsil card)", () => {
    expect(
      addressTextMatch(
        "Raipur, Birgain Tahsil, Raipur, Chhattisgarh, 493332, India",
        "Raipur, Raipur Tahsil, Raipur, Chhattisgarh, 493332, India"
      )
    ).toBe("area");
  });

  it("matches on the visited locality when the lead has no PIN (Anjana pura / Anjanapura card)", () => {
    expect(
      addressTextMatch(
        "Green power solutions ,Near National public school,Anjana pura,Bangalore",
        "Anjanapura, Bengaluru South City Corporation, Bengaluru, Bangalore South, Bengaluru Urban, Karnataka, 560062, India"
      )
    ).toBe("area");
  });

  it("never confirms when the PIN codes differ (Kadabagere / Bayyandahalli card)", () => {
    expect(
      addressTextMatch(
        "No. 6, Sy No. 46/3, Seegehalli, Kadabagera Cross, Viswaneedam, Near BMTC Dus Dippo Bangalore North KA 560091",
        "Balaji Layout, Bayyandahalli, Kadabagere, Bangalore North, Bengaluru Urban, Karnataka, 562130, India"
      )
    ).toBeNull();
  });

  it("does not match unrelated places", () => {
    expect(addressTextMatch("Jayanagar, Bangalore", "Whitefield, Bengaluru, Karnataka, 560066, India")).toBeNull();
  });

  it("ignores short or generic first parts", () => {
    expect(addressTextMatch("Some shop near SH1 main road", "SH1, Raigarh, Chhattisgarh, India")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(addressTextMatch("", "Raipur")).toBeNull();
    expect(addressTextMatch("Raipur", "")).toBeNull();
  });
});

describe("helpers", () => {
  it("normalizes addresses", () => {
    expect(normalizeAddress("Anjana pura, Bangalore.")).toBe("anjanapurabangalore");
  });

  it("extracts a 6-digit PIN only", () => {
    expect(extractPin("Raipur, Chhattisgarh, 493332, India")).toBe("493332");
    expect(extractPin("Plot 12345, Raipur")).toBeNull();
    expect(extractPin("Phone 9876543210")).toBeNull();
  });
});

describe("geocodeCandidates", () => {
  it("tries the full address first, then coarser versions", () => {
    const c = geocodeCandidates(
      "No. 6, Sy No. 46/3, Seegehalli, Kadabagera Cross, Viswaneedam, Near BMTC Dus Dippo Bangalore North KA 560091"
    );
    expect(c[0]).toEqual({
      query: "No. 6, Sy No. 46/3, Seegehalli, Kadabagera Cross, Viswaneedam, Near BMTC Dus Dippo Bangalore North KA 560091",
      approx: false,
    });
    expect(c.slice(1).every((x) => x.approx)).toBe(true);
    expect(c.map((x) => x.query)).toContain("560091, India");
  });

  it("does not add fallbacks for a short address without a PIN", () => {
    expect(geocodeCandidates("jayanagar")).toEqual([{ query: "jayanagar", approx: false }]);
  });

  it("does not repeat the same query", () => {
    const c = geocodeCandidates("560091, India");
    expect(new Set(c.map((x) => x.query.toLowerCase())).size).toBe(c.length);
  });

  it("returns nothing for an empty address", () => {
    expect(geocodeCandidates("   ")).toEqual([]);
  });
});
