-- screen sharing session kind
alter table monitoring_sessions drop constraint if exists monitoring_sessions_kind_check;
alter table monitoring_sessions add constraint monitoring_sessions_kind_check check (kind in ('camera','microphone','screen'));

-- geofences: a place with a radius; alert on enter/leave
create table if not exists geofences (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  device_id uuid not null references devices(id) on delete cascade,
  name text not null check (length(name) between 1 and 60),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  radius_m int not null check (radius_m between 50 and 20000),
  on_enter boolean not null default true,
  on_leave boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists geofences_device on geofences(device_id);
create table if not exists geofence_state (
  fence_id uuid primary key references geofences(id) on delete cascade,
  device_id uuid not null references devices(id) on delete cascade,
  inside boolean, updated_at timestamptz not null default now()
);

-- latest app-usage snapshot per device
create table if not exists app_usage (
  device_id uuid primary key references devices(id) on delete cascade,
  day date not null,
  items jsonb not null default '[]',
  at timestamptz not null default now()
);
