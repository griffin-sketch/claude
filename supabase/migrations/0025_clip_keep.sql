-- Cut a clip by hand: only its first N seconds are used in every video (e.g. the end of the AI clip drifts).
alter table public.shots add column if not exists keep real check (keep is null or keep between 1 and 10);
notify pgrst, 'reload schema';
