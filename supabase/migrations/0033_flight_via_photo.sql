-- Photo to photo to photo: a "Room to room" clip can pass through a middle photo on its way to the end frame.
-- via_photo_path = the middle stop; flight = the second fal.ai take (status/response urls) while it's being made.
alter table public.shots add column if not exists via_photo_path text;
alter table public.shots add column if not exists flight jsonb;
notify pgrst, 'reload schema';
