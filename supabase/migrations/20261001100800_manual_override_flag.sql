-- Flag a travel claim line whose distance came from a human-entered meter
-- reading (activity_events.manual_distance_km) rather than GPS measurement,
-- so an approving manager can see it. Approval routing itself needs no
-- change: every claim already requires the manager's explicit
-- decide_expense_claim — this closes a visibility gap, not a routing one.
ALTER TABLE public.expense_claim_lines
  ADD COLUMN IF NOT EXISTS is_manual_override boolean NOT NULL DEFAULT false;
