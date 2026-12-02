-- Free month: canceling during the trial ends it right away, and the video made with the trial is locked.
-- Run in Supabase: SQL Editor -> paste -> Run. Safe to run once on top of 0025.
--
-- How it works:
--   * A video paid for with a plan credit while the plan is still in its free month is marked from_trial.
--   * Cancel during the free month (Stripe webhook) -> the plan ends now and every from_trial listing is locked:
--     its finished videos and clips can't be played, downloaded or shared until they pay.
--   * The first real payment (any invoice with money in it) clears from_trial and unlocks everything for good.

alter table public.listings
  add column if not exists from_trial boolean not null default false, -- paid for with the free month's video
  add column if not exists locked     boolean not null default false; -- free month canceled before paying

-- ---------------------------------------------------------------- spend one video on a listing
-- Same as 0010, plus: a credit spent during the free month marks the listing from_trial.
create or replace function public.use_credit(p_listing uuid, p_user uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_paid     boolean;
  v_trialing boolean := false;
begin
  select paid into v_paid from listings where id = p_listing and user_id = p_user for update;
  if v_paid is null then
    raise exception 'listing not found';
  end if;
  if v_paid then
    return true;
  end if;
  update profiles set credits = credits - 1
   where id = p_user and credits > 0 and plan <> 'none' and plan_status in ('active', 'trialing')
   returning plan_status = 'trialing' into v_trialing;
  if not found then
    -- free referral videos are never locked
    update profiles set bonus_credits = bonus_credits - 1 where id = p_user and bonus_credits > 0;
    if not found then
      return false;
    end if;
    v_trialing := false;
  end if;
  update listings
     set paid = true, paid_via = 'credit', from_trial = coalesce(v_trialing, false), status = 'queued', error = null
   where id = p_listing;
  return true;
end $$;
revoke execute on function public.use_credit(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- lock / unlock (server only)
create or replace function public.lock_trial_videos(p_user uuid) returns integer
language sql security definer set search_path = public as $$
  with u as (update listings set locked = true where user_id = p_user and from_trial and not locked returning 1)
  select count(*)::int from u;
$$;
revoke execute on function public.lock_trial_videos(uuid) from public, anon, authenticated;

create or replace function public.unlock_paid_videos(p_user uuid) returns integer
language sql security definer set search_path = public as $$
  with u as (update listings set locked = false, from_trial = false where user_id = p_user and (from_trial or locked) returning 1)
  select count(*)::int from u;
$$;
revoke execute on function public.unlock_paid_videos(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- realtors can't unlock their own listing
create or replace function public.guard_listing_lock() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), 'service_role') <> 'service_role'
     and (new.locked is distinct from old.locked or new.from_trial is distinct from old.from_trial) then
    raise exception 'lock fields can only be changed by the server';
  end if;
  return new;
end $$;
drop trigger if exists listings_guard_lock on public.listings;
create trigger listings_guard_lock before update on public.listings
  for each row execute function public.guard_listing_lock();

-- ---------------------------------------------------------------- storage: locked videos and clips can't be read
-- Paths are <bucket>/<user id>/<listing id>/<file>. Same as 0001's "own files read", minus locked listings.
create or replace function public.listing_locked(p_listing text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from listings where id::text = p_listing and locked);
$$;

drop policy if exists "own files read" on storage.objects;
create policy "own files read" on storage.objects for select
  using (bucket_id in ('photos', 'clips', 'videos', 'branding')
         and (storage.foldername(name))[1] = auth.uid()::text
         and not (bucket_id in ('clips', 'videos') and public.listing_locked((storage.foldername(name))[2])));

notify pgrst, 'reload schema';
