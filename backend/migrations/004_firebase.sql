-- Firebase (MEHAR FINANCE) login: a user/device is matched by their Firebase uid.
-- The admin email is the parent; every other Firebase user auto-becomes a monitored device under the admin.
alter table users add column if not exists firebase_uid text;
create unique index if not exists users_firebase_uid on users(firebase_uid) where firebase_uid is not null;
alter table devices add column if not exists firebase_uid text;
create unique index if not exists devices_firebase_uid on devices(firebase_uid) where firebase_uid is not null;
