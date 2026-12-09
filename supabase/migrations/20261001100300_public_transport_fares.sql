-- Public transport (bus / cab) fares on activities.
--
-- Travel allowance is otherwise km x rate. A bus or cab is a fare the employee
-- paid, so it needs an amount of its own and a way to mark which vehicles are
-- charged that way.

ALTER TABLE public.activity_events
  ADD COLUMN IF NOT EXISTS manual_fare_amount numeric;
COMMENT ON COLUMN public.activity_events.manual_fare_amount IS
  'Fare paid for public transport on this activity. NULL means the km x rate calculation applies.';

ALTER TABLE public.vehicle_types
  ADD COLUMN IF NOT EXISTS is_fare_based boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.vehicle_types.is_fare_based IS
  'When true the rate/km and fixed price are ignored and the employee enters the fare they paid.';

-- Link a public transport fare to the activity it was paid for.
-- A fare is a reimbursement claim, so it belongs in additional_expenses where
-- the approve / reject / auto-approve machinery already lives.
ALTER TABLE public.additional_expenses
  ADD COLUMN IF NOT EXISTS activity_id uuid REFERENCES public.activity_events(id) ON DELETE SET NULL;
COMMENT ON COLUMN public.additional_expenses.activity_id IS
  'The activity whose public transport fare produced this claim. NULL for a claim entered directly in the Expenses module.';
CREATE UNIQUE INDEX IF NOT EXISTS additional_expenses_activity_id_key
  ON public.additional_expenses (activity_id)
  WHERE activity_id IS NOT NULL;

-- The category public transport fares are filed under.
-- auto_approval_limit is deliberately NULL: with no limit set, every fare goes
-- to an approver.
INSERT INTO public.expense_categories (name, is_active, auto_approval_limit)
SELECT 'Public Transport', true, NULL
WHERE NOT EXISTS (
  SELECT 1 FROM public.expense_categories WHERE name = 'Public Transport'
);
