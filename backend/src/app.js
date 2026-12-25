import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { randomUUID } from 'node:crypto';
import { hashSecret, checkSecret, sha, token, code, cleanCode } from './crypto.js';
import { makeHub, PERMS } from './hub.js';
import { makeFirebaseVerifier } from './firebase.js';

const ACCESS = '15m', REFRESH_DAYS = 60;
const T = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const uuid = { type: 'string', format: 'uuid' };
const body = (properties, required = Object.keys(properties)) => ({ body: { type: 'object', additionalProperties: false, required, properties } });
const idParam = { params: { type: 'object', properties: { id: uuid }, required: ['id'] } };
const err = (status, code2, message) => Object.assign(new Error(message), { statusCode: status, code: code2 });

const DEVICE = `select d.id,d.name,coalesce(d.email,'') email,d.model,d.android,d.location_on "locationOn",d.location_interval_s "locationIntervalS",d.low_battery "lowBattery",d.linked_at "linkedAt",
  s.online,s.last_seen "lastSeen",s.last_sync "lastSync",s.service,s.network,s.battery,s.charging,s.battery_temp "batteryTemp",s.battery_health "batteryHealth",s.battery_at "batteryAt",
  s.lat,s.lng,s.accuracy,s.location_at "locationAt",
  coalesce((select jsonb_object_agg(p.name,jsonb_build_object('granted',p.granted,'allowed',p.allowed)) from device_permissions p where p.device_id=d.id),'{}') permissions,
  (select jsonb_build_object('id',m.id,'kind',m.kind,'state',m.state,'since',coalesce(m.live_at,m.requested_at)) from monitoring_sessions m where m.device_id=d.id and m.state in ('requested','live')) session
  from devices d join device_status s on s.device_id=d.id`;

export async function buildApp({ db, cfg, verifyFirebase }) {
  const app = Fastify({ logger: cfg.logger ? { redact: ['req.headers.authorization'] } : false, trustProxy: cfg.trustProxy, bodyLimit: 128 * 1024 });
  const log = (e) => app.log.error(e);
  await app.register(jwt, { secret: cfg.jwt, sign: { expiresIn: ACCESS, algorithm: 'HS256' }, verify: { algorithms: ['HS256'] } });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });
  const hub = makeHub({ db, cfg, log }); app.decorate('hub', hub); app.addHook('onClose', async () => hub.close());

  app.setErrorHandler((e, req, reply) => {
    const s = e.statusCode ?? 500; if (s >= 500) req.log.error(e);
    reply.code(s).send({ code: e.validation ? 'invalid_input' : s === 429 ? 'too_many_requests' : s >= 500 ? 'server_error' : e.code ?? 'error', message: s >= 500 ? 'Something went wrong on the server.' : s === 429 ? 'Too many tries. Wait a minute and try again.' : e.message });
  });

  async function principal(req) {
    try { await req.jwtVerify(); } catch { throw err(401, 'unauthorized', 'Please sign in again.'); }
    const p = req.user;
    const ok = await db.one('select 1 from refresh_tokens where family=$1 and revoked_at is null and rotated_at is null and expires_at>now() limit 1', [p.sid]);
    if (!ok) throw err(401, 'unauthorized', 'Please sign in again.');
    return p;
  }
  const auth = (typ) => async (req) => { const p = await principal(req); if (p.typ !== typ) throw err(403, 'forbidden', 'Not available for this role.'); req.p = p; };
  const user = { preHandler: auth('user') }, device = { preHandler: auth('device') };
  const strict = { config: { rateLimit: { max: cfg.authPerMinute, timeWindow: '1 minute' } } };
  const event = (uid, type, req, detail = '') => db.q('insert into security_events(user_id,type,ip,detail) values($1,$2,$3,$4)', [uid, type, req.ip, detail]);

  async function issue(run, who, family = randomUUID(), label = '') {
    const refresh = token();
    await run.q(`insert into refresh_tokens(family,user_id,device_id,token_hash,label,expires_at) values($1,$2,$3,$4,$5,now()+interval '${REFRESH_DAYS} days')`, [family, who.typ === 'user' ? who.sub : null, who.typ === 'device' ? who.sub : null, sha(refresh), label.slice(0, 80)]);
    return { access: app.jwt.sign({ typ: who.typ, sub: who.sub, sid: family }), refresh };
  }
  const revokeAll = async (uid, except = null) => { const f = await db.q('update refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null and ($2::uuid is null or family<>$2) returning family', [uid, except]); new Set(f.map((x) => x.family)).forEach(hub.kick); };
  const me = (id) => db.one('select id,name,email,retention_days "retentionDays",created_at "createdAt" from users where id=$1', [id]);
  const owned = async (id, uid) => { const d = await db.one(`${DEVICE} where d.id=$1 and d.owner_id=$2`, [id, uid]); if (!d) throw err(404, 'not_found', 'Device not found.'); return d; };

  const DASH = (() => { try { return readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'); } catch { return '<h1>Mehar Monitor</h1>'; } })();
  for (const path of ['/', '/app']) app.get(path, { config: { rateLimit: false } }, (req, reply) => reply.type('text/html').send(DASH));
  app.get('/health', { config: { rateLimit: false } }, async () => { await db.q('select 1'); return { ok: true, app: 'mehar-monitor', version: '1.0.0' }; });

  // ---- account
  const email = { type: 'string', format: 'email', maxLength: 200 }, password = T(200, 8), label = T(80, 0);
  app.post('/v1/auth/register', { ...strict, schema: body({ name: T(80), email, password, label }, ['name', 'email', 'password']) }, async (req) => {
    if (cfg.registration !== 'open') throw err(403, 'registration_closed', 'New accounts are turned off on this server.');
    const recovery = code(16); const b = req.body;
    try {
      const u = await db.one('insert into users(name,email,password_hash,recovery_hash) values($1,$2,$3,$4) returning id', [b.name.trim() || 'Parent', b.email.trim().toLowerCase(), await hashSecret(b.password), await hashSecret(recovery)]);
      await event(u.id, 'registered', req);
      return { ...(await issue(db, { typ: 'user', sub: u.id }, undefined, b.label)), user: await me(u.id), recoveryCode: recovery.match(/.{4}/g).join('-') };
    } catch (e) { if (e.code === '23505') throw err(409, 'email_taken', 'This email already has an account.'); throw e; }
  });
  app.post('/v1/auth/login', { ...strict, schema: body({ email, password: T(200), label }, ['email', 'password']) }, async (req) => {
    const u = await db.one('select id,password_hash from users where email=$1', [req.body.email.trim().toLowerCase()]);
    if (!(await checkSecret(req.body.password, u?.password_hash))) { if (u) await event(u.id, 'login_failed', req); throw err(401, 'wrong_login', 'Email or password is wrong.'); }
    await event(u.id, 'login', req, req.body.label ?? '');
    return { ...(await issue(db, { typ: 'user', sub: u.id }, undefined, req.body.label)), user: await me(u.id) };
  });
  app.post('/v1/auth/refresh', { schema: body({ refresh: T(100, 20) }) }, async (req) => {
    const out = await db.tx(async (t) => {
      const r = await t.one('select * from refresh_tokens where token_hash=$1 for update', [sha(req.body.refresh)]);
      if (!r || r.revoked_at || r.expires_at < new Date()) return null;
      // A phone can lose the answer on a bad network, so the old token still works for one minute. Later use means it was copied.
      if (r.rotated_at && Date.now() - r.rotated_at > 60_000) { await t.q('update refresh_tokens set revoked_at=now() where family=$1 and revoked_at is null', [r.family]); if (r.user_id) await t.q('insert into security_events(user_id,type,ip) values($1,$2,$3)', [r.user_id, 'token_reuse', req.ip]); return { reuse: r.family }; }
      await t.q('update refresh_tokens set rotated_at=coalesce(rotated_at,now()) where id=$1', [r.id]);
      return issue(t, r.user_id ? { typ: 'user', sub: r.user_id } : { typ: 'device', sub: r.device_id }, r.family, r.label);
    });
    if (out?.reuse) hub.kick(out.reuse);
    if (!out?.access) throw err(401, 'unauthorized', 'Please sign in again.');
    return out;
  });
  app.post('/v1/auth/logout', user, async (req) => { await db.q('update refresh_tokens set revoked_at=now() where family=$1', [req.p.sid]); hub.kick(req.p.sid); return { ok: true }; });
  app.post('/v1/auth/recover', { ...strict, schema: body({ email, recoveryCode: T(40), password }) }, async (req) => {
    const u = await db.one('select id,recovery_hash from users where email=$1', [req.body.email.trim().toLowerCase()]);
    if (!(await checkSecret(cleanCode(req.body.recoveryCode), u?.recovery_hash))) { if (u) await event(u.id, 'recovery_failed', req); throw err(401, 'wrong_code', 'Email or recovery code is wrong.'); }
    const next = code(16); await db.q('update users set password_hash=$2,recovery_hash=$3 where id=$1', [u.id, await hashSecret(req.body.password), await hashSecret(next)]);
    await revokeAll(u.id); await event(u.id, 'password_reset', req); await hub.notify(u.id, null, 'security', 'Your password was reset', 'All other phones were signed out.');
    return { ok: true, recoveryCode: next.match(/.{4}/g).join('-') };
  });
  const confirm = async (req) => { const u = await db.one('select password_hash from users where id=$1', [req.p.sub]); if (!(await checkSecret(req.body.password, u?.password_hash))) throw err(403, 'wrong_password', 'The password is wrong.'); };
  app.post('/v1/auth/password', { ...user, ...strict, schema: body({ password: T(200), newPassword: password }) }, async (req) => {
    await confirm(req); await db.q('update users set password_hash=$2 where id=$1', [req.p.sub, await hashSecret(req.body.newPassword)]);
    await revokeAll(req.p.sub, req.p.sid); await event(req.p.sub, 'password_changed', req); await hub.notify(req.p.sub, null, 'security', 'Your password was changed', 'All other phones were signed out.'); return { ok: true };
  });
  app.post('/v1/me/recovery-code', { ...user, ...strict, schema: body({ password: T(200) }) }, async (req) => {
    await confirm(req); const c = code(16); await db.q('update users set recovery_hash=$2 where id=$1', [req.p.sub, await hashSecret(c)]); await event(req.p.sub, 'recovery_code_changed', req); return { recoveryCode: c.match(/.{4}/g).join('-') };
  });
  app.get('/v1/auth/sessions', user, async (req) => db.q('select family id,min(created_at) "since",max(created_at) "lastUsed",max(label) label,family=$2 current from refresh_tokens where user_id=$1 and revoked_at is null and expires_at>now() group by family order by 3 desc', [req.p.sub, req.p.sid]));
  app.delete('/v1/auth/sessions/:id', { ...user, schema: idParam }, async (req) => { const r = await db.q('update refresh_tokens set revoked_at=now() where family=$1 and user_id=$2 and revoked_at is null returning id', [req.params.id, req.p.sub]); if (!r.length) throw err(404, 'not_found', 'Not found.'); hub.kick(req.params.id); return { ok: true }; });
  app.get('/v1/security-events', user, async (req) => db.q('select type,ip,detail,at from security_events where user_id=$1 order by id desc limit 50', [req.p.sub]));
  app.get('/v1/me', user, async (req) => me(req.p.sub));
  app.patch('/v1/me', { ...user, schema: body({ name: T(80), retentionDays: { type: 'integer', minimum: 1, maximum: 365 } }, []) }, async (req) => { await db.q('update users set name=coalesce($2,name),retention_days=coalesce($3,retention_days) where id=$1', [req.p.sub, req.body.name ?? null, req.body.retentionDays ?? null]); return me(req.p.sub); });
  app.post('/v1/me/delete', { ...user, ...strict, schema: body({ password: T(200) }) }, async (req) => {
    await confirm(req); for (const d of await db.q('select id from devices where owner_id=$1', [req.p.sub])) await hub.dropDevice(d.id);
    await revokeAll(req.p.sub); await db.q('delete from users where id=$1', [req.p.sub]); return { ok: true };
  });

  // ---- the parent creates a monitored account; the phone just logs in with it (no pairing code, no QR)
  const permItems = { type: 'object', additionalProperties: false, properties: Object.fromEntries(PERMS.map((p) => [p, { type: 'object', additionalProperties: false, required: ['granted', 'allowed'], properties: { granted: { type: 'boolean' }, allowed: { type: 'boolean' } } }])) };
  app.post('/v1/devices', { ...user, schema: body({ name: T(60), email, password }) }, async (req) => {
    const b = req.body;
    try {
      const d = await db.tx(async (t) => {
        const dev = await t.one('insert into devices(owner_id,name,email,password_hash) values($1,$2,$3,$4) returning id,name', [req.p.sub, b.name.trim(), b.email.trim().toLowerCase(), await hashSecret(b.password)]);
        await t.q('insert into device_status(device_id) values($1)', [dev.id]);
        return dev;
      });
      await hub.activity(req.p.sub, d, 'created', d.name); hub.changed(req.p.sub, d.id);
      return owned(d.id, req.p.sub);
    } catch (e) { if (e.code === '23505') throw err(409, 'email_taken', 'This email is already used by another phone.'); throw e; }
  });
  // Change a monitored account's login password
  app.post('/v1/devices/:id/password', { ...user, schema: { ...idParam, ...body({ password }) } }, async (req) => {
    const d = await owned(req.params.id, req.p.sub);
    await db.q('update devices set password_hash=$2 where id=$1', [d.id, await hashSecret(req.body.password)]);
    await db.q('update refresh_tokens set revoked_at=now() where device_id=$1 and revoked_at is null', [d.id]);
    return { ok: true };
  });
  // The monitored phone signs in with the email/password the parent made
  app.post('/v1/auth/device-login', { ...strict, schema: body({ email: T(200), password: T(200), model: T(80, 0), android: T(40, 0), installId: T(80, 0) }, ['email', 'password']) }, async (req) => {
    const b = req.body; const dev = await db.one('select id,owner_id,password_hash,name from devices where email=$1', [b.email.trim().toLowerCase()]);
    if (!(await checkSecret(b.password, dev?.password_hash))) throw err(401, 'wrong_login', 'Email or password is wrong.');
    await db.q("update devices set model=coalesce(nullif($2,''),model),android=coalesce(nullif($3,''),android),install_id=coalesce(nullif($4,''),install_id) where id=$1", [dev.id, b.model, b.android, b.installId]);
    const parent = await db.one('select name from users where id=$1', [dev.owner_id]);
    return { ...(await issue(db, { typ: 'device', sub: dev.id }, undefined, b.model)), deviceId: dev.id, parentName: parent?.name ?? '' };
  });

  // ---- Firebase sign-in (MEHAR FINANCE account). Admin email = parent; everyone else auto-becomes a monitored device.
  const ADMIN_EMAIL = (cfg.adminEmail || '').toLowerCase();
  const fbVerify = verifyFirebase || (cfg.firebaseProjectId ? makeFirebaseVerifier(cfg.firebaseProjectId) : null);
  const ensureAdmin = async () => {
    let a = await db.one('select id,name from users where email=$1', [ADMIN_EMAIL]);
    if (!a) a = await db.one('insert into users(name,email,password_hash,recovery_hash) values($1,$2,$3,$4) returning id,name', ['Parent', ADMIN_EMAIL, await hashSecret(token()), await hashSecret(token())]);
    return a;
  };
  app.post('/v1/auth/firebase', { ...strict, schema: body({ idToken: T(8000), model: T(80, 0), android: T(40, 0), installId: T(80, 0) }, ['idToken']) }, async (req) => {
    if (!fbVerify || !ADMIN_EMAIL) throw err(503, 'firebase_off', 'Firebase sign-in is not set up on this server.');
    let tok; try { tok = await fbVerify(req.body.idToken); } catch { throw err(401, 'bad_token', 'Could not verify the sign-in. Please try again.'); }
    if (!tok.email) throw err(401, 'no_email', 'This account has no email address.');
    const b = req.body;
    if (tok.email === ADMIN_EMAIL) {
      let u = await db.one('select id,firebase_uid from users where firebase_uid=$1 or email=$2', [tok.uid, tok.email]);
      if (!u) u = await db.one('insert into users(name,email,password_hash,recovery_hash,firebase_uid) values($1,$2,$3,$4,$5) returning id,firebase_uid', [tok.name || 'Parent', tok.email, await hashSecret(token()), await hashSecret(token()), tok.uid]);
      else if (!u.firebase_uid) await db.q('update users set firebase_uid=$2 where id=$1', [u.id, tok.uid]);
      return { ...(await issue(db, { typ: 'user', sub: u.id }, undefined, tok.name || 'web')), user: await me(u.id), role: 'parent' };
    }
    const admin = await ensureAdmin();
    let d = await db.one('select id,name,owner_id from devices where firebase_uid=$1', [tok.uid]);
    if (!d) {
      d = await db.tx(async (t) => {
        const dev = await t.one('insert into devices(owner_id,name,firebase_uid,model,android,install_id) values($1,$2,$3,$4,$5,$6) returning id,name', [admin.id, (tok.name || tok.email).slice(0, 60), tok.uid, b.model || '', b.android || '', b.installId || '']);
        await t.q('insert into device_status(device_id) values($1)', [dev.id]);
        return dev;
      });
      await hub.activity(admin.id, d, 'created', d.name); hub.changed(admin.id, d.id);
    } else {
      await db.q("update devices set model=coalesce(nullif($2,''),model),android=coalesce(nullif($3,''),android),install_id=coalesce(nullif($4,''),install_id) where id=$1", [d.id, b.model || '', b.android || '', b.installId || '']);
    }
    return { ...(await issue(db, { typ: 'device', sub: d.id }, undefined, b.model || 'web')), deviceId: d.id, parentName: admin.name, role: 'device' };
  });

  // ---- devices, parent side
  app.get('/v1/devices', user, async (req) => db.q(`${DEVICE} where d.owner_id=$1 order by d.linked_at`, [req.p.sub]));
  app.get('/v1/devices/:id', { ...user, schema: idParam }, async (req) => owned(req.params.id, req.p.sub));
  app.patch('/v1/devices/:id', { ...user, schema: { ...idParam, ...body({ name: T(60), locationOn: { type: 'boolean' }, locationIntervalS: { type: 'integer', minimum: 30, maximum: 86400 }, lowBattery: { type: 'integer', minimum: 5, maximum: 50 } }, []) } }, async (req) => {
    const d = await owned(req.params.id, req.p.sub), b = req.body;
    await db.q('update devices set name=coalesce($2,name),location_on=coalesce($3,location_on),location_interval_s=coalesce($4,location_interval_s),low_battery=coalesce($5,low_battery) where id=$1', [d.id, b.name ?? null, b.locationOn ?? null, b.locationIntervalS ?? null, b.lowBattery ?? null]);
    if (b.locationOn !== undefined && b.locationOn !== d.locationOn) await hub.activity(req.p.sub, d, 'location_sharing', b.locationOn ? 'Location updates started' : 'Location updates stopped');
    await hub.pushSettings(d.id); hub.changed(req.p.sub, d.id); return owned(d.id, req.p.sub);
  });
  async function unlink(d, ownerId, by) { await hub.dropDevice(d.id); await hub.activity(ownerId, d, 'unlinked', `by ${by}`); if (by === 'device') await hub.notify(ownerId, null, 'unlinked', `${d.name} was unlinked`, 'The person using the phone removed the link.'); await db.q('delete from devices where id=$1', [d.id]); hub.changed(ownerId, d.id); }
  app.delete('/v1/devices/:id', { ...user, schema: idParam }, async (req) => { await unlink(await owned(req.params.id, req.p.sub), req.p.sub, 'parent'); return { ok: true }; });
  app.get('/v1/devices/:id/locations', { ...user, schema: { ...idParam, querystring: { type: 'object', properties: { from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, limit: { type: 'integer', minimum: 1, maximum: 1000, default: 300 } } } } }, async (req) => { const d = await owned(req.params.id, req.p.sub); return db.q('select lat,lng,accuracy,at from location_history where device_id=$1 and ($2::timestamptz is null or at>=$2) and ($3::timestamptz is null or at<$3) order by at desc limit $4', [d.id, req.query.from ?? null, req.query.to ?? null, req.query.limit]); });
  app.get('/v1/devices/:id/battery', { ...user, schema: idParam }, async (req) => { const d = await owned(req.params.id, req.p.sub); return db.q("select level,charging,temp,at from battery_history where device_id=$1 and at>now()-interval '7 days' order by at desc limit 500", [d.id]); });
  app.delete('/v1/devices/:id/history', { ...user, schema: idParam }, async (req) => { const d = await owned(req.params.id, req.p.sub); for (const t of ['location_history', 'battery_history']) await db.q(`delete from ${t} where device_id=$1`, [d.id]); await db.q('update device_status set lat=null,lng=null,accuracy=null,location_at=null where device_id=$1', [d.id]); await event(req.p.sub, 'history_deleted', req, d.name); return { ok: true }; });

  // ---- lists
  const page = { before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } };
  app.get('/v1/activity', { ...user, schema: { querystring: { type: 'object', properties: { ...page, deviceId: uuid, type: T(200), from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' } } } } }, async (req) => { const x = req.query; return db.q('select id,device_id "deviceId",device_name "deviceName",type,detail,at from activity_logs where owner_id=$1 and ($2::bigint is null or id<$2) and ($3::uuid is null or device_id=$3) and ($4::text[] is null or type=any($4)) and ($5::timestamptz is null or at>=$5) and ($6::timestamptz is null or at<$6) order by id desc limit $7', [req.p.sub, x.before ?? null, x.deviceId ?? null, x.type ? x.type.split(',') : null, x.from ?? null, x.to ?? null, x.limit]); });
  app.delete('/v1/activity', user, async (req) => { await db.q('delete from activity_logs where owner_id=$1', [req.p.sub]); return { ok: true }; });
  app.get('/v1/notifications', { ...user, schema: { querystring: { type: 'object', properties: { ...page, after: { type: 'integer', minimum: 0 } } } } }, async (req) => ({ unread: (await db.one('select count(*) n from notifications where owner_id=$1 and read_at is null', [req.p.sub])).n, items: await db.q('select id,device_id "deviceId",type,title,body,read_at "readAt",at from notifications where owner_id=$1 and ($2::bigint is null or id<$2) and ($3::bigint is null or id>$3) order by id desc limit $4', [req.p.sub, req.query.before ?? null, req.query.after ?? null, req.query.limit]) }));
  app.post('/v1/notifications/read', user, async (req) => { await db.q('update notifications set read_at=now() where owner_id=$1 and read_at is null', [req.p.sub]); return { ok: true }; });
  app.delete('/v1/notifications', user, async (req) => { await db.q('delete from notifications where owner_id=$1', [req.p.sub]); return { ok: true }; });
  app.get('/v1/sessions', { ...user, schema: { querystring: { type: 'object', properties: { deviceId: uuid, kind: { enum: ['camera', 'microphone'] } } } } }, async (req) => db.q('select s.id,s.device_id "deviceId",d.name "deviceName",s.kind,s.state,s.requested_at "requestedAt",s.live_at "liveAt",s.ended_at "endedAt",s.ended_by "endedBy",s.reason from monitoring_sessions s join devices d on d.id=s.device_id where s.owner_id=$1 and ($2::uuid is null or s.device_id=$2) and ($3::text is null or s.kind=$3) order by s.requested_at desc limit 100', [req.p.sub, req.query.deviceId ?? null, req.query.kind ?? null]));
  app.get('/v1/media', user, async (req) => db.q('select m.id,m.device_id "deviceId",coalesce(d.name,\'\') "deviceName",m.kind,m.file_name "fileName",m.bytes,m.duration_ms "durationMs",m.at from media_records m left join devices d on d.id=m.device_id where m.owner_id=$1 order by m.at desc limit 200', [req.p.sub]));
  app.post('/v1/media', { ...user, schema: body({ deviceId: uuid, sessionId: uuid, kind: { enum: ['image', 'video', 'audio'] }, fileName: T(200), bytes: { type: 'integer', minimum: 0 }, durationMs: { type: 'integer', minimum: 0 } }) }, async (req) => {
    const b = req.body, d = await owned(b.deviceId, req.p.sub); if (!(await db.one('select 1 from monitoring_sessions where id=$1 and device_id=$2', [b.sessionId, d.id]))) throw err(404, 'not_found', 'Session not found.');
    const r = await db.one('insert into media_records(owner_id,device_id,session_id,kind,file_name,bytes,duration_ms) values($1,$2,$3,$4,$5,$6,$7) returning id', [req.p.sub, d.id, b.sessionId, b.kind, b.fileName, b.bytes, b.durationMs]);
    await hub.activity(req.p.sub, d, b.kind === 'image' ? 'image_captured' : 'recording_saved', b.fileName); return r;
  });
  app.delete('/v1/media/:id', { ...user, schema: idParam }, async (req) => { await db.q('delete from media_records where id=$1 and owner_id=$2', [req.params.id, req.p.sub]); return { ok: true }; });

  // ---- geofences (a place + radius; alert on enter/leave)
  app.get('/v1/devices/:id/geofences', { ...user, schema: idParam }, async (req) => { await owned(req.params.id, req.p.sub); return db.q('select id,name,lat,lng,radius_m "radiusM",on_enter "onEnter",on_leave "onLeave" from geofences where device_id=$1 order by created_at', [req.params.id]); });
  app.post('/v1/devices/:id/geofences', { ...user, schema: { ...idParam, ...body({ name: T(60), lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 }, radiusM: { type: 'integer', minimum: 50, maximum: 20000 }, onEnter: { type: 'boolean' }, onLeave: { type: 'boolean' } }, ['name', 'lat', 'lng', 'radiusM']) } }, async (req) => {
    const d = await owned(req.params.id, req.p.sub); const b = req.body;
    const g = await db.one('insert into geofences(owner_id,device_id,name,lat,lng,radius_m,on_enter,on_leave) values($1,$2,$3,$4,$5,$6,$7,$8) returning id', [req.p.sub, d.id, b.name.trim(), b.lat, b.lng, b.radiusM, b.onEnter ?? true, b.onLeave ?? true]);
    return g;
  });
  app.delete('/v1/geofences/:id', { ...user, schema: idParam }, async (req) => { const r = await db.q('delete from geofences g using devices d where g.id=$1 and g.device_id=d.id and d.owner_id=$2 returning g.id', [req.params.id, req.p.sub]); if (!r.length) throw err(404, 'not_found', 'Not found.'); return { ok: true }; });
  // ---- app usage / screen time (latest snapshot the phone reported)
  app.get('/v1/devices/:id/usage', { ...user, schema: idParam }, async (req) => { const d = await owned(req.params.id, req.p.sub); return (await db.one('select day,items,at from app_usage where device_id=$1', [d.id])) ?? { items: [] }; });

  // ---- the monitored phone itself
  app.get('/v1/device/self', device, async (req) => {
    const d = await db.one(`${DEVICE} where d.id=$1`, [req.p.sub]); const u = await db.one('select u.name,u.email from users u join devices d on d.owner_id=u.id where d.id=$1', [req.p.sub]);
    return { ...d, parentName: u.name, parentEmail: u.email, history: await db.q('select kind,state,requested_at "requestedAt",live_at "liveAt",ended_at "endedAt",ended_by "endedBy" from monitoring_sessions where device_id=$1 order by requested_at desc limit 50', [req.p.sub]) };
  });
  app.put('/v1/device/permissions', { ...device, schema: { body: permItems } }, async (req) => { await hub.savePermissions(req.p.sub, req.body); return { ok: true }; });
  app.post('/v1/device/locations', { ...device, schema: body({ items: { type: 'array', maxItems: 500 } }) }, async (req) => ({ saved: await hub.saveLocations(req.p.sub, req.body.items) }));
  app.post('/v1/device/unlink', device, async (req) => { const d = await db.one('select id,name,owner_id from devices where id=$1', [req.p.sub]); await unlink(d, d.owner_id, 'device'); return { ok: true }; });

  app.get('/v1/ws', { websocket: true, preHandler: async (req) => { req.p = await principal(req); } }, (ws, req) => hub.attach(ws, req.p));

  app.decorate('dailySummary', async () => {
    for (const o of await db.q('select distinct owner_id from devices')) {
      const rows = await db.q("select type,count(*)::int n from activity_logs where owner_id=$1 and at>now()-interval '24 hours' and type in ('camera_started','microphone_started','screen_started','geofence_enter','geofence_leave','low_battery','offline') group by type", [o.owner_id]);
      if (!rows.length) continue;
      const nice = { camera_started: 'camera checks', microphone_started: 'mic checks', screen_started: 'screen checks', geofence_enter: 'arrivals', geofence_leave: 'departures', low_battery: 'low-battery alerts', offline: 'times offline' };
      await hub.notify(o.owner_id, null, 'daily_summary', 'Daily summary', rows.map((r) => `${r.n} ${nice[r.type] || r.type}`).join(', '));
    }
  });
  app.decorate('cleanup', async () => {
    for (const [t, own] of [['location_history', 0], ['battery_history', 0], ['activity_logs', 1], ['notifications', 1], ['media_records', 1]])
      await db.q(own ? `delete from ${t} x using users u where u.id=x.owner_id and x.at<now()-make_interval(days=>u.retention_days)` : `delete from ${t} x using devices d, users u where d.id=x.device_id and u.id=d.owner_id and x.at<now()-make_interval(days=>u.retention_days)`);
    await db.q("delete from monitoring_sessions s using users u where u.id=s.owner_id and s.ended_at<now()-make_interval(days=>u.retention_days)");
    await db.q("delete from refresh_tokens where expires_at<now() or coalesce(revoked_at,rotated_at)<now()-interval '7 days'");
    await db.q("delete from security_events where at<now()-interval '365 days'");
  });
  return app;
}
