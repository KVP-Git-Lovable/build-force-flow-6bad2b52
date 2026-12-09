-- Two people travelling to the same visit in one vehicle.
--
-- Additive only: three nullable/defaulted columns. Every existing activity
-- reads as 'solo', which is exactly how it behaves today.

ALTER TABLE public.activity_events
  ADD COLUMN IF NOT EXISTS travel_role text NOT NULL DEFAULT 'solo',
  ADD COLUMN IF NOT EXISTS shared_with_activity_id uuid REFERENCES public.activity_events(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS travel_group_id uuid;

-- solo      : travelled alone. Priced as before.
-- driver    : paid for this journey. Priced as before.
-- passenger : rode with someone else. No travel allowance of its own.
-- shared    : public transport fare genuinely split, each leg keeps what that
--             person paid.
ALTER TABLE public.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_travel_role_check;
ALTER TABLE public.activity_events
  ADD CONSTRAINT activity_events_travel_role_check
  CHECK (travel_role IN ('solo', 'driver', 'passenger', 'shared'));

COMMENT ON COLUMN public.activity_events.travel_role IS
  'solo | driver | passenger | shared. A passenger earns no travel allowance; the driver or the split legs carry the cost.';
COMMENT ON COLUMN public.activity_events.shared_with_activity_id IS
  'For a passenger, the activity that is actually being paid for this journey.';
COMMENT ON COLUMN public.activity_events.travel_group_id IS
  'Shared by every leg of one journey, so a split reads as one trip rather than duplicate claims.';

CREATE INDEX IF NOT EXISTS activity_events_travel_group_idx
  ON public.activity_events (travel_group_id) WHERE travel_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_events_shared_with_idx
  ON public.activity_events (shared_with_activity_id) WHERE shared_with_activity_id IS NOT NULL;

-- Who else went to the same place at the same time.
-- Read-only. Creates no table and changes no data. Safe to re-run.
CREATE OR REPLACE FUNCTION public.find_travel_companions(_activity_id uuid)
RETURNS TABLE (
  activity_id uuid,
  user_id uuid,
  full_name text,
  activity_label text,
  start_time timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT a.* FROM public.activity_events a
    WHERE a.id = _activity_id
      AND (a.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'::app_role))
  )
  SELECT
    o.id,
    o.user_id,
    COALESCE(u.full_name, 'Unnamed'),
    NULLIF(concat_ws(' · ', o.activity_code, o.activity_name), ''),
    o.start_time
  FROM me
  JOIN public.activity_events o
    ON o.user_id <> me.user_id
   AND o.activity_date = me.activity_date
   AND (
        (me.lead_id     IS NOT NULL AND o.lead_id     = me.lead_id)
     OR (me.site_id     IS NOT NULL AND o.site_id     = me.site_id)
     OR (me.customer_id IS NOT NULL AND o.customer_id = me.customer_id)
   )
  JOIN public.users u ON u.id = o.user_id AND u.is_active
  ORDER BY o.start_time NULLS LAST
  LIMIT 20;
$$;
REVOKE EXECUTE ON FUNCTION public.find_travel_companions(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_travel_companions(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.find_travel_companions(uuid) IS
  'Colleagues with an activity at the same destination on the same day, for linking a shared journey. Caller must own the activity.';

-- The approver's backstop for a journey nobody declared.
-- Finds pairs where neither side declared a shared role: two people, same
-- destination, same day, both still marked 'solo', both being paid for the
-- trip. Read-only; never adjusts an amount.
CREATE OR REPLACE FUNCTION public.find_undeclared_shared_travel(_year_month text)
RETURNS TABLE (
  activity_date date,
  destination text,
  a_activity_id uuid,
  a_user_id uuid,
  a_name text,
  a_amount numeric,
  b_activity_id uuid,
  b_user_id uuid,
  b_name text,
  b_amount numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH visible AS (
    SELECT u.id FROM public.users u
    WHERE public.has_role(auth.uid(), 'admin'::app_role)
    UNION
    SELECT h.user_id FROM public.get_user_hierarchy(auth.uid()) h
  ),
  leg AS (
    SELECT a.id, a.user_id, a.activity_date, a.activity_name,
           a.lead_id, a.site_id, a.customer_id, a.manual_fare_amount
    FROM public.activity_events a
    WHERE a.user_id IN (SELECT id FROM visible)
      AND to_char(a.activity_date, 'YYYY-MM') = _year_month
      AND a.travel_role = 'solo'
      AND (a.lead_id IS NOT NULL OR a.site_id IS NOT NULL OR a.customer_id IS NOT NULL)
  ),
  pair AS (
    SELECT x.id AS a_id, x.user_id AS a_user, y.id AS b_id, y.user_id AS b_user,
           x.activity_date,
           COALESCE(l.name, s.site_name, c.name, x.activity_name) AS destination,
           x.manual_fare_amount AS a_fare, y.manual_fare_amount AS b_fare
    FROM leg x
    JOIN leg y
      ON y.activity_date = x.activity_date
     AND y.user_id <> x.user_id
     AND x.id < y.id
     AND (
          (x.lead_id     IS NOT NULL AND y.lead_id     = x.lead_id)
       OR (x.site_id     IS NOT NULL AND y.site_id     = x.site_id)
       OR (x.customer_id IS NOT NULL AND y.customer_id = x.customer_id)
     )
    LEFT JOIN public.leads l         ON l.id = x.lead_id
    LEFT JOIN public.project_sites s ON s.id = x.site_id
    LEFT JOIN public.customers c     ON c.id = x.customer_id
  )
  SELECT p.activity_date,
         p.destination,
         p.a_id, p.a_user, COALESCE(ua.full_name, 'Unnamed'), amt_a.v,
         p.b_id, p.b_user, COALESCE(ub.full_name, 'Unnamed'), amt_b.v
  FROM pair p
  JOIN public.users ua ON ua.id = p.a_user AND ua.is_active
  JOIN public.users ub ON ub.id = p.b_user AND ub.is_active
  CROSS JOIN LATERAL (
    SELECT COALESCE(p.a_fare, (public.get_activity_travel_expense(p.a_id) ->> 'amount')::numeric) AS v
  ) amt_a
  CROSS JOIN LATERAL (
    SELECT COALESCE(p.b_fare, (public.get_activity_travel_expense(p.b_id) ->> 'amount')::numeric) AS v
  ) amt_b
  WHERE amt_a.v > 0 AND amt_b.v > 0
  ORDER BY p.activity_date DESC, p.destination
  LIMIT 100;
$$;
REVOKE EXECUTE ON FUNCTION public.find_undeclared_shared_travel(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_undeclared_shared_travel(text) TO authenticated, service_role;
COMMENT ON FUNCTION public.find_undeclared_shared_travel(text) IS
  'Pairs of colleagues paid separately for what looks like one journey, for the approver to check. Scoped to the caller''s reporting line, or all users for an admin.';
