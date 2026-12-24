import { turnLogin } from './crypto.js';

const say = (ws, m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
export const PERMS = ['camera', 'microphone', 'location', 'background_location', 'notifications'];
const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

/** Live connections, signaling and device state. Media itself never passes through here. */
export function makeHub({ db, cfg, log }) {
  const users = new Map(); // userId -> Set(ws)
  const devices = new Map(); // deviceId -> ws
  const live = new Map(); // sessionId -> { id, ownerId, deviceId, kind, parent, timer, drop }
  const offTimers = new Map(); // deviceId -> timer
  let closing = false;
  const haversine = (la1, lo1, la2, lo2) => { const R = 6371000, r = Math.PI / 180, a = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(a)); };

  const toUser = (id, m) => { for (const ws of users.get(id) ?? []) say(ws, m); };
  const toDevice = (id, m) => say(devices.get(id), m);
  const ice = (id) => {
    const h = cfg.turnHost; if (!h) return [];
    const at = `${h}:${cfg.turnPort}`, list = [{ urls: [`stun:${at}`] }];
    if (cfg.turnSecret) list.push({ urls: [`turn:${at}?transport=udp`, `turn:${at}?transport=tcp`], ...turnLogin(cfg.turnSecret, id) });
    return list;
  };

  async function activity(ownerId, dev, type, detail = '') {
    const row = await db.one('insert into activity_logs(owner_id,device_id,device_name,type,detail) values($1,$2,$3,$4,$5) returning id,device_id "deviceId",device_name "deviceName",type,detail,at', [ownerId, dev?.id ?? null, dev?.name ?? '', type, detail]);
    toUser(ownerId, { t: 'activity', item: row });
  }
  async function notify(ownerId, dev, type, title, body = '') {
    const row = await db.one('insert into notifications(owner_id,device_id,type,title,body) values($1,$2,$3,$4,$5) returning id,device_id "deviceId",type,title,body,read_at "readAt",at', [ownerId, dev?.id ?? null, type, title, body]);
    toUser(ownerId, { t: 'notification', item: row });
  }
  const changed = (ownerId, deviceId) => toUser(ownerId, { t: 'device.changed', deviceId });
  const devRow = (id) => db.one('select d.id,d.owner_id,d.name,d.low_battery,d.location_on,d.location_interval_s,s.online,s.service,s.battery,s.charging,s.low_alerted,s.location_at from devices d join device_status s on s.device_id=d.id where d.id=$1', [id]);
  const settingsOf = (d) => ({ t: 'settings', name: d.name, locationOn: d.location_on, locationIntervalS: d.location_interval_s });

  // ---- sessions
  const pub = (s) => ({ sessionId: s.id, deviceId: s.deviceId, kind: s.kind, state: s.state });
  async function end(s, by, reason = '', state = 'ended') {
    if (!live.delete(s.id)) return;
    clearTimeout(s.timer); clearTimeout(s.drop); s.state = state;
    const row = await db.one("update monitoring_sessions set state=$2,ended_at=now(),ended_by=$3,reason=$4 where id=$1 and state in ('requested','live') returning live_at,ended_at", [s.id, state, by, reason]);
    const m = { t: 'session.ended', ...pub(s), by, reason };
    toDevice(s.deviceId, m); toUser(s.ownerId, m);
    const d = await devRow(s.deviceId); if (!d) return;
    const label = s.kind === 'camera' ? 'Camera' : s.kind === 'screen' ? 'Screen' : 'Microphone';
    const secs = row?.live_at ? Math.round((row.ended_at - row.live_at) / 1000) : 0;
    if (state === 'failed') { await activity(s.ownerId, d, 'connection_failed', `${label}: ${reason}`); await notify(s.ownerId, d, 'connection_failed', `${label} session could not start`, `${d.name}: ${reason}`); }
    else { await activity(s.ownerId, d, `${s.kind}_ended`, `${secs}s, ended by ${by}`); }
    changed(s.ownerId, s.deviceId);
  }

  async function start(ws, m) {
    const fail = (code, message) => say(ws, { t: 'session.error', deviceId: m.deviceId, code, message });
    if (!isUuid(m.deviceId) || !['camera', 'microphone', 'screen'].includes(m.kind)) return fail('bad_request', 'Unknown request.');
    const d = await devRow(m.deviceId);
    if (!d || d.owner_id !== ws.p.sub) return fail('not_found', 'This device is not linked to your account.');
    const dw = devices.get(d.id); if (!dw) return fail('offline', `${d.name} is offline.`);
    const perms = Object.fromEntries((await db.q('select name,granted and allowed ok from device_permissions where device_id=$1', [d.id])).map((r) => [r.name, r.ok]));
    if (m.kind !== 'screen' && !perms[m.kind]) return fail('not_allowed', `${m.kind === 'camera' ? 'Camera' : 'Microphone'} access is off on ${d.name}. It can be turned on only on that phone.`);
    if (d.service !== 'ready') {
      say(dw, { t: 'monitor.wanted', kind: m.kind });
      return fail('needs_tap', `Android needs one tap on ${d.name} first. A notification was sent to it: open it, then try again.`);
    }
    for (const o of live.values()) if (o.deviceId === d.id) return fail('busy', 'Another session is already running on this device. Stop it first.');
    let id;
    try { id = (await db.one('insert into monitoring_sessions(owner_id,device_id,kind) values($1,$2,$3) returning id', [ws.p.sub, d.id, m.kind])).id; }
    catch (e) { if (e.code === '23505') return fail('busy', 'Another session is already starting.'); throw e; }
    const s = { id, ownerId: ws.p.sub, deviceId: d.id, kind: m.kind, state: 'requested', parent: ws };
    live.set(id, s); s.timer = setTimeout(() => end(s, 'server', 'The phone did not answer.', 'failed').catch(log), cfg.answerMs);
    const facing = ['front', 'back', 'both'].includes(m.facing) ? m.facing : 'back';
    const quality = ['low', 'medium', 'high'].includes(m.quality) ? m.quality : 'medium';
    say(ws, { t: 'session.starting', ...pub(s), iceServers: ice(ws.p.sub) });
    say(dw, { t: 'session.start', ...pub(s), facing, quality, audio: m.kind === 'microphone' || !!perms.microphone, iceServers: ice(d.id) });
  }

  const mine = (ws, id) => { const s = live.get(id); return s && (ws.p.typ === 'device' ? s.deviceId === ws.p.sub : s.ownerId === ws.p.sub) ? s : null; };

  async function onUser(ws, m) {
    switch (m.t) {
      case 'session.start': return start(ws, m);
      case 'session.stop': { const s = mine(ws, m.sessionId); return s && end(s, 'parent'); }
      case 'session.resume': {
        const s = mine(ws, m.sessionId); if (!s) return say(ws, { t: 'session.ended', sessionId: m.sessionId, by: 'server', reason: 'The session is over.' });
        s.parent = ws; clearTimeout(s.drop); return toDevice(s.deviceId, { t: 'session.restart', sessionId: s.id });
      }
      case 'session.control': { const s = mine(ws, m.sessionId); if (!s || !['switch', 'quality', 'restart'].includes(m.action)) return; return toDevice(s.deviceId, { t: 'session.control', sessionId: s.id, action: m.action, value: str(m.value, 20) }); }
      case 'signal': { const s = mine(ws, m.sessionId); return s && toDevice(s.deviceId, { t: 'signal', sessionId: s.id, data: m.data }); }
      case 'location.request': {
        if (!isUuid(m.deviceId)) return; const d = await devRow(m.deviceId);
        if (d?.owner_id === ws.p.sub) toDevice(d.id, { t: 'location.request' }); return;
      }
    }
  }

  async function onDevice(ws, m) {
    const id = ws.p.sub;
    switch (m.t) {
      case 'status': {
        const d = await devRow(id); if (!d) return;
        const level = num(m.battery, 0, 100); const charging = typeof m.charging === 'boolean' ? m.charging : null; const temp = num(m.temp, -40, 120);
        const service = ['off', 'limited', 'ready'].includes(m.service) ? m.service : 'limited';
        const batt = level === null ? null : Math.round(level);
        const low = batt !== null && batt <= d.low_battery && charging === false;
        await db.q(`update device_status set last_seen=now(),last_sync=now(),service=$2,network=$3,battery=coalesce($4,battery),charging=coalesce($5,charging),battery_temp=$6,battery_health=$7,
          battery_at=case when $4::int is null then battery_at else now() end, low_alerted=case when $8 then true when $5 or $4 > $9 then false else low_alerted end where device_id=$1`,
        [id, service, str(m.network, 20) || 'unknown', batt, charging, temp, str(m.health, 20) || null, low, d.low_battery + 3]);
        if (batt !== null && charging !== null && (batt !== d.battery || charging !== d.charging)) {
          await db.q('insert into battery_history(device_id,level,charging,temp) values($1,$2,$3,$4)', [id, batt, charging, temp]);
          if (d.charging !== null && charging !== d.charging) await activity(d.owner_id, d, 'battery', `${charging ? 'Charging started' : 'Charging stopped'} at ${batt}%`);
        }
        if (low && !d.low_alerted) { await activity(d.owner_id, d, 'low_battery', `${batt}%`); await notify(d.owner_id, d, 'low_battery', `Low battery on ${d.name}`, `${batt}% left`); }
        return changed(d.owner_id, id);
      }
      case 'permissions': return savePermissions(id, m.items);
      case 'locations': return saveLocations(id, m.items, ws);
      case 'app_usage': {
        if (!Array.isArray(m.items)) return;
        const items = m.items.slice(0, 200).filter((x) => x && typeof x.package === 'string').map((x) => ({ package: String(x.package).slice(0, 120), label: String(x.label || '').slice(0, 80), seconds: num(x.seconds, 0, 86400) || 0 }));
        await db.q("insert into app_usage(device_id,day,items,at) values($1,current_date,$2::jsonb,now()) on conflict(device_id) do update set day=current_date,items=$2::jsonb,at=now()", [id, JSON.stringify(items)]);
        return;
      }
      case 'session.live': {
        const s = mine(ws, m.sessionId); if (!s || s.state !== 'requested') return;
        s.state = 'live'; clearTimeout(s.timer); await db.q("update monitoring_sessions set state='live',live_at=now() where id=$1", [s.id]);
        toUser(s.ownerId, { t: 'session.live', ...pub(s) });
        const d = await devRow(id);
        await activity(s.ownerId, d, `${s.kind}_started`);
        return changed(s.ownerId, id);
      }
      case 'session.info': { const s = mine(ws, m.sessionId); return s && toUser(s.ownerId, { t: 'session.info', sessionId: s.id, facing: str(m.facing, 10), quality: str(m.quality, 10), message: str(m.message, 200) }); }
      case 'session.stop': { const s = mine(ws, m.sessionId); return s && end(s, m.failed ? 'server' : 'device', str(m.reason, 200), m.failed && s.state === 'requested' ? 'failed' : 'ended'); }
      case 'signal': { const s = mine(ws, m.sessionId); return s && say(s.parent, { t: 'signal', sessionId: s.id, data: m.data }); }
    }
  }

  async function savePermissions(id, items) {
    const d = await devRow(id); if (!d || !items || typeof items !== 'object') return;
    const diff = [];
    for (const p of PERMS) {
      const v = items[p]; if (!v || typeof v.granted !== 'boolean' || typeof v.allowed !== 'boolean') continue;
      const old = await db.one('select granted,allowed from device_permissions where device_id=$1 and name=$2', [id, p]);
      if (old?.granted === v.granted && old?.allowed === v.allowed) continue;
      await db.q('insert into device_permissions(device_id,name,granted,allowed) values($1,$2,$3,$4) on conflict(device_id,name) do update set granted=$3,allowed=$4,updated_at=now()', [id, p, v.granted, v.allowed]);
      if (old && (old.granted && old.allowed) !== (v.granted && v.allowed)) diff.push(`${p.replace('_', ' ')} ${v.granted && v.allowed ? 'on' : 'off'}`);
    }
    if (diff.length) {
      await activity(d.owner_id, d, 'permissions_changed', diff.join(', '));
      if (diff.some((x) => x.startsWith('location '))) await notify(d.owner_id, d, 'location_sharing', `Location sharing changed on ${d.name}`, diff.join(', '));
    }
    for (const s of [...live.values()]) if (s.deviceId === id && items[s.kind] && !(items[s.kind].granted && items[s.kind].allowed)) await end(s, 'device', 'Access was turned off on the phone.');
    changed(d.owner_id, id);
  }

  async function saveLocations(id, items, ws) {
    const d = await devRow(id); if (!d || !Array.isArray(items)) return 0;
    const p = await db.one("select granted and allowed ok from device_permissions where device_id=$1 and name='location'", [id]);
    if (!d.location_on || !p?.ok) return 0;
    let last = null, n = 0; const now = Date.now();
    for (const i of items.slice(0, 500)) {
      const lat = num(i?.lat, -90, 90), lng = num(i?.lng, -180, 180), at = num(i?.at, now - 40 * 864e5, now + 5 * 60e3); if (lat === null || lng === null || at === null) continue;
      const acc = num(i.acc, 0, 1e6);
      n += (await db.q('insert into location_history(device_id,lat,lng,accuracy,at) values($1,$2,$3,$4,to_timestamp($5/1000.0)) on conflict do nothing returning id', [id, lat, lng, acc, at])).length;
      if (!last || at > last.at) last = { lat, lng, acc, at };
    }
    if (last) {
      await db.q('update device_status set lat=$2,lng=$3,accuracy=$4,location_at=to_timestamp($5/1000.0),last_seen=now(),last_sync=now() where device_id=$1 and (location_at is null or location_at < to_timestamp($5/1000.0))', [id, last.lat, last.lng, last.acc, last.at]);
      if (!d.location_at || last.at - d.location_at.getTime() > 30 * 60e3) await activity(d.owner_id, d, 'location', `${last.lat.toFixed(5)}, ${last.lng.toFixed(5)}`);
      const fences = await db.q('select g.id,g.name,g.lat,g.lng,g.radius_m,g.on_enter,g.on_leave,gs.inside from geofences g left join geofence_state gs on gs.fence_id=g.id where g.device_id=$1', [id]);
      for (const f of fences) {
        const inside = haversine(last.lat, last.lng, f.lat, f.lng) <= f.radius_m;
        if (f.inside === inside) continue;
        await db.q('insert into geofence_state(fence_id,device_id,inside) values($1,$2,$3) on conflict(fence_id) do update set inside=$3,updated_at=now()', [f.id, id, inside]);
        if (f.inside === null) continue;
        if (inside && f.on_enter) { await activity(d.owner_id, d, 'geofence_enter', f.name); await notify(d.owner_id, d, 'geofence_enter', `${d.name} reached ${f.name}`); }
        if (!inside && f.on_leave) { await activity(d.owner_id, d, 'geofence_leave', f.name); await notify(d.owner_id, d, 'geofence_leave', `${d.name} left ${f.name}`); }
      }
      changed(d.owner_id, id);
    }
    if (ws) say(ws, { t: 'locations.saved', upTo: items.reduce((a, i) => Math.max(a, Number(i?.at) || 0), 0) });
    return n;
  }

  // ---- connections
  async function deviceOn(ws) {
    const id = ws.p.sub; const old = devices.get(id); devices.set(id, ws); if (old && old !== ws) old.close(4000, 'replaced');
    clearTimeout(offTimers.get(id)); offTimers.delete(id);
    const d = await devRow(id); if (!d) return ws.close(4401, 'unlinked');
    await db.q('update device_status set online=true,last_seen=now() where device_id=$1', [id]);
    say(ws, settingsOf(d));
    for (const s of live.values()) if (s.deviceId === id) { clearTimeout(s.drop); say(ws, { t: 'session.restart', sessionId: s.id }); }
    if (!d.online) { await activity(d.owner_id, d, 'online'); }
    changed(d.owner_id, id);
  }
  function deviceOff(ws) {
    const id = ws.p.sub; if (closing || devices.get(id) !== ws) return; devices.delete(id);
    for (const s of live.values()) if (s.deviceId === id) armDrop(s, 'The phone lost its connection.');
    offTimers.set(id, setTimeout(async () => {
      offTimers.delete(id); const d = await devRow(id); if (!d || devices.has(id)) return;
      await db.q("update device_status set online=false,service='off' where device_id=$1", [id]);
      await activity(d.owner_id, d, 'offline'); changed(d.owner_id, id);
    }, cfg.offlineGraceMs));
  }
  const armDrop = (s, why) => { clearTimeout(s.drop); s.drop = setTimeout(() => end(s, 'server', why).catch(log), cfg.dropMs); };

  function attach(ws, p) {
    ws.p = p; ws.alive = true; let chain = Promise.resolve(); let budget = 200;
    const refill = setInterval(() => { budget = 200; }, 10_000);
    ws.on('pong', () => { ws.alive = true; if (p.typ === 'device') db.q('update device_status set last_seen=now() where device_id=$1', [p.sub]).catch(log); });
    ws.on('message', (raw) => {
      if (--budget < 0) return ws.close(4429, 'too many messages');
      let m; try { m = JSON.parse(raw); } catch { return; } if (!m || typeof m !== 'object') return;
      // One at a time and in order, so ICE candidates never overtake the offer.
      chain = chain.then(() => (p.typ === 'device' ? onDevice(ws, m) : onUser(ws, m))).catch(log);
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearInterval(refill);
      if (p.typ === 'device') return deviceOff(ws);
      const set = users.get(p.sub); set?.delete(ws); if (!set?.size) users.delete(p.sub);
      for (const s of live.values()) if (s.parent === ws) armDrop(s, 'The parent phone lost its connection.');
    });
    if (p.typ === 'device') chain = chain.then(() => deviceOn(ws)).catch(log);
    else { if (!users.has(p.sub)) users.set(p.sub, new Set()); users.get(p.sub).add(ws); }
    say(ws, { t: 'hello' });
  }
  const pinger = setInterval(() => { for (const ws of [...devices.values(), ...[...users.values()].flatMap((x) => [...x])]) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, cfg.pingMs);

  return {
    attach, activity, notify, changed, savePermissions, saveLocations, toUser, ice,
    pushSettings: async (id) => { const d = await devRow(id); if (d) toDevice(id, settingsOf(d)); },
    /** Closes every connection that belongs to a login that was revoked. */
    kick: (family) => { for (const ws of [...devices.values(), ...[...users.values()].flatMap((x) => [...x])]) if (ws.p.sid === family) ws.close(4401, 'signed out'); },
    dropDevice: async (id) => { for (const s of [...live.values()]) if (s.deviceId === id) await end(s, 'server', 'The device was unlinked.'); toDevice(id, { t: 'unlinked' }); const ws = devices.get(id); devices.delete(id); ws?.close(4401, 'unlinked'); clearTimeout(offTimers.get(id)); offTimers.delete(id); },
    boot: async () => {
      await db.q("update monitoring_sessions set state='ended',ended_at=now(),ended_by='server',reason='The server restarted.' where state in ('requested','live')");
      await db.q("update device_status set online=false,service='off' where online");
    },
    close: () => { closing = true; clearInterval(pinger); for (const t of offTimers.values()) clearTimeout(t); for (const s of live.values()) { clearTimeout(s.timer); clearTimeout(s.drop); } for (const ws of [...devices.values(), ...[...users.values()].flatMap((x) => [...x])]) ws.terminate(); },
  };
}
