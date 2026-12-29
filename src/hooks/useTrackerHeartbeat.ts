import { useEffect } from "react";
import { startTrackerHeartbeat } from "@/services/trackerHeartbeat";

/** Mounts the tracking-health heartbeat for the signed-in user (additive, read-only). */
export function useTrackerHeartbeat(userId: string | null | undefined) {
  useEffect(() => {
    if (!userId) return;
    try {
      return startTrackerHeartbeat(userId);
    } catch {
      return undefined;
    }
  }, [userId]);
}
