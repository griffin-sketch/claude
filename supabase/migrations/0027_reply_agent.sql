-- The reply agent: when a realtor answers an outreach text, it asks for the listing link, makes the video pack
-- in the owner's account with the realtor's branding, and (once approved) texts them the link.
-- Only the server (service role) reads or writes these tables: row level security is on with no policies.

create table if not exists public.agent_leads (
  id              uuid primary key default gen_random_uuid(),
  location_id     text not null,                 -- GHL sub-account
  contact_id      text not null,                 -- GHL contact
  name            text not null default '',
  phone           text not null default '',
  company         text not null default '',
  address         text not null default '',      -- the listing the pack is for
  city_line       text not null default '',
  state           text not null default 'new' check (state in
                    ('new', 'asked_link', 'queued', 'needs_photos', 'making', 'ready', 'sent', 'needs_you', 'declined', 'stopped')),
  link            text,                          -- where the photos come from
  listing_id      uuid references public.listings (id) on delete set null,
  draft           text,                          -- the delivery text waiting for approval
  note            text,                          -- why it needs Griffin, or what went wrong
  last_inbound_id text,                          -- the last reply handled (GHL can call twice)
  from_number     text,                          -- our number they texted, so replies come from it
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (location_id, contact_id)
);
-- (for a database that ran an earlier draft of this file without 'needs_photos')
alter table public.agent_leads drop constraint if exists agent_leads_state_check;
alter table public.agent_leads add constraint agent_leads_state_check check (state in
  ('new', 'asked_link', 'queued', 'needs_photos', 'making', 'ready', 'sent', 'needs_you', 'declined', 'stopped'));
create index if not exists agent_leads_state_idx on public.agent_leads (state, updated_at desc);

create table if not exists public.agent_log (
  id      bigserial primary key,
  lead_id uuid not null references public.agent_leads (id) on delete cascade,
  at      timestamptz not null default now(),
  kind    text not null,          -- in, out, made, note
  body    text not null default ''
);
create index if not exists agent_log_lead_idx on public.agent_log (lead_id, at);
create index if not exists agent_log_made_idx on public.agent_log (kind, at);

alter table public.agent_leads enable row level security;
alter table public.agent_log enable row level security;

-- A pack the agent makes skips the clip review and goes straight to the final videos.
alter table public.listings add column if not exists auto_render boolean not null default false;

notify pgrst, 'reload schema';
