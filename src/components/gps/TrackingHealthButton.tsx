import { useCallback, useState } from "react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { summarizeTrackingHealth, type DayHealth, type HealthEventRow, type AttendanceDay } from "@/utils/trackingHealthSummary";

interface Props {
  userId: string | null;
  userLabel: string;
  from: string;
  to: string;
}

const SIDE_STYLE: Record<string, string> = {
  phone: "bg-amber-50 text-amber-900 border-amber-200",
  app: "bg-red-50 text-red-900 border-red-200",
  unknown: "bg-muted text-muted-foreground border-border",
};
const SIDE_LABEL: Record<string, string> = { phone: "Phone / user side", app: "App side", unknown: "Unclear" };

const hm = (iso: string | null) => (iso ? format(new Date(iso), "HH:mm") : "--");

/**
 * "Tracking health log" — per person and day, built from the periodic
 * heartbeats the app writes to gps_tracker_events (see services/trackerHeartbeat.ts).
 * Read-only; separate from the existing "tracking issues" dialog.
 */
export function TrackingHealthButton({ userId, userLabel, from, to }: Props) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [days, setDays] = useState<DayHealth[] | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(false);
    try {
      const rows: HealthEventRow[] = [];
      for (let page = 0; page < 6; page++) {
        const { data, error: err } = await supabase
          .from("gps_tracker_events")
          .select("event, details, platform, occurred_at")
          .eq("user_id", userId)
          .in("event", ["tracker_heartbeat", "tracker_started", "tracking_stopped"])
          .gte("occurred_at", `${from}T00:00:00`)
          .lte("occurred_at", `${to}T23:59:59`)
          .order("occurred_at", { ascending: true })
          .range(page * 1000, page * 1000 + 999);
        if (err) throw err;
        rows.push(...((data ?? []) as HealthEventRow[]));
        if (!data || data.length < 1000) break;
      }
      const { data: att } = await supabase
        .from("attendance")
        .select("date, check_in_time, check_out_time")
        .eq("user_id", userId)
        .gte("date", from)
        .lte("date", to);
      const pointTimes: string[] = [];
      for (let page = 0; page < 6; page++) {
        const { data: pts, error: perr } = await supabase
          .from("gps_tracking")
          .select("timestamp")
          .eq("user_id", userId)
          .gte("timestamp", `${from}T00:00:00`)
          .lte("timestamp", `${to}T23:59:59`)
          .order("timestamp", { ascending: true })
          .range(page * 1000, page * 1000 + 999);
        if (perr) break;
        pointTimes.push(...(pts ?? []).map((p: any) => p.timestamp as string));
        if (!pts || pts.length < 1000) break;
      }
      setDays(summarizeTrackingHealth(rows, { attendance: (att ?? []) as AttendanceDay[], pointTimes }));
    } catch {
      setError(true);
      setDays(null);
    } finally {
      setLoading(false);
    }
  }, [userId, from, to]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) void load();
  };

  return (
    <>
      <Button variant="outline" className="w-full" onClick={() => onOpenChange(true)}>
        Tracking health log (phone vs app)
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Tracking health log</DialogTitle>
            <p className="text-xs text-muted-foreground">
              {userLabel} · {from === to ? from : `${from} to ${to}`}
            </p>
          </DialogHeader>

          {loading && <p className="text-sm text-muted-foreground py-4">Loading…</p>}
          {!loading && error && <p className="text-sm text-destructive py-4">Could not load the log. Try again.</p>}
          {!loading && !error && days && days.length === 0 && (
            <p className="text-sm text-muted-foreground py-4">
              No tracking records or check-ins for this range.
            </p>
          )}
          {!loading && !error && days && days.length > 0 && (
            <div className="space-y-3">
              {days.map((d) => (
                <div key={d.date} className="rounded-md border p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold">{format(new Date(`${d.date}T00:00:00`), "EEE, MMM d")}</p>
                    <p className="text-xs text-muted-foreground">
                      {d.heartbeats} snapshot{d.heartbeats === 1 ? "" : "s"} · {d.starts} start{d.starts === 1 ? "" : "s"}
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {d.platform ?? "unknown platform"}
                    {d.device ? ` · ${d.device}` : ""}
                    {d.appVersion ? ` · app ${d.appVersion}` : ""}
                    {d.heartbeats ? ` · active ${hm(d.firstAt)}–${hm(d.lastAt)} · longest silence ${d.maxGapMin} min` : ""}
                  </p>
                  {d.findings.length === 0 && (
                    <p className="text-xs text-emerald-700">No problems detected in the last snapshot.</p>
                  )}
                  {d.findings.map((f, i) => (
                    <div key={i} className={cn("rounded border px-2 py-1.5 text-xs", SIDE_STYLE[f.side])}>
                      <span className="font-semibold">{SIDE_LABEL[f.side]}: </span>
                      {f.text}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
