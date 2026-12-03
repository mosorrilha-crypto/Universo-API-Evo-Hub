-- The ledger amount remains the cash actually verified, never the service price.
-- Legacy entries are deliberately not inferred or backfilled.
alter table public.financial_transactions
  add column if not exists appointment_total_amount numeric,
  add column if not exists verified_payment_at timestamptz;
