-- Tag which path closed the day. Production's run_auto_end_day() is already a
-- live, mature, independently-built auto-checkout (pre-warnings, last-activity
-- timestamp heuristics, close_in_progress_visits/cancel_planned_visits/
-- mark_unproductive, back-fills older open days) — NOT replaced here. This
-- migration only adds attendance.check_out_type and a single extra assignment
-- (check_out_type = 'auto') inside its existing auto-close UPDATE, so the new
-- checkout-travel-leg feature (next migration) can tell an automatic checkout
-- from a manual one and skip charging a last-leg expense for an automatic one.
-- Everything else in the function is byte-identical to what was already live.

ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS check_out_type text NOT NULL DEFAULT 'manual'
    CHECK (check_out_type IN ('manual', 'auto'));

CREATE OR REPLACE FUNCTION public.run_auto_end_day()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  p RECORD;
  v_tz TEXT;
  v_local TIMESTAMP;
  v_today DATE;
  v_close TIME;
  v_warn TIME;
  a RECORD;
  v_last TIMESTAMPTZ;
  v_closed INT := 0;
  v_warned INT := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT * INTO p FROM public.auto_end_day_policy LIMIT 1;
  IF NOT FOUND OR NOT p.is_enabled THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;

  v_tz := COALESCE(NULLIF(p.timezone, ''), 'Asia/Kolkata');
  v_local := now() AT TIME ZONE v_tz;
  v_today := v_local::date;
  v_close := COALESCE(p.auto_close_time::time, '22:00'::time);
  v_warn := COALESCE(NULLIF(p.pre_warning_time::text, '')::time,
                     v_close - make_interval(mins => COALESCE(p.pre_warning_minutes_before, 30)));

  -- Pre-warning: once per user per day
  IF p.pre_warning_enabled AND v_local::time >= v_warn AND v_local::time < v_close THEN
    FOR a IN
      SELECT at.user_id FROM public.attendance at
      WHERE at.date = v_today AND at.check_in_time IS NOT NULL AND at.check_out_time IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.notifications n
          WHERE n.user_id = at.user_id AND n.type = 'auto_day_warning'
            AND (n.created_at AT TIME ZONE v_tz)::date = v_today)
    LOOP
      PERFORM public.send_notification(a.user_id, 'Your day will end automatically',
        'You have not checked out yet. Your day will be auto-closed at ' || to_char(v_close, 'HH24:MI') || '.',
        'auto_day_warning', 'attendance', NULL);
      v_warned := v_warned + 1;
    END LOOP;
  END IF;

  -- Auto-close: today's open days after close time, plus any older open days
  FOR a IN
    SELECT at.* FROM public.attendance at
    WHERE at.check_in_time IS NOT NULL AND at.check_out_time IS NULL
      AND (at.date < v_today OR (at.date = v_today AND v_local::time >= v_close))
  LOOP
    SELECT MAX(t) INTO v_last FROM (
      SELECT GREATEST(ae.end_time, ae.start_time, ae.status_changed_at, ae.created_at) AS t
      FROM public.activity_events ae
      WHERE ae.user_id = a.user_id AND ae.activity_date = a.date
        AND p.last_activity_source <> 'last_order_only'
      UNION ALL
      SELECT o.created_at FROM public.orders o
      WHERE o.user_id = a.user_id AND (o.created_at AT TIME ZONE v_tz)::date = a.date
    ) s;
    v_last := LEAST(COALESCE(GREATEST(v_last, a.check_in_time), a.check_in_time),
                    ((a.date + v_close) AT TIME ZONE v_tz));

    UPDATE public.attendance
    SET check_out_time = v_last,
        check_out_type = 'auto',
        total_hours = ROUND((EXTRACT(EPOCH FROM (v_last - a.check_in_time)) / 3600)::numeric, 2),
        notes = TRIM(BOTH ' ' FROM COALESCE(notes, '') || ' [Auto-closed]'),
        updated_at = now()
    WHERE id = a.id AND check_out_time IS NULL;

    IF p.close_in_progress_visits THEN
      UPDATE public.activity_events
      SET status = 'completed', end_time = COALESCE(end_time, v_last),
          outcome = CASE WHEN p.mark_unproductive AND outcome IS NULL THEN 'Unproductive' ELSE outcome END,
          status_changed_at = now()
      WHERE user_id = a.user_id AND activity_date = a.date AND status = 'in_progress';
    END IF;

    IF p.cancel_planned_visits THEN
      UPDATE public.activity_events SET status = 'cancelled', status_changed_at = now()
      WHERE user_id = a.user_id AND activity_date = a.date AND status = 'planned';
    END IF;

    v_closed := v_closed + 1;
  END LOOP;

  RETURN jsonb_build_object('closed', v_closed, 'warned', v_warned);
END;
$function$;
