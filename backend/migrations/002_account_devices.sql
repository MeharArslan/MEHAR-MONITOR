-- No QR/pairing. The parent creates a monitored account (email + password);
-- the monitored phone just logs in with it and appears under the parent automatically.
drop table if exists device_pairings cascade;
alter table devices add column if not exists email text;
alter table devices add column if not exists password_hash text;
alter table devices alter column install_id set default '';
alter table devices alter column install_id drop not null;
create unique index if not exists devices_email on devices(email);
