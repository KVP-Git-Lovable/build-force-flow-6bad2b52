-- Vehicle types for Travel Allowance: Bike / Car / Truck / Bus / Outstation
-- (Outstation = no vehicle used, so no per-km TA that day).
CREATE TABLE IF NOT EXISTS public.vehicle_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  icon text,
  is_no_vehicle boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.vehicle_types (name, icon, is_no_vehicle, sort_order) VALUES
  ('Bike', 'bike', false, 1),
  ('Car', 'car', false, 2),
  ('Truck', 'truck', false, 3),
  ('Bus', 'bus', false, 4),
  ('Outstation', 'map-pin-off', true, 5)
ON CONFLICT (name) DO NOTHING;

ALTER TABLE public.vehicle_types ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "vehicle_types read authenticated" ON public.vehicle_types;
CREATE POLICY "vehicle_types read authenticated" ON public.vehicle_types FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "vehicle_types admin write" ON public.vehicle_types;
CREATE POLICY "vehicle_types admin write" ON public.vehicle_types FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (has_role(auth.uid(), 'admin'::app_role));
DROP TRIGGER IF EXISTS update_vehicle_types_updated_at ON public.vehicle_types;
CREATE TRIGGER update_vehicle_types_updated_at BEFORE UPDATE ON public.vehicle_types
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Per-vehicle rate history, same date-effective pattern as ta_rate_history.
CREATE TABLE IF NOT EXISTS public.vehicle_rate_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_type_id uuid NOT NULL REFERENCES public.vehicle_types(id) ON DELETE CASCADE,
  per_km_rate numeric NOT NULL DEFAULT 0,
  effective_from date NOT NULL,
  effective_to date,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vehicle_type_id, effective_from)
);
ALTER TABLE public.vehicle_rate_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "vehicle_rate_history read authenticated" ON public.vehicle_rate_history;
CREATE POLICY "vehicle_rate_history read authenticated" ON public.vehicle_rate_history FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "vehicle_rate_history admin write" ON public.vehicle_rate_history;
CREATE POLICY "vehicle_rate_history admin write" ON public.vehicle_rate_history FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (has_role(auth.uid(), 'admin'::app_role));
DROP TRIGGER IF EXISTS update_vehicle_rate_history_updated_at ON public.vehicle_rate_history;
CREATE TRIGGER update_vehicle_rate_history_updated_at BEFORE UPDATE ON public.vehicle_rate_history
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Which vehicle types a role (security profile) is allowed to use.
CREATE TABLE IF NOT EXISTS public.role_vehicle_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES public.security_profiles(id) ON DELETE CASCADE,
  vehicle_type_id uuid NOT NULL REFERENCES public.vehicle_types(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_id, vehicle_type_id)
);
ALTER TABLE public.role_vehicle_types ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "role_vehicle_types read authenticated" ON public.role_vehicle_types;
CREATE POLICY "role_vehicle_types read authenticated" ON public.role_vehicle_types FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "role_vehicle_types admin write" ON public.role_vehicle_types;
CREATE POLICY "role_vehicle_types admin write" ON public.role_vehicle_types FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- One vehicle choice per user per day, made on the Activities page.
CREATE TABLE IF NOT EXISTS public.daily_vehicle_selections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  activity_date date NOT NULL,
  vehicle_type_id uuid NOT NULL REFERENCES public.vehicle_types(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, activity_date)
);
ALTER TABLE public.daily_vehicle_selections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "daily_vehicle_selections select own or team" ON public.daily_vehicle_selections;
CREATE POLICY "daily_vehicle_selections select own or team" ON public.daily_vehicle_selections FOR SELECT TO authenticated
USING (
  user_id = auth.uid()
  OR has_role(auth.uid(), 'admin'::app_role)
  OR user_id IN (SELECT sub.user_id FROM public.get_user_hierarchy(auth.uid()) sub)
);
DROP POLICY IF EXISTS "daily_vehicle_selections write own" ON public.daily_vehicle_selections;
CREATE POLICY "daily_vehicle_selections write own" ON public.daily_vehicle_selections FOR INSERT TO authenticated
WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "daily_vehicle_selections update own" ON public.daily_vehicle_selections;
CREATE POLICY "daily_vehicle_selections update own" ON public.daily_vehicle_selections FOR UPDATE TO authenticated
USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "daily_vehicle_selections admin manage" ON public.daily_vehicle_selections;
CREATE POLICY "daily_vehicle_selections admin manage" ON public.daily_vehicle_selections FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (has_role(auth.uid(), 'admin'::app_role));
DROP TRIGGER IF EXISTS update_daily_vehicle_selections_updated_at ON public.daily_vehicle_selections;
CREATE TRIGGER update_daily_vehicle_selections_updated_at BEFORE UPDATE ON public.daily_vehicle_selections
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.vehicle_rate_history (vehicle_type_id, per_km_rate, effective_from, note)
SELECT vt.id, 0, '2000-01-01'::date, 'Initial rate'
FROM public.vehicle_types vt
WHERE vt.is_no_vehicle = false
ON CONFLICT (vehicle_type_id, effective_from) DO NOTHING;

-- One-table Travel Allowance setup: fixed TA per vehicle + per-employee exceptions per vehicle.
ALTER TABLE public.vehicle_types
  ADD COLUMN IF NOT EXISTS fixed_ta_amount numeric NOT NULL DEFAULT 0 CHECK (fixed_ta_amount >= 0);

CREATE TABLE IF NOT EXISTS public.vehicle_user_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_type_id uuid NOT NULL REFERENCES public.vehicle_types(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  per_km_rate numeric CHECK (per_km_rate IS NULL OR per_km_rate >= 0),
  fixed_ta_amount numeric CHECK (fixed_ta_amount IS NULL OR fixed_ta_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vehicle_type_id, user_id)
);
ALTER TABLE public.vehicle_user_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "vehicle_user_overrides admin all" ON public.vehicle_user_overrides;
CREATE POLICY "vehicle_user_overrides admin all" ON public.vehicle_user_overrides FOR ALL TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (has_role(auth.uid(), 'admin'::app_role));
DROP POLICY IF EXISTS "vehicle_user_overrides own read" ON public.vehicle_user_overrides;
CREATE POLICY "vehicle_user_overrides own read" ON public.vehicle_user_overrides FOR SELECT TO authenticated
USING (user_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicle_user_overrides TO authenticated;
GRANT ALL ON public.vehicle_user_overrides TO service_role;
DROP TRIGGER IF EXISTS update_vehicle_user_overrides_updated_at ON public.vehicle_user_overrides;
CREATE TRIGGER update_vehicle_user_overrides_updated_at BEFORE UPDATE ON public.vehicle_user_overrides
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
