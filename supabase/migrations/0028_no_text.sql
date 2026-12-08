-- "No text": the videos show only the home (no address intro, room names or end card).
alter table public.listings add column if not exists no_text boolean not null default false;
notify pgrst, 'reload schema';
