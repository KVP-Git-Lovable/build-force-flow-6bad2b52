import { logTrackerEvent } from "@/services/trackerHealth";
import { getTrackerStatus } from "@/services/trackerStatus";
import { getQueueSize, getDroppedPointCount } from "@/services/gpsSyncQueue";
import { isNative, getNativeLocationPowerStatus } from "@/utils/nativePermissions";

/**
 * Periodic tracking-health snapshot ("heartbeat") written to gps_tracker_events.
 *
 * Purpose: let an admin see, per person and day, whether a tracking gap came
 * from the phone (web version, permission, battery restriction, location off,
 * app killed → heartbeats stop) or from the app (settings fine but the watcher
 * is dead / no fix / upload queue stuck). Purely additive and read-only with
 * respect to tracking: it never starts, stops or changes anything, and every
 * step is guarded so a failure here cannot affect capture.
 */
export const HEARTBEAT_INTERVAL_MS = 10 * 60_000;

export interface HeartbeatDetails {
  app_version: string | null;
  app_build: string | null;
  model: string | null;
  manufacturer: string | null;
  os: string | null;
  os_version: string | null;
  visible: boolean;
  online: boolean;
  tracking_active: boolean;
  watcher_alive: boolean;
  foreground_only: boolean;
  last_fix_age_s: number | null;
  queue: number;
  dropped: number;
  fg_location: string | null;
  bg_location: string | null;
  precise: boolean | null;
  location_services: boolean | null;
  notifications: boolean | null;
  battery_exempt: boolean | null;
  sdk: number | null;
}

export async function buildHeartbeat(): Promise<HeartbeatDetails> {
  const status = getTrackerStatus();
  const d: HeartbeatDetails = {
    app_version: null, app_build: null, model: null, manufacturer: null, os: null, os_version: null,
    visible: typeof document !== "undefined" ? document.visibilityState === "visible" : true,
    online: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
    tracking_active: !!status.active,
    watcher_alive: !!status.watcherAlive,
    foreground_only: !!status.foregroundOnly,
    last_fix_age_s: status.lastFixAt ? Math.max(0, Math.round((Date.now() - status.lastFixAt) / 1000)) : null,
    queue: 0, dropped: 0,
    fg_location: null, bg_location: null, precise: null, location_services: null,
    notifications: null, battery_exempt: null, sdk: null,
  };
  try { d.queue = getQueueSize(); d.dropped = getDroppedPointCount(); } catch { /* ignore */ }
  try {
    const { Device } = await import("@capacitor/device");
    const info = await Device.getInfo();
    d.model = info.model ?? null;
    d.manufacturer = info.manufacturer ?? null;
    d.os = info.operatingSystem ?? null;
    d.os_version = info.osVersion ?? null;
  } catch { /* ignore */ }
  if (isNative()) {
    try {
      const { App } = await import("@capacitor/app");
      const a = await App.getInfo();
      d.app_version = a.version ?? null;
      d.app_build = a.build ?? null;
    } catch { /* ignore */ }
    try {
      const p = await getNativeLocationPowerStatus();
      if (p) {
        d.fg_location = p.foregroundLocation ?? null;
        d.bg_location = p.backgroundLocation ?? null;
        d.precise = p.preciseLocation ?? null;
        d.location_services = p.locationServicesEnabled ?? null;
        d.notifications = p.notificationsEnabled ?? null;
        d.battery_exempt = p.ignoringBatteryOptimizations ?? null;
        d.sdk = p.sdkInt ?? null;
      }
    } catch { /* ignore */ }
  }
  return d;
}

export function startTrackerHeartbeat(userId: string): () => void {
  let stopped = false;
  const send = async () => {
    if (stopped) return;
    try {
      const details = await buildHeartbeat();
      if (!stopped) await logTrackerEvent(userId, "tracker_heartbeat", details as unknown as Record<string, unknown>);
    } catch { /* never affects the app */ }
  };
  const first = window.setTimeout(() => void send(), 20_000);
  const timer = window.setInterval(() => void send(), HEARTBEAT_INTERVAL_MS);
  const onVisible = () => { if (document.visibilityState === "visible") void send(); };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    stopped = true;
    window.clearTimeout(first);
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
