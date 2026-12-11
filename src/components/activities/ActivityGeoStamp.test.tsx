import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ userId: null }) }));
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));

import ActivityGeoStamp from "./ActivityGeoStamp";

// The geocoder (OpenStreetMap search) is mocked: `answers` maps a query to a result.
function mockGeocoder(answers: (q: string) => { lat: string; lon: string } | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") || "");
      const hit = answers(q);
      return { ok: true, json: async () => (hit ? [hit] : []) } as Response;
    })
  );
}

function renderStamp(leadAddress: string, visitedAddress: string, lat: number, lng: number) {
  const activity = {
    id: "a1",
    user_id: "u1",
    status: "completed",
    lead_address: leadAddress,
    location_address: visitedAddress,
    location_lat: lat,
    location_lng: lng,
  } as never;
  return render(<ActivityGeoStamp activity={activity} />);
}

const SLOW = { timeout: 8000 };

const realSetTimeout = globalThis.setTimeout;
beforeEach(() => {
  localStorage.clear();
  // Skip only the 1.1 s pause between fallback lookups so the tests run fast.
  vi.stubGlobal("setTimeout", ((fn: () => void, ms?: number, ...rest: unknown[]) =>
    realSetTimeout(fn, ms === 1100 ? 0 : ms, ...rest)) as typeof setTimeout);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ActivityGeoStamp — cards that used to read “Not verifiable”", () => {
  it("same PIN / same area (Raipur, Birgain Tahsil vs Raipur Tahsil)", async () => {
    mockGeocoder(() => null);
    renderStamp(
      "Raipur, Birgain Tahsil, Raipur, Chhattisgarh, 493332, India",
      "Raipur, Raipur Tahsil, Raipur, Chhattisgarh, 493332, India",
      21.30942,
      81.63675
    );
    expect(await screen.findByText("Partial Match (same area)", {}, SLOW)).toBeTruthy();
  });

  it("same locality spelled differently (Anjana pura vs Anjanapura)", async () => {
    mockGeocoder(() => null);
    renderStamp(
      "Green power solutions ,Near National public school,Anjana pura,Bangalore",
      "Anjanapura, Bengaluru South City Corporation, Bengaluru, Bangalore South, Bengaluru Urban, Karnataka, 560062, India",
      12.86264,
      77.56808
    );
    expect(await screen.findByText("Partial Match (same area)", {}, SLOW)).toBeTruthy();
  });

  it("identical addresses read as a match even when the lookup finds nothing", async () => {
    mockGeocoder(() => null);
    renderStamp(
      "Raipur, Raipur Tahsil, Raipur, Chhattisgarh, 493332, India",
      "Raipur, Raipur Tahsil, Raipur, Chhattisgarh, 493332, India",
      21.30999,
      81.64626
    );
    expect(await screen.findByText("Match (same address)", {}, SLOW)).toBeTruthy();
  });

  it("stays “Not verifiable” when nothing confirms the visit (different PIN codes)", async () => {
    mockGeocoder(() => null);
    renderStamp(
      "No. 6, Sy No. 46/3, Seegehalli, Kadabagera Cross, Viswaneedam, Near BMTC Dus Dippo Bangalore North KA 560091",
      "Balaji Layout, Bayyandahalli, Kadabagere, Bangalore North, Bengaluru Urban, Karnataka, 562130, India",
      12.99954,
      77.44044
    );
    expect(await screen.findByText("Not verifiable", {}, SLOW)).toBeTruthy();
  });
});

describe("ActivityGeoStamp — identical address but a far map point", () => {
  it("reads as a match, not “Not Matching” (Vadodara Rural Taluka card, 3.2 km from the area centre)", async () => {
    mockGeocoder(() => ({ lat: "22.2700", lon: "73.2100" })); // area centre ~3 km from the visit
    renderStamp(
      "Vadodara Rural Taluka, Vadodara, Gujarat, 390010, India",
      "Vadodara Rural Taluka, Vadodara, Gujarat, 390010, India",
      22.25084,
      73.18468
    );
    expect(await screen.findByText("Match (same address)")).toBeTruthy();
    expect(screen.queryByText(/Not Matching/)).toBeNull();
  });

  it("a different address still shows the distance", async () => {
    mockGeocoder(() => ({ lat: "22.2700", lon: "73.2100" }));
    renderStamp(
      "Vadodara Rural Taluka, Vadodara, Gujarat, 390010, India",
      "Atladara, Vadodara, Gujarat, 390012, India",
      22.25084,
      73.18468
    );
    expect(await screen.findByText(/^Not Matching \(/)).toBeTruthy();
  });
});

describe("ActivityGeoStamp — existing behaviour is unchanged", () => {
  it("a lookup that lands next to the visit is still a distance match", async () => {
    mockGeocoder(() => ({ lat: "12.8627", lon: "77.5681" }));
    renderStamp("Some street, Bangalore", "Elsewhere, Karnataka, 560001, India", 12.86264, 77.56808);
    expect(await screen.findByText(/^Match \(\d+ m\)$/)).toBeTruthy();
  });

  it("a full-address lookup far from the visit is still “Not Matching”", async () => {
    mockGeocoder(() => ({ lat: "21.2514", lon: "81.6296" })); // Raipur centre
    renderStamp("Plot 5, Raipur", "Bhilai, Durg, Chhattisgarh, 490001, India", 21.1938, 81.3509);
    expect(await screen.findByText(/^Not Matching \(/)).toBeTruthy();
  });

  it("a coarse fallback lookup never turns into a new “Not Matching”", async () => {
    // Full address finds nothing; the PIN-code fallback lands ~40 km away.
    mockGeocoder((q) => (q === "560091, India" ? { lat: "13.20", lon: "77.60" } : null));
    renderStamp(
      "No. 6, Sy No. 46/3, Seegehalli, Kadabagera Cross, Viswaneedam, Near BMTC Dus Dippo Bangalore North KA 560091",
      "Balaji Layout, Bayyandahalli, Kadabagere, Bangalore North, Bengaluru Urban, Karnataka, 562130, India",
      12.99954,
      77.44044
    );
    expect(await screen.findByText("Not verifiable", {}, SLOW)).toBeTruthy();
    expect(screen.queryByText(/Not Matching/)).toBeNull();
  });

  it("a coarse fallback lookup can still confirm a nearby visit", async () => {
    mockGeocoder((q) => (q === "560091, India" ? { lat: "12.9996", lon: "77.4405" } : null));
    renderStamp(
      "No. 6, Sy No. 46/3, Seegehalli, Kadabagera Cross, Viswaneedam, Near BMTC Dus Dippo Bangalore North KA 560091",
      "Somewhere, Karnataka, 560091, India",
      12.99954,
      77.44044
    );
    expect(await screen.findByText(/^(Match|Partial Match) /, {}, SLOW)).toBeTruthy();
  });
});
