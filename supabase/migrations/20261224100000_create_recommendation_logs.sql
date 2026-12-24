-- One row per AI picker request, written by the recommend-movies function.
-- No user id is stored. Only admins can read it from the browser.
create table public.recommendation_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamp with time zone not null default now(),
  media_type text not null check (media_type in ('movie', 'tv')),
  locale text not null,
  request_text text not null default '',
  answers jsonb not null default '{}'::jsonb,
  query_plan jsonb,
  candidates jsonb not null default '[]'::jsonb,
  recommendations jsonb not null default '[]'::jsonb,
  used_fallback boolean not null default false,
  error text,
  duration_ms integer not null
);

create index recommendation_logs_created_idx
  on public.recommendation_logs (created_at desc);

alter table public.recommendation_logs enable row level security;

revoke all on public.recommendation_logs from public, anon, authenticated;
grant select on public.recommendation_logs to authenticated;
grant insert on public.recommendation_logs to service_role;

-- app_metadata can only be changed with the service role, never by the user.
create policy "Admins can read recommendation logs"
on public.recommendation_logs
for select
to authenticated
using (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');
