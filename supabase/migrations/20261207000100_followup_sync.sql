create table public.followup_devices (
  id uuid primary key,
  label text not null check (char_length(label) between 1 and 80),
  code_hash text not null unique,
  expires bigint not null,
  token_hash text unique,
  linked bigint
);

create table public.followup_state (
  id integer primary key check (id = 1),
  revision bigint not null,
  data jsonb not null
);

alter table public.followup_devices enable row level security;
alter table public.followup_state enable row level security;
revoke all on public.followup_devices, public.followup_state from public, anon, authenticated;
grant select, insert, update, delete on public.followup_devices, public.followup_state to service_role;
