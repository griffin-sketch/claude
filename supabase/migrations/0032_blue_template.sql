-- Template 14 · Blue (Plus Jakarta Sans, blue accent bar, framed end card). Private: owner account only.
alter table public.listings drop constraint if exists listings_template_check;
alter table public.listings add constraint listings_template_check check (template between 1 and 14);
notify pgrst, 'reload schema';
