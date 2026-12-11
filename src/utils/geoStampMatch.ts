/**
 * Helpers for the Geo Stamp check on an activity (ActivityGeoStamp).
 *
 * The check geocodes the lead's address text and compares it with where the
 * visit was recorded. Lead addresses are free text, so that lookup often
 * returns nothing and the stamp used to read "Not verifiable" even when the
 * visited address was the same place. These helpers add two fallbacks that can
 * only ever CONFIRM a visit, never contradict it:
 *   - geocodeCandidates(): progressively coarser lookups of the same address
 *   - addressTextMatch(): compare the lead and visited address text directly
 */

/** Lower-case, strip accents, drop everything except letters and digits. */
export function normalizeAddress(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The 6-digit Indian PIN code in an address, if there is one. */
export function extractPin(s: string): string | null {
  const m = s.match(/\b\d{6}\b/);
  return m ? m[0] : null;
}

export type AddressTextMatch = "same" | "area" | null;

/**
 * Compare the lead's address with the visited (reverse-geocoded) address.
 *  - "same": the two read as the same address (identical once punctuation,
 *    spacing and case are ignored, or one fully contains the other)
 *  - "area": same PIN code, or the visited locality name appears in the lead
 *    address — the same neighbourhood, not proof of the exact spot
 *  - null:   nothing to confirm (different PIN codes always give null)
 */
export function addressTextMatch(leadAddress: string, visitedAddress: string): AddressTextMatch {
  const a = normalizeAddress(leadAddress);
  const b = normalizeAddress(visitedAddress);
  if (!a || !b) return null;
  if (a === b) return "same";
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 20 && long.includes(short)) return "same";

  const pa = extractPin(leadAddress);
  const pb = extractPin(visitedAddress);
  if (pa && pb) return pa === pb ? "area" : null;

  // The first part of a reverse-geocoded address is its most local name.
  const locality = normalizeAddress(visitedAddress.split(",")[0] || "");
  if (locality.length >= 5 && a.includes(locality)) return "area";
  return null;
}

export interface GeocodeCandidate {
  query: string;
  /** true for coarser fallbacks: good enough to confirm a visit, not to reject one */
  approx: boolean;
}

/** The full address first, then coarser versions of it (last parts, PIN code). */
export function geocodeCandidates(address: string): GeocodeCandidate[] {
  const full = address.trim();
  if (!full) return [];
  const out: GeocodeCandidate[] = [{ query: full, approx: false }];
  const parts = full.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length > 3) out.push({ query: parts.slice(-3).join(", "), approx: true });
  const pin = extractPin(full);
  if (pin) out.push({ query: `${pin}, India`, approx: true });
  const seen = new Set<string>();
  return out.filter((c) => {
    const k = c.query.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
