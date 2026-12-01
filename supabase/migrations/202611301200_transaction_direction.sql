-- UPI credits (refunds, money received) alongside debits.
alter table public.transactions
  add column if not exists direction text not null default 'debit'
  check (direction in ('debit', 'credit'));

comment on column public.transactions.direction is
  'debit = money out (published to Monarch as a negative amount); credit = money in (positive).';
