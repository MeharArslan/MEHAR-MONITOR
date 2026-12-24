import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { makeDb, migrate } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { createHmac } from 'node:crypto';

const cfg = { jwt: 'x'.repeat(40), turnHost: 'turn.test', turnPort: 3479, turnSecret: 'secret', registration: 'open', offlineGraceMs: 150, answerMs: 600, dropMs: 500, pingMs: 5000, authPerMinute: 1000 };
const base = process.env.TEST_DATABASE_URL; let db, app, port;
before(async () => { db = makeDb(base); await db.q('drop schema public cascade'); await db.q('create schema public'); await migrate(db); await migrate(db); app = await buildApp({ db, cfg: { ...cfg, adminEmail: 'mehararslan094@gmail.com', firebaseProjectId: 'test' }, verifyFirebase: async (t) => { const o = JSON.parse(t); return { uid: o.uid, email: (o.email || '').toLowerCase(), name: o.name || '', emailVerified: true }; } }); await app.listen({ port: 0, host: '127.0.0.1' }); port = app.server.address().port; });
after(async () => { await app.close(); await db.close(); });

const http = async (method, path, tok, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(tok && { authorization: `Bearer ${tok}` }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) }); return { s: r.status, b: await r.json() }; };
const socket = async (tok) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/ws`, { headers: { authorization: `Bearer ${tok}` } }); const got = []; const wait = [];
  ws.on('message', (d) => { const m = JSON.parse(d); got.push(m); for (const w of [...wait]) w(); });
  await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  ws.tell = (m) => ws.send(JSON.stringify(m)); ws.got = got;
  ws.next = (t, f = () => true) => new Promise((ok, no) => { const look = () => { const i = got.findIndex((m) => m.t === t && f(m)); if (i < 0) return; const [m] = got.splice(i, 1); wait.splice(wait.indexOf(look), 1); clearTimeout(to); ok(m); }; const to = setTimeout(() => no(new Error(`no ${t}; got ${JSON.stringify(got)}`)), 3000); wait.push(look); look(); });
  return ws;
};
let n = 0; const parent = async () => (await http('POST', '/v1/auth/register', null, { name: 'Parent', email: `p${++n}@test.com`, password: 'password1' })).b;
let dn = 0; const pair = async (p, name = 'Phone') => { const em = `dev${++dn}@test.com`; await http('POST', '/v1/devices', p.access, { name, email: em, password: 'devpass12' }); const login = (await http('POST', '/v1/auth/device-login', null, { email: em, password: 'devpass12', model: 'Pixel', android: '15', installId: 'i1' })).b; return { ...login, email: em }; };
const all = (v) => Object.fromEntries(['camera', 'microphone', 'location'].map((k) => [k, { granted: v, allowed: v }]));
const ready = async (d, perms = all(true)) => { const w = await socket(d.access); await w.next('settings'); w.tell({ t: 'permissions', items: perms }); w.tell({ t: 'status', battery: 80, charging: false, service: 'ready', network: 'wifi' }); return w; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('account: register, login, wrong password, duplicate email', async () => {
  const p = await parent(); assert.match(p.recoveryCode, /^(\w{4}-){3}\w{4}$/);
  assert.equal((await http('POST', '/v1/auth/register', null, { name: 'a', email: 'P1@test.com', password: 'password1' })).s, 409);
  assert.equal((await http('POST', '/v1/auth/login', null, { email: 'p1@test.com', password: 'nope' })).s, 401);
  assert.equal((await http('POST', '/v1/auth/login', null, { email: 'nobody@test.com', password: 'nope' })).b.code, 'wrong_login');
  assert.equal((await http('POST', '/v1/auth/login', null, { email: 'P1@test.com', password: 'password1' })).s, 200);
  const row = await db.one("select password_hash from users where email='p1@test.com'"); assert.ok(!row.password_hash.includes('password1'));
  assert.equal((await http('GET', '/v1/me')).s, 401);
});
test('refresh rotates; an old token used late closes the whole login', async () => {
  const p = await parent(); const a = (await http('POST', '/v1/auth/refresh', null, { refresh: p.refresh })).b; assert.ok(a.access);
  assert.equal((await http('POST', '/v1/auth/refresh', null, { refresh: p.refresh })).s, 200); // answer got lost: still fine
  await db.q("update refresh_tokens set rotated_at=now()-interval '5 minutes' where user_id=$1 and rotated_at is not null", [p.user.id]);
  assert.equal((await http('POST', '/v1/auth/refresh', null, { refresh: p.refresh })).s, 401);
  assert.equal((await http('GET', '/v1/me', a.access)).s, 401);
});
test('recovery code resets the password once and signs everyone out', async () => {
  const p = await parent(); const email = p.user.email;
  const r = await http('POST', '/v1/auth/recover', null, { email, recoveryCode: p.recoveryCode.toLowerCase(), password: 'newpassword' }); assert.equal(r.s, 200);
  assert.equal((await http('GET', '/v1/me', p.access)).s, 401);
  assert.equal((await http('POST', '/v1/auth/recover', null, { email, recoveryCode: p.recoveryCode, password: 'x'.repeat(9) })).s, 401);
  assert.equal((await http('POST', '/v1/auth/login', null, { email, password: 'newpassword' })).s, 200);
});
test('parent creates a monitored account; the phone logs in with it; email unique', async () => {
  const p = await parent();
  const mk = await http('POST', '/v1/devices', p.access, { name: 'Kid', email: 'kid1@test.com', password: 'kidpass12' });
  assert.equal(mk.s, 200); assert.equal(mk.b.email, 'kid1@test.com'); assert.equal(mk.b.online, false);
  assert.equal((await http('POST', '/v1/devices', p.access, { name: 'Kid2', email: 'KID1@test.com', password: 'x2345678' })).s, 409);
  assert.equal((await http('POST', '/v1/auth/device-login', null, { email: 'kid1@test.com', password: 'wrong' })).s, 401);
  const login = await http('POST', '/v1/auth/device-login', null, { email: 'KID1@test.com', password: 'kidpass12', model: 'Pixel 9', android: '15' });
  assert.equal(login.s, 200); assert.ok(login.b.deviceId && login.b.parentName === 'Parent');
  assert.equal((await http('GET', `/v1/devices/${login.b.deviceId}`, p.access)).b.model, 'Pixel 9');
  assert.equal((await http('POST', '/v1/devices/' + login.b.deviceId + '/password', p.access, { password: 'newpass12' })).s, 200);
  assert.equal((await http('POST', '/v1/auth/device-login', null, { email: 'kid1@test.com', password: 'kidpass12' })).s, 401);
  assert.equal((await http('POST', '/v1/auth/device-login', null, { email: 'kid1@test.com', password: 'newpass12' })).s, 200);
});
test('another account sees and controls nothing', async () => {
  const p = await parent(), x = await parent(); const d = await pair(p); const dw = await ready(d); const id = d.deviceId;
  for (const [m, u, b] of [['GET', ''], ['PATCH', '', { name: 'h' }], ['DELETE', ''], ['GET', '/locations'], ['GET', '/battery'], ['DELETE', '/history']]) assert.equal((await http(m, `/v1/devices/${id}${u}`, x.access, b)).s, 404, m + u);
  const w = await socket(x.access); w.tell({ t: 'session.start', deviceId: id, kind: 'camera' }); assert.equal((await w.next('session.error')).code, 'not_found');
  const pw = await socket(p.access); await pause(100); pw.tell({ t: 'session.start', deviceId: id, kind: 'camera' }); const s = await pw.next('session.starting');
  w.tell({ t: 'signal', sessionId: s.sessionId, data: { evil: 1 } }); w.tell({ t: 'session.stop', sessionId: s.sessionId }); await pause(100);
  assert.ok(!dw.got.some((m) => m.t === 'signal' || m.t === 'session.ended'));
  assert.equal((await http('GET', '/v1/devices', d.access)).s, 403); assert.equal((await http('GET', '/v1/device/self', p.access)).s, 403);
  [w, pw, dw].forEach((k) => k.close());
});
test('camera session: signaling both ways, controls, stop from the phone, history', async () => {
  const p = await parent(), d = await pair(p), dw = await ready(d), pw = await socket(p.access); await pause(100);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'camera', facing: 'front', quality: 'high' });
  const s = await pw.next('session.starting'), st = await dw.next('session.start'); assert.equal(st.facing, 'front'); assert.equal(st.audio, true);
  const turn = st.iceServers[1]; assert.equal(turn.credential, createHmac('sha1', 'secret').update(turn.username).digest('base64'));
  dw.tell({ t: 'signal', sessionId: s.sessionId, data: { type: 'offer', sdp: 'o' } }); assert.equal((await pw.next('signal')).data.sdp, 'o');
  pw.tell({ t: 'signal', sessionId: s.sessionId, data: { type: 'answer', sdp: 'a' } }); assert.equal((await dw.next('signal')).data.sdp, 'a');
  dw.tell({ t: 'session.live', sessionId: s.sessionId }); await pw.next('session.live');
  assert.equal((await http('GET', `/v1/devices/${d.deviceId}`, p.access)).b.session.state, 'live');
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'microphone' }); assert.equal((await pw.next('session.error')).code, 'busy');
  pw.tell({ t: 'session.control', sessionId: s.sessionId, action: 'switch', value: 'back' }); assert.equal((await dw.next('session.control')).value, 'back');
  assert.equal((await http('POST', '/v1/media', p.access, { deviceId: d.deviceId, sessionId: s.sessionId, kind: 'image', fileName: 'a.jpg', bytes: 5, durationMs: 0 })).s, 200);
  dw.tell({ t: 'session.stop', sessionId: s.sessionId }); assert.equal((await pw.next('session.ended')).by, 'device'); await pause(100);
  const act = (await http('GET', `/v1/activity?deviceId=${d.deviceId}`, p.access)).b.map((a) => a.type); for (const t of ['created', 'online', 'camera_started', 'camera_ended', 'image_captured']) assert.ok(act.includes(t), t);
  assert.equal((await http('GET', '/v1/activity?type=created,online', p.access)).b.length, 2);
  const h = (await http('GET', '/v1/sessions?kind=camera', p.access)).b; assert.equal(h[0].endedBy, 'device'); [pw, dw].forEach((k) => k.close());
});
test('microphone works with the camera switched off; camera is refused', async () => {
  const p = await parent(), d = await pair(p), dw = await ready(d, { camera: { granted: true, allowed: false }, microphone: { granted: true, allowed: true } }), pw = await socket(p.access); await pause(100);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'camera' }); assert.equal((await pw.next('session.error')).code, 'not_allowed');
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'microphone' }); const s = await dw.next('session.start'); assert.equal(s.kind, 'microphone'); dw.tell({ t: 'session.live', sessionId: s.sessionId }); await pw.next('session.live');
  dw.tell({ t: 'permissions', items: { microphone: { granted: true, allowed: false } } }); assert.equal((await pw.next('session.ended')).by, 'device'); [pw, dw].forEach((k) => k.close());
});
test('phone not ready asks for a tap; no answer fails; offline is reported', async () => {
  const p = await parent(), d = await pair(p), pw = await socket(p.access);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'camera' }); assert.equal((await pw.next('session.error')).code, 'offline');
  const dw = await ready(d); dw.tell({ t: 'status', battery: 50, charging: true, service: 'limited' }); await pause(100);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'camera' }); assert.equal((await pw.next('session.error')).code, 'needs_tap'); await dw.next('monitor.wanted');
  dw.tell({ t: 'status', battery: 50, charging: true, service: 'ready' }); await pause(100);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'camera' }); await dw.next('session.start'); assert.equal((await pw.next('session.ended')).state, 'failed');
  dw.close(); await pw.next('activity', (m) => m.item.type === 'offline'); assert.equal((await http('GET', `/v1/devices/${d.deviceId}`, p.access)).b.online, false); pw.close();
});
test('a short network drop on either side keeps the session; a long one ends it', async () => {
  const p = await parent(), d = await pair(p); let dw = await ready(d), pw = await socket(p.access); await pause(100);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'camera' }); const { sessionId } = await dw.next('session.start'); dw.tell({ t: 'session.live', sessionId }); await pw.next('session.live');
  dw.terminate(); await pause(50); dw = await socket(d.access); assert.equal((await dw.next('session.restart')).sessionId, sessionId);
  pw.terminate(); await pause(50); pw = await socket(p.access); pw.tell({ t: 'session.resume', sessionId }); await dw.next('session.restart');
  dw.tell({ t: 'signal', sessionId, data: 1 }); await pw.next('signal'); dw.terminate(); assert.equal((await pw.next('session.ended')).by, 'server'); pw.close();
});
test('battery: history on change, one low alert, reset after charging', async () => {
  const p = await parent(), d = await pair(p), dw = await ready(d);
  for (const [b, c] of [[19, false], [18, false], [18, false], [40, true], [15, false]]) dw.tell({ t: 'status', battery: b, charging: c, temp: 30.5, health: 'good', service: 'ready' });
  await pause(200); const low = (await http('GET', '/v1/notifications', p.access)).b.items.filter((x) => x.type === 'low_battery'); assert.equal(low.length, 2);
  assert.equal((await http('GET', `/v1/devices/${d.deviceId}/battery`, p.access)).b.length, 5); dw.close();
});
test('location: stored when allowed, repeats ignored, refused when off, bad values dropped, delete', async () => {
  const p = await parent(), d = await pair(p), dw = await ready(d); const at = Date.now() - 1000, u = `/v1/devices/${d.deviceId}`;
  dw.tell({ t: 'locations', items: [{ lat: 31.5, lng: 74.3, acc: 10, at }, { lat: 999, lng: 1, at }, { lat: 31.6, lng: 74.4, acc: 9, at: at - 60000 }] }); await dw.next('locations.saved');
  assert.equal((await http('POST', '/v1/device/locations', d.access, { items: [{ lat: 31.5, lng: 74.3, acc: 10, at }] })).b.saved, 0);
  assert.equal((await http('GET', u + '/locations', p.access)).b.length, 2); assert.equal((await http('GET', u, p.access)).b.lat, 31.5);
  await http('PATCH', u, p.access, { locationOn: false, locationIntervalS: 60 }); const set = await dw.next('settings', (m) => !m.locationOn); assert.equal(set.locationIntervalS, 60);
  assert.equal((await http('POST', '/v1/device/locations', d.access, { items: [{ lat: 1, lng: 1, acc: 1, at: at + 10 }] })).b.saved, 0);
  await http('DELETE', u + '/history', p.access); assert.equal((await http('GET', u, p.access)).b.lat, null); dw.close();
});
test('unlink from both sides ends access at once', async () => {
  const p = await parent(), a = await pair(p, 'A'), b = await pair(p, 'B'); const aw = await ready(a); assert.equal((await http('GET', '/v1/devices', p.access)).b.length, 2);
  await http('DELETE', `/v1/devices/${a.deviceId}`, p.access); await aw.next('unlinked'); assert.equal((await http('GET', '/v1/device/self', a.access)).s, 401); assert.equal((await http('POST', '/v1/auth/refresh', null, { refresh: a.refresh })).s, 401);
  assert.equal((await http('POST', '/v1/device/unlink', b.access)).s, 200); assert.equal((await http('GET', '/v1/devices', p.access)).b.length, 0);
  assert.ok((await http('GET', '/v1/notifications', p.access)).b.items.some((x) => x.type === 'unlinked'));
});
test('retention removes old rows; account deletion removes everything', async () => {
  const p = await parent(), d = await pair(p); await http('PATCH', '/v1/me', p.access, { retentionDays: 7 });
  await db.q("insert into location_history(device_id,lat,lng,at) values($1,1,1,now()-interval '8 days'),($1,1,1,now()-interval '1 day')", [d.deviceId]); await app.cleanup();
  assert.equal((await db.q('select 1 from location_history where device_id=$1', [d.deviceId])).length, 1);
  assert.equal((await http('POST', '/v1/me/delete', p.access, { password: 'wrong' })).s, 403); assert.equal((await http('POST', '/v1/me/delete', p.access, { password: 'password1' })).s, 200);
  assert.equal((await db.one('select (select count(*) from devices where owner_id=$1)+(select count(*) from activity_logs where owner_id=$1) n', [p.user.id])).n, 0);
});
test('server restart: open sessions are closed and devices marked offline', async () => {
  const p = await parent(), d = await pair(p); await db.q('update device_status set online=true where device_id=$1', [d.deviceId]); await db.q("insert into monitoring_sessions(owner_id,device_id,kind,state) values($1,$2,'camera','live')", [p.user.id, d.deviceId]);
  await app.hub.boot(); const r = (await http('GET', `/v1/devices/${d.deviceId}`, p.access)).b; assert.equal(r.online, false); assert.equal(r.session, null);
});
test('login attempts are limited', async () => {
  const lim = await buildApp({ db, cfg: { ...cfg, authPerMinute: 3 } }); const codes = []; for (let i = 0; i < 5; i++) codes.push((await lim.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'a@b.co', password: 'x' } })).statusCode); assert.deepEqual(codes, [401, 401, 401, 429, 429]); await lim.close();
});

test('new features: screen session, geofence alerts, app usage, clear activity', async () => {
  const p = await parent(); const d = await pair(p); const dw = await ready(d); const pw = await socket(p.access); await pause(100);
  pw.tell({ t: 'session.start', deviceId: d.deviceId, kind: 'screen' }); const ss = await dw.next('session.start'); assert.equal(ss.kind, 'screen');
  dw.tell({ t: 'session.live', sessionId: ss.sessionId }); await pw.next('session.live'); dw.tell({ t: 'session.stop', sessionId: ss.sessionId }); await pw.next('session.ended');
  const g = await http('POST', `/v1/devices/${d.deviceId}/geofences`, p.access, { name: 'Home', lat: 31.5, lng: 74.3, radiusM: 200 }); assert.equal(g.s, 200);
  const t0 = Date.now();
  dw.tell({ t: 'locations', items: [{ lat: 31.5001, lng: 74.3001, acc: 5, at: t0 }] }); await dw.next('locations.saved');
  dw.tell({ t: 'locations', items: [{ lat: 31.6, lng: 74.4, acc: 5, at: t0 + 1000 }] }); await dw.next('locations.saved'); await pause(150);
  assert.ok((await http('GET', `/v1/activity?deviceId=${d.deviceId}`, p.access)).b.map((a) => a.type).includes('geofence_leave'), 'geofence leave fired');
  assert.equal((await http('GET', `/v1/devices/${d.deviceId}/geofences`, p.access)).b.length, 1);
  dw.tell({ t: 'app_usage', items: [{ package: 'com.whatsapp', label: 'WhatsApp', seconds: 3600 }, { package: 'com.instagram', label: 'Instagram', seconds: 1800 }] }); await pause(150);
  const u = (await http('GET', `/v1/devices/${d.deviceId}/usage`, p.access)).b; assert.equal(u.items.length, 2); assert.equal(u.items[0].label, 'WhatsApp');
  await http('DELETE', '/v1/activity', p.access); assert.equal((await http('GET', '/v1/activity?', p.access)).b.length, 0);
  await app.dailySummary(); // runs without error even right after a clear
  [pw, dw].forEach((k) => k.close());
});

test('firebase: admin signs in as parent; everyone else auto-becomes a device under the admin', async () => {
  const fb = (o, extra = {}) => http('POST', '/v1/auth/firebase', null, { idToken: JSON.stringify(o), ...extra });
  const adm = await fb({ uid: 'adm1', email: 'mehararslan094@gmail.com', name: 'Arslan' });
  assert.equal(adm.s, 200); assert.equal(adm.b.role, 'parent'); assert.ok(adm.b.access && adm.b.user.id);
  const dev = await fb({ uid: 'kid1', email: 'kid@gmail.com', name: 'Kid Phone' }, { model: 'Realme', android: '14' });
  assert.equal(dev.s, 200); assert.equal(dev.b.role, 'device'); assert.ok(dev.b.deviceId); assert.equal(dev.b.parentName, 'Arslan');
  const dev2 = await fb({ uid: 'kid1', email: 'kid@gmail.com', name: 'Kid Phone' });
  assert.equal(dev2.b.deviceId, dev.b.deviceId, 'same uid -> same device, no duplicate');
  const list = await http('GET', '/v1/devices', adm.b.access); assert.ok(list.b.find((x) => x.id === dev.b.deviceId), 'admin sees the auto-provisioned device');
  assert.equal((await http('GET', '/v1/device/self', dev.b.access)).s, 200, 'device token works');
  assert.equal((await fb({ uid: 'x', email: '' })).s, 401, 'no email rejected');
});
