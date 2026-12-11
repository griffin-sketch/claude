-- Gifts set up before someone has an account: when a person signs up with this email, their new profile
-- starts with these free videos, and (if skip_trial) the free month is already counted as used.
create table if not exists public.pending_grants (
  email          text primary key,              -- lower-case
  bonus_credits  int not null default 0,
  skip_trial     boolean not null default false,
  note           text,
  created_at     timestamptz not null default now(),
  applied_at     timestamptz
);
alter table public.pending_grants enable row level security;   -- no policies: server and SQL editor only

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare g public.pending_grants;
begin
  select * into g from public.pending_grants where email = lower(new.email) and applied_at is null;
  insert into public.profiles (id, email, referral_code, bonus_credits, trial_used)
  values (new.id, new.email, public.new_referral_code(),
          coalesce(g.bonus_credits, 0), coalesce(g.skip_trial, false));
  if g.email is not null then
    update public.pending_grants set applied_at = now() where email = g.email;
  end if;
  return new;
end $$;

-- Add a gift (run in the SQL editor, not committed with real emails):
-- insert into public.pending_grants (email, bonus_credits, skip_trial, note) values ('someone@example.com', 1, true, '...');
