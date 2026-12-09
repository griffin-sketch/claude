-- Custom video requests from gettourvo.com/custom. Only the server (service role) reads or writes them.
create table if not exists public.custom_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  phone text,
  email text,
  listing text not null,
  length text not null,
  price int not null,
  festive boolean not null default false,
  notes text,
  status text not null default 'new' check (status in ('new', 'contacted', 'done', 'dismissed'))
);
alter table public.custom_requests enable row level security;
