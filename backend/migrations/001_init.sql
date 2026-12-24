create table roles (name text primary key);
insert into roles values ('parent'), ('monitored_device');

create table users (
  id uuid primary key default gen_random_uuid(),
  role text not null default 'parent' references roles(name),
  name text not null check (length(name) between 1 and 80),
  email text not null check (email = lower(email)),
  password_hash text not null,
  recovery_hash text not null,
  retention_days int not null default 30 check (retention_days between 1 and 365),
  created_at timestamptz not null default now()
);
create unique index users_email on users(email);

create table devices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  role text not null default 'monitored_device' references roles(name),
  name text not null check (length(name) between 1 and 60),
  model text not null default '',
  android text not null default '',
  install_id text not null,
  location_on boolean not null default true,
  location_interval_s int not null default 300 check (location_interval_s between 30 and 86400),
  low_battery int not null default 20 check (low_battery between 5 and 50),
  linked_at timestamptz not null default now()
);
create index devices_owner on devices(owner_id);

create table device_pairings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  device_id uuid references devices(id) on delete set null,
  created_at timestamptz not null default now()
);

-- granted = Android runtime permission; allowed = the switch the device user controls inside the app
create table device_permissions (
  device_id uuid not null references devices(id) on delete cascade,
  name text not null check (name in ('camera','microphone','location','background_location','notifications')),
  granted boolean not null default false,
  allowed boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (device_id, name)
);

create table device_status (
  device_id uuid primary key references devices(id) on delete cascade,
  online boolean not null default false,
  last_seen timestamptz,
  last_sync timestamptz,
  service text not null default 'off' check (service in ('off','limited','ready')),
  network text not null default 'unknown',
  battery int check (battery between 0 and 100),
  charging boolean,
  battery_temp real,
  battery_health text,
  battery_at timestamptz,
  low_alerted boolean not null default false,
  lat double precision, lng double precision, accuracy real, location_at timestamptz
);

create table battery_history (
  id bigserial primary key,
  device_id uuid not null references devices(id) on delete cascade,
  level int not null check (level between 0 and 100),
  charging boolean not null,
  temp real,
  at timestamptz not null default now()
);
create index battery_device_at on battery_history(device_id, at desc);

create table location_history (
  id bigserial primary key,
  device_id uuid not null references devices(id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy real,
  at timestamptz not null,
  unique (device_id, at)
);

create table monitoring_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  device_id uuid not null references devices(id) on delete cascade,
  kind text not null check (kind in ('camera','microphone')),
  state text not null default 'requested' check (state in ('requested','live','ended','failed')),
  requested_at timestamptz not null default now(),
  live_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  reason text
);
create index sessions_owner on monitoring_sessions(owner_id, requested_at desc);
create unique index one_open_session on monitoring_sessions(device_id) where state in ('requested','live');

create table activity_logs (
  id bigserial primary key,
  owner_id uuid not null references users(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  device_name text not null default '',
  type text not null,
  detail text not null default '',
  at timestamptz not null default now()
);
create index activity_owner on activity_logs(owner_id, id desc);

create table notifications (
  id bigserial primary key,
  owner_id uuid not null references users(id) on delete cascade,
  device_id uuid references devices(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  read_at timestamptz,
  at timestamptz not null default now()
);
create index notifications_owner on notifications(owner_id, id desc);

-- Files stay on the parent's phone. Only the details are kept here.
create table media_records (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  session_id uuid references monitoring_sessions(id) on delete set null,
  kind text not null check (kind in ('image','video','audio')),
  file_name text not null,
  bytes bigint not null default 0,
  duration_ms bigint not null default 0,
  at timestamptz not null default now()
);
create index media_owner on media_records(owner_id, at desc);

create table refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  family uuid not null,
  user_id uuid references users(id) on delete cascade,
  device_id uuid references devices(id) on delete cascade,
  token_hash text not null unique,
  label text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  rotated_at timestamptz,
  revoked_at timestamptz,
  check ((user_id is null) <> (device_id is null))
);
create index refresh_family on refresh_tokens(family);

create table security_events (
  id bigserial primary key,
  user_id uuid references users(id) on delete cascade,
  type text not null,
  ip text,
  detail text not null default '',
  at timestamptz not null default now()
);
create index security_user on security_events(user_id, id desc);
