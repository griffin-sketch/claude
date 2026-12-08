-- A realtor's own end card image (replaces our outro card) and a separate small mark for the corner logo.
-- Both are paths in the "branding" bucket.
alter table public.listings add column if not exists end_card_path text;
alter table public.listings add column if not exists bug_path text;
