'use strict';
/*
 * Langwies Reservierungen – Server
 * Team-App (Tischplan, Gästeliste, Feedback, Einstellungen), Online-Buchung für Gäste,
 * Bestätigungs-/Erinnerungs-/Feedback-Mails. Daten in Postgres (DATABASE_URL) oder lokal in data.json.
 *
 * Umgebungsvariablen:
 *   DATABASE_URL     Postgres-Verbindung (auf Render automatisch aus der Datenbank)
 *   STAFF_PASSWORD   Passwort für das Team (Login der Team-App); "aus" = ohne Passwort, offen für alle
 *   ONLINE           "an" = Online-Reservierung für Gäste einschalten (vorerst aus)
 *   MAIL             "an" = E-Mails an Gäste einschalten (vorerst aus)
 *   FEEDBACK         "an" = Feedback-Funktion einschalten (vorerst aus)
 *   SESSION_SECRET   zufälliger langer Text zum Signieren der Anmeldung
 *   PUBLIC_URL       z. B. https://langwies-reservierungen.onrender.com (für Links in Mails)
 *   RESEND_API_KEY   optional: API-Schlüssel von resend.com für E-Mails
 *   MAIL_FROM        optional: Absender, z. B. "Langwies <reservierung@deine-domain.at>"
 *   DB_SCHEMA        optional: eigener Bereich in einer geteilten Datenbank, z. B. reservierungen
 *   TZ               Europe/Vienna
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const WEB = path.join(__dirname, 'web');
const PASSWORD = process.env.STAFF_PASSWORD || 'langwies';
const ONLINE = (process.env.ONLINE || '').trim().toLowerCase() === 'an';
const MAIL_ON = (process.env.MAIL || '').trim().toLowerCase() === 'an';
const FEEDBACK = (process.env.FEEDBACK || '').trim().toLowerCase() === 'an';
const NO_LOGIN = ['aus', 'off', 'none', 'keins'].includes(PASSWORD.trim().toLowerCase());
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const RESEND_KEY = process.env.RESEND_API_KEY || '';
const MAIL_FROM = process.env.MAIL_FROM || '';
const BOOT = crypto.randomBytes(6).toString('hex');
if (!process.env.TZ) process.env.TZ = 'Europe/Vienna';

/* ---------- Hilfen ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => ymd(new Date());
/* Österreichische gesetzliche Feiertage + Muttertag: gleiche Zeiten wie Samstag, auch wenn sie auf einen Sonntag fallen */
function easterSunday(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1; return new Date(y, mo - 1, da, 12); }
const holidayCache = new Map();
function holidaysOf(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const e = easterSunday(y), off = n => ymd(new Date(e.getFullYear(), e.getMonth(), e.getDate() + n, 12));
  const may1 = new Date(y, 4, 1, 12), muttertag = ymd(new Date(y, 4, 1 + ((7 - may1.getDay()) % 7) + 7, 12));
  const set = new Set([`${y}-01-01`, `${y}-01-06`, off(1), `${y}-05-01`, off(39), off(50), off(60), `${y}-08-15`, `${y}-10-26`, `${y}-11-01`, `${y}-12-08`, `${y}-12-25`, `${y}-12-26`, muttertag]);
  holidayCache.set(y, set); return set;
}
const isHoliday = date => holidaysOf(+String(date).slice(0, 4)).has(date);
function hoursOn(date, s = DB.settings) { const sp = s.specialHours && s.specialHours[date]; if (Array.isArray(sp)) return sp; return (isHoliday(date) ? s.hours[6] : s.hours[new Date(date + 'T12:00').getDay()]) || []; }
function holidayList() { const y = new Date().getFullYear(); return [y - 1, y, y + 1, y + 2].flatMap(v => [...holidaysOf(v)]).sort(); }
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const toMin = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const toT = m => pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60);
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const uid = p => p + crypto.randomBytes(5).toString('hex');
const token = () => crypto.randomBytes(18).toString('base64url');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const isTime = s => /^\d{2}:\d{2}$/.test(s || '');
const isEmail = s => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(s || '');
const fmtDate = d => new Date(d + 'T12:00').toLocaleDateString('de-AT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const active = r => r.status === 'ok' || r.status === 'da'; // Storno, No-Show und Warteliste belegen keinen Tisch
const STATUSES = ['ok', 'da', 'storno', 'noshow', 'wait'];
const GUEST_TAGS = ['Allergie', 'Kinderstuhl', 'Geburtstag', 'Rollstuhl', 'Hund'];
const cleanTags = (a, allow) => [...new Set((Array.isArray(a) ? a : []).map(t => str(t, 20)).filter(t => t && (!allow || allow.includes(t))))].slice(0, 8);
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- Standardwerte ---------- */
function defaultSettings() {
  const h = [['11:00', '22:00']];
  return {
    name: 'Langwies', phone: '', email: '', address: '', notifyEmail: '',
    online: true, hours: { 0: h, 1: h, 2: h, 3: h, 4: h, 5: h, 6: h }, closedDays: [],
    slot: 15, dur: 120, maxPers: 8, leadMin: 60, daysAhead: 60, lastSeating: 60,
    onlineRooms: [], guestNote: '', privacyUrl: '', imprintUrl: '',
    mailConfirm: true, mailReminder: true, reminderHours: 24, mailFeedback: true, feedbackDelayMin: 60
  };
}
function defaultRooms() {
  const T = (name, kind, x, y, w, h, seats) => ({ id: uid('t'), kind, name, x, y, w, h, seats });
  return [
    { id: uid('r'), name: 'Gaststube', w: 1000, h: 640, items: [T('Bar', 'fix', 40, 40, 360, 70, 0), T('1', 'rect', 80, 220, 120, 80, 4), T('2', 'rect', 80, 420, 120, 80, 4), T('3', 'round', 320, 230, 90, 90, 4), T('4', 'round', 320, 420, 90, 90, 4), T('5', 'rect', 540, 200, 160, 90, 6), T('6', 'rect', 540, 410, 160, 90, 6), T('7', 'rect', 800, 150, 90, 180, 6), T('8', 'round', 790, 420, 110, 110, 8), T('Eingang', 'fix', 820, 590, 140, 30, 0)] },
    { id: uid('r'), name: 'Stüberl', w: 720, h: 460, items: [T('Kachelofen', 'fix', 40, 40, 120, 120, 0), T('11', 'round', 260, 80, 90, 90, 4), T('12', 'round', 460, 80, 90, 90, 4), T('13', 'rect', 240, 300, 240, 90, 8), T('14', 'rect', 560, 300, 100, 80, 2)] }
  ];
}

/* ---------- Speicher: alles im Speicher, Änderungen werden in Postgres bzw. Datei geschrieben ---------- */
const DB = { ver: 1, rooms: [], settings: defaultSettings(), res: new Map(), fb: new Map(), tomb: [], roomsV: 1, settingsV: 1 };
let store;

function fileStore() {
  const file = path.join(__dirname, 'data.json');
  let timer = null;
  const flush = () => { const data = { rooms: DB.rooms, settings: DB.settings, res: [...DB.res.values()], fb: [...DB.fb.values()] }; fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); };
  const later = () => { clearTimeout(timer); timer = setTimeout(flush, 200); };
  return {
    kind: 'Datei',
    async load() { if (!fs.existsSync(file)) return null; return JSON.parse(fs.readFileSync(file, 'utf8')); },
    async putDoc() { later(); }, async putRes() { later(); }, async delRes() { later(); }, async putFb() { later(); }
  };
}
function pgStore(url) {
  const { Pool } = require('pg');
  const schema = /^[a-z_][a-z0-9_]{0,40}$/.test(process.env.DB_SCHEMA || '') ? process.env.DB_SCHEMA : '';
  const pool = new Pool({ connectionString: url, ssl: /sslmode=require|\.render\.com/.test(url) ? { rejectUnauthorized: false } : false, max: 4, ...(schema ? { options: `-c search_path=${schema}` } : {}) });
  let chain = Promise.resolve();
  const q = (sql, args) => { chain = chain.then(() => pool.query(sql, args)).catch(e => log('DB-Fehler', e.message)); return chain; };
  return {
    kind: schema ? 'Postgres (' + schema + ')' : 'Postgres',
    async load() {
      if (schema) await pool.query(`create schema if not exists ${schema}`);
      await pool.query(`create table if not exists docs(key text primary key, value jsonb not null);
        create table if not exists reservations(id text primary key, value jsonb not null, updated_at timestamptz default now());
        create table if not exists feedback(id text primary key, value jsonb not null);`);
      const d = await pool.query('select key, value from docs');
      if (!d.rows.length) return null;
      const docs = Object.fromEntries(d.rows.map(r => [r.key, r.value]));
      const res = (await pool.query('select value from reservations')).rows.map(r => r.value);
      const fb = (await pool.query('select value from feedback')).rows.map(r => r.value);
      return { rooms: docs.rooms, settings: docs.settings, res, fb };
    },
    putDoc(k, v) { return q('insert into docs(key,value) values($1,$2) on conflict(key) do update set value=excluded.value', [k, JSON.stringify(v)]); },
    putRes(r) { return q('insert into reservations(id,value,updated_at) values($1,$2,now()) on conflict(id) do update set value=excluded.value, updated_at=now()', [r.id, JSON.stringify(r)]); },
    delRes(id) { return q('delete from reservations where id=$1', [id]); },
    putFb(f) { return q('insert into feedback(id,value) values($1,$2) on conflict(id) do update set value=excluded.value', [f.id, JSON.stringify(f)]); }
  };
}
async function initStore() {
  store = process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : fileStore();
  const data = await store.load();
  if (data) {
    DB.rooms = Array.isArray(data.rooms) ? data.rooms : defaultRooms();
    DB.settings = { ...defaultSettings(), ...(data.settings || {}) };
    for (const r of data.res || []) DB.res.set(r.id, r);
    for (const f of data.fb || []) DB.fb.set(f.id, f);
    DB.ver = Math.max(1, ...[...DB.res.values()].map(r => r.v || 0)) + 1;
  } else {
    DB.rooms = defaultRooms();
    await store.putDoc('rooms', DB.rooms); await store.putDoc('settings', DB.settings);
  }
  applyLangwiesHours();
  importFromEnv();
  log(`Speicher: ${store.kind}, ${DB.res.size} Reservierungen, ${DB.fb.size} Bewertungen`);
}
/* Einmaliger Import über die Umgebungsvariable IMPORT_RES (JSON-Liste); schon vorhandene IDs werden übersprungen */
function importFromEnv() {
  const raw = (process.env.IMPORT_RES || '').trim(); if (!raw) return;
  let list; try { list = JSON.parse(raw); } catch (e) { log('IMPORT_RES: kein gültiges JSON'); return; }
  let n = 0;
  for (const c of Array.isArray(list) ? list.slice(0, 200) : []) {
    if (!c || !c.id || DB.res.has(String(c.id))) continue;
    const r = cleanRes({ ...c, room: c.room || (DB.rooms[0] && DB.rooms[0].id) || '' }); setRes(r); n++;
  }
  log(`IMPORT_RES: ${n} Reservierung(en) übernommen`);
}
/* Öffnungszeiten wie auf langwies.at (Küche), nur solange noch die Standardzeiten eingetragen sind */
function applyLangwiesHours() {
  const s = DB.settings, h = s.hours || {};
  const isDefault = [0, 1, 2, 3, 4, 5, 6].every(d => JSON.stringify(h[d] || h[String(d)]) === '[["11:00","22:00"]]');
  if (!isDefault) return;
  const wk = [['17:00', '21:00']];
  s.hours = { 0: [], 1: wk, 2: wk, 3: wk, 4: wk, 5: wk, 6: [['11:30', '21:00']] };
  s.closedDays = [...new Set([...(s.closedDays || []), '2026-12-23', '2026-12-24'])];
  store.putDoc('settings', s);
  log('Öffnungszeiten von langwies.at übernommen');
}
function bump() { return ++DB.ver; }
function setRes(r) { r.v = bump(); DB.res.set(r.id, r); store.putRes(r); }
function removeRes(id) { if (!DB.res.has(id)) return; DB.res.delete(id); DB.tomb.push({ id, v: bump() }); if (DB.tomb.length > 2000) DB.tomb.splice(0, 500); store.delRes(id); }
function setRooms(rooms) { DB.rooms = rooms; DB.roomsV = bump(); store.putDoc('rooms', rooms); }
function setSettings(s) { DB.settings = s; DB.settingsV = bump(); store.putDoc('settings', s); }

/* ---------- Bereinigen von Eingaben ---------- */
function cleanRooms(rooms) {
  if (!Array.isArray(rooms)) return null;
  return rooms.slice(0, 30).map(r => ({
    id: str(r.id, 30) || uid('r'), name: str(r.name, 60) || 'Raum', w: clamp(+r.w || 800, 200, 5000), h: clamp(+r.h || 500, 200, 5000),
    items: (Array.isArray(r.items) ? r.items : []).slice(0, 200).map(i => ({
      id: str(i.id, 30) || uid('t'), kind: ['round', 'rect', 'fix', 'door', 'bench'].includes(i.kind) ? i.kind : 'rect', rot: clamp(Math.round(+i.rot || 0), 0, 3), name: str(i.name, 40) || '?',
      x: clamp(+i.x || 0, 0, 5000), y: clamp(+i.y || 0, 0, 5000), w: clamp(+i.w || 80, 10, 5000), h: clamp(+i.h || 80, 10, 5000), seats: clamp(Math.round(+i.seats || 0), 0, 60), chairs: cleanChairs(i.chairs)
    }))
  }));
}
function cleanChairs(c) {
  if (!c || typeof c !== 'object') return null;
  if (Array.isArray(c.list)) return { list: c.list.slice(0, 40).filter(x => x && ['t', 'r', 'b', 'l', 'c'].includes(x.s)).map(x => x.s === 'c' ? { s: 'c', a: ((Math.round(+x.a || 0) % 360) + 360) % 360 } : { s: x.s, p: Math.round(clamp(+x.p || 0, 0, 1) * 1000) / 1000 }) };
  const n = k => clamp(Math.round(+c[k] || 0), 0, 30), o = {};
  for (const k of ['n', 't', 'r', 'b', 'l']) if (c[k] != null) o[k] = n(k);
  return Object.keys(o).length ? o : null;
}
function cleanSpecial(o) {
  const out = {}; if (!o || typeof o !== 'object') return out;
  for (const [d, h] of Object.entries(o).slice(0, 400)) if (isDate(d) && Array.isArray(h)) out[d] = h.filter(p => Array.isArray(p) && isTime(p[0]) && isTime(p[1])).slice(0, 4).map(p => [p[0], p[1]]);
  return out;
}
function cleanHours(h) {
  const out = {};
  for (let d = 0; d < 7; d++) out[d] = (Array.isArray(h && h[d]) ? h[d] : []).filter(p => Array.isArray(p) && isTime(p[0]) && isTime(p[1])).slice(0, 4).map(p => [p[0], p[1]]);
  return out;
}
function cleanSettings(s) {
  const d = defaultSettings(), b = v => v === true || v === 'true';
  return {
    name: str(s.name, 80) || d.name, phone: str(s.phone, 40), email: isEmail(s.email) ? str(s.email, 120) : '', address: str(s.address, 200),
    notifyEmail: isEmail(s.notifyEmail) ? str(s.notifyEmail, 120) : '', online: b(s.online), hours: cleanHours(s.hours),
    closedDays: (Array.isArray(s.closedDays) ? s.closedDays : []).filter(isDate).slice(0, 400),
    slot: [15, 30, 60].includes(+s.slot) ? +s.slot : 15, dur: clamp(Math.round(+s.dur || 120), 30, 720), maxPers: clamp(Math.round(+s.maxPers || 8), 1, 60),
    leadMin: clamp(Math.round(+s.leadMin || 0), 0, 7 * 24 * 60), daysAhead: clamp(Math.round(+s.daysAhead || 60), 1, 400), lastSeating: clamp(Math.round(+s.lastSeating || 0), 0, 600),
    onlineRooms: (Array.isArray(s.onlineRooms) ? s.onlineRooms : []).map(x => str(x, 30)).slice(0, 30), guestNote: str(s.guestNote, 600),
    privacyUrl: /^https:\/\//.test(s.privacyUrl || '') ? str(s.privacyUrl, 300) : '', imprintUrl: /^https:\/\//.test(s.imprintUrl || '') ? str(s.imprintUrl, 300) : '',
    mailConfirm: b(s.mailConfirm), mailReminder: b(s.mailReminder), reminderHours: clamp(Math.round(+s.reminderHours || 24), 1, 168),
    specialHours: cleanSpecial(s.specialHours), service: b(s.service), mailFeedback: b(s.mailFeedback), feedbackDelayMin: clamp(Math.round(+s.feedbackDelayMin || 60), 0, 2880),
    dayNotes: cleanNotes(s.dayNotes)
  };
}
function cleanNotes(n) {
  const from = ymd(new Date(Date.now() - 30 * 86400000));
  return Object.fromEntries(Object.entries(n && typeof n === 'object' ? n : {}).filter(([d, v]) => isDate(d) && d >= from && str(v, 300)).slice(-400).map(([d, v]) => [d, str(v, 300)]));
}
function cleanRes(c, old) {
  const r = {
    id: str(c.id, 30) || uid('b'), name: str(c.name, 80) || 'Ohne Namen', phone: str(c.phone, 40), email: isEmail(c.email) ? str(c.email, 120) : '',
    pers: clamp(Math.round(+c.pers || 1), 1, 300), date: isDate(c.date) ? c.date : today(), time: isTime(c.time) ? c.time : '18:00',
    dur: clamp(Math.round(+c.dur || 120), 15, 720), room: str(c.room, 30), tables: (Array.isArray(c.tables) ? c.tables : []).map(t => str(t, 30)).slice(0, 20),
    note: str(c.note, 600), status: STATUSES.includes(c.status) ? c.status : 'ok', tags: cleanTags(c.tags)
  };
  r.token = old && old.token || token();
  r.source = old && old.source || (c.source === 'walkin' ? 'walkin' : 'team');
  r.created = old && old.created || Date.now();
  r.mail = old && old.mail || {};
  if (old && old.email !== r.email) r.mail = {}; // neue Adresse: Mails neu zulassen
  return r;
}
const publicRes = r => { const { mail, ...rest } = r; return { ...rest, mailed: Object.keys(mail || {}) }; };

/* ---------- Verfügbarkeit & Tischzuteilung ---------- */
function onlineTables() {
  const ids = DB.settings.onlineRooms;
  return DB.rooms.filter(r => !ids.length || ids.includes(r.id)).flatMap(r => r.items.filter(i => i.kind === 'round' || i.kind === 'rect').map(i => ({ ...i, room: r.id })));
}
function tableFree(tid, date, t0, t1, skip) {
  for (const r of DB.res.values()) {
    if (r.id === skip || !active(r) || r.date !== date || !r.tables.includes(tid)) continue;
    const a = toMin(r.time), b = a + (+r.dur || 120);
    if (a < t1 && t0 < b) return false;
  }
  return true;
}
function pickTable(date, time, pers) {
  const t0 = toMin(time), t1 = t0 + DB.settings.dur;
  const cands = onlineTables().filter(t => t.seats >= pers && tableFree(t.id, date, t0, t1)).sort((a, b) => a.seats - b.seats);
  return cands[0] || null;
}
function slotsFor(date, pers) {
  const s = DB.settings, out = [];
  if (!isDate(date) || s.closedDays.includes(date)) return out;
  const now = new Date();
  const limit = new Date(); limit.setDate(limit.getDate() + s.daysAhead);
  if (date < today() || date > ymd(limit)) return out;
  for (const [a, b] of hoursOn(date, s)) {
    const end = toMin(b) - s.lastSeating;
    for (let m = toMin(a); m <= end; m += s.slot) {
      const start = new Date(date + 'T' + toT(m) + ':00');
      const early = (start - now) / 60000 < s.leadMin;
      if (early) continue;
      out.push({ time: toT(m), ok: !!pickTable(date, toT(m), pers) });
    }
  }
  return out;
}

/* ---------- E-Mail (Resend) ---------- */
const mailReady = () => !!(MAIL_ON && RESEND_KEY && MAIL_FROM);
function mailLayout(title, body) {
  const s = DB.settings;
  return `<!doctype html><html><body style="margin:0;background:#FBF8F1;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1C1C1E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FBF8F1;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #D8D8D2;border-radius:10px;overflow:hidden">
<tr><td style="background:#6B7C3A;color:#fff;padding:16px 22px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;font-size:14px">${esc(s.name)}</td></tr>
<tr><td style="padding:22px"><h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>${body}</td></tr>
<tr><td style="padding:14px 22px;border-top:1px solid #EAEAE4;color:#6C6C70;font-size:12px">${esc(s.name)}${s.address ? ' · ' + esc(s.address) : ''}${s.phone ? ' · Tel. ' + esc(s.phone) : ''}</td></tr>
</table></td></tr></table></body></html>`;
}
const btn = (href, label) => `<p style="margin:18px 0 4px"><a href="${esc(href)}" style="display:inline-block;background:#6B7C3A;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:600">${esc(label)}</a></p>`;
const resTable = r => `<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;line-height:1.6;margin:6px 0">
<tr><td style="color:#6C6C70;padding-right:16px">Datum</td><td><b>${esc(fmtDate(r.date))}</b></td></tr>
<tr><td style="color:#6C6C70;padding-right:16px">Uhrzeit</td><td><b>${esc(r.time)} Uhr</b></td></tr>
<tr><td style="color:#6C6C70;padding-right:16px">Personen</td><td><b>${esc(r.pers)}</b></td></tr>
<tr><td style="color:#6C6C70;padding-right:16px">Name</td><td>${esc(r.name)}</td></tr>${r.tags && r.tags.length ? `<tr><td style="color:#6C6C70;padding-right:16px">Wünsche</td><td>${esc(r.tags.join(', '))}</td></tr>` : ''}${r.note ? `<tr><td style="color:#6C6C70;padding-right:16px">Anmerkung</td><td>${esc(r.note)}</td></tr>` : ''}</table>`;
async function sendMail(to, subject, html) {
  if (!mailReady() || !to) return false;
  try {
    const rep = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + RESEND_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html, reply_to: DB.settings.email || undefined })
    });
    if (!rep.ok) { log('Mail fehlgeschlagen', rep.status, (await rep.text()).slice(0, 200)); return false; }
    return true;
  } catch (e) { log('Mail-Fehler', e.message); return false; }
}
const link = p => (PUBLIC_URL || '') + p;
async function mailConfirm(r) {
  if (!r.email || r.mail.confirm) return;
  const ok = await sendMail(r.email, `Ihre Reservierung im ${DB.settings.name} am ${new Date(r.date + 'T12:00').toLocaleDateString('de-AT')}`,
    mailLayout('Ihre Reservierung ist bestätigt', `<p>Guten Tag ${esc(r.name)},</p><p>vielen Dank für Ihre Reservierung. Wir freuen uns auf Ihren Besuch!</p>${resTable(r)}${DB.settings.guestNote ? `<p style="color:#6C6C70">${esc(DB.settings.guestNote)}</p>` : ''}<p>Falls sich Ihre Pläne ändern, können Sie die Reservierung hier ansehen oder stornieren:</p>${btn(link('/b/' + r.token), 'Reservierung verwalten')}`));
  if (ok) { r.mail.confirm = Date.now(); setRes(r); }
}
async function mailNotify(r) {
  const to = DB.settings.notifyEmail; if (!to) return;
  await sendMail(to, `Neue Online-Reservierung: ${r.name}, ${r.pers} Pers., ${r.date} ${r.time}`,
    mailLayout('Neue Online-Reservierung', `${resTable(r)}<p>Tisch: ${esc(r.tables.map(tableName).join(', ') || '–')}${r.phone ? '<br>Telefon: ' + esc(r.phone) : ''}${r.email ? '<br>E-Mail: ' + esc(r.email) : ''}</p>${btn(link('/'), 'Zur Team-App')}`));
}
async function mailReminder(r) {
  const ok = await sendMail(r.email, `Erinnerung: Ihre Reservierung im ${DB.settings.name}`,
    mailLayout('Wir freuen uns auf Sie', `<p>Guten Tag ${esc(r.name)},</p><p>wir möchten Sie an Ihre Reservierung erinnern:</p>${resTable(r)}<p>Sie können nicht kommen? Dann geben Sie den Tisch bitte frei:</p>${btn(link('/b/' + r.token), 'Reservierung verwalten')}`));
  if (ok) { r.mail.reminder = Date.now(); setRes(r); }
}
async function mailFeedback(r) {
  const ok = await sendMail(r.email, `Wie war Ihr Besuch im ${DB.settings.name}?`,
    mailLayout('Danke für Ihren Besuch', `<p>Guten Tag ${esc(r.name)},</p><p>wir hoffen, es hat Ihnen bei uns gefallen. Verraten Sie uns in 30 Sekunden, wie es war? Ihr Feedback hilft uns sehr.</p>${btn(link('/f/' + r.token), 'Besuch bewerten')}`));
  if (ok) { r.mail.feedback = Date.now(); setRes(r); }
}
function tableName(id) { for (const r of DB.rooms) for (const i of r.items) if (i.id === id) return i.name; return '?'; }

/* Zeitgesteuert: Erinnerungen und Feedback (läuft, solange der Server wach ist) */
async function scheduler() {
  if (!mailReady()) return;
  const s = DB.settings, now = Date.now();
  for (const r of [...DB.res.values()]) {
    if (!r.email || !active(r)) continue;
    const start = new Date(r.date + 'T' + r.time + ':00').getTime(), end = start + r.dur * 60000;
    if (s.mailReminder && !r.mail.reminder && start > now && start - now <= s.reminderHours * 3600000 && start - (r.created || 0) > 6 * 3600000) await mailReminder(r);
    if (FEEDBACK && s.mailFeedback && !r.mail.feedback && now >= end + s.feedbackDelayMin * 60000 && now - end < 3 * 86400000 && ![...DB.fb.values()].some(f => f.resId === r.id)) await mailFeedback(r);
  }
}

/* ---------- Anmeldung ---------- */
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function cookieOf(req, name) { const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : null; }
function authed(req) { if (NO_LOGIN) return true; const c = cookieOf(req, 'lw'); if (!c) return false; const [exp, sig] = c.split('.'); if (!(+exp > Date.now()) || !sig) return false; const good = sign(exp); return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good)); }
function loginCookie(req) { const exp = String(Date.now() + 30 * 86400000), secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''; return `lw=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`; }
const loginTries = new Map();

/* ---------- HTTP ---------- */
function send(res, code, body, type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
function readBody(req, limit = 2e6) {
  return new Promise((ok, bad) => { let b = ''; req.on('data', c => { b += c; if (b.length > limit) { bad(new Error('zu groß')); req.destroy(); } }); req.on('end', () => ok(b)); req.on('error', bad); });
}
async function body(req) {
  const raw = await readBody(req);
  if ((req.headers['content-type'] || '').includes('application/json')) return JSON.parse(raw || '{}');
  return Object.fromEntries(new URLSearchParams(raw));
}
const ipOf = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const rate = new Map();
function limited(key, max, ms) { const now = Date.now(), a = (rate.get(key) || []).filter(t => now - t < ms); a.push(now); rate.set(key, a); return a.length > max; }

const STATIC = { '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(res, rel) {
  const p = path.normalize(path.join(WEB, rel));
  if (!p.startsWith(WEB) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return false;
  send(res, 200, fs.readFileSync(p), STATIC[path.extname(p)] || 'application/octet-stream', { 'Cache-Control': 'public, max-age=86400' });
  return true;
}
const inject = (file, obj) => fs.readFileSync(path.join(WEB, file), 'utf8').replace('/*__DATA__*/null', JSON.stringify(obj).replace(/</g, '\\u003c'));

function fullState() {
  return { persistent: store.kind !== 'Datei' || !process.env.RENDER, boot: BOOT, ver: DB.ver, rooms: DB.rooms, settings: DB.settings, res: [...DB.res.values()].map(publicRes), fb: [...DB.fb.values()], mail: mailReady(), store: store.kind, publicUrl: PUBLIC_URL, holidays: holidayList(), feedback: FEEDBACK, online: ONLINE, mailOn: MAIL_ON };
}
function changesSince(since, boot) {
  if (boot !== BOOT || !(since > 0)) return { full: true, ...fullState() };
  return {
    boot: BOOT, ver: DB.ver,
    res: [...DB.res.values()].filter(r => r.v > since).map(publicRes),
    del: DB.tomb.filter(t => t.v > since && !DB.res.has(t.id)).map(t => t.id), // wiederhergestellte (Rückgängig) nicht löschen
    rooms: DB.roomsV > since ? DB.rooms : undefined,
    settings: DB.settingsV > since ? DB.settings : undefined,
    fb: [...DB.fb.values()].filter(f => (f.v || 0) > since)
  };
}
function publicInfo() {
  const s = DB.settings;
  return { name: s.name, phone: s.phone, address: s.address, online: s.online, maxPers: s.maxPers, daysAhead: s.daysAhead, guestNote: s.guestNote, privacyUrl: s.privacyUrl, imprintUrl: s.imprintUrl, hours: s.hours, specialHours: s.specialHours || {}, closedDays: s.closedDays, holidays: holidayList(), today: today() };
}

/* Einfache Seiten (Verwalten, Feedback, Login) im Langwies-Stil */
function page(title, inner, opts = {}) {
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#6B7C3A"><meta name="color-scheme" content="only light"><meta name="robots" content="noindex">
<title>${esc(title)}</title><link rel="icon" href="/icons/icon-32.png"><style>
:root{--bg:#FBF8F1;--surface:#fff;--sunk:#F4EFE4;--line:#E7E0D1;--fg:#2B2822;--muted:#7B7467;--accent:#6B7C3A;--accent-soft:#EEF2DC;--ok:#2F9A58;--ok-soft:#DCEFD9;--bad:#D4382C;--bad-soft:#F6D9D2;color-scheme:light}

*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
header{background:var(--surface);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;align-items:center;gap:10px}header img{width:30px;height:30px;border-radius:7px}
header b{letter-spacing:.14em;text-transform:uppercase;font-size:15px}main{max-width:520px;margin:0 auto;padding:22px 16px 48px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:20px;display:grid;gap:14px}h1{font-size:22px;margin:0;line-height:1.2}
.muted{color:var(--muted);font-size:14px;margin:0}dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:0}dt{color:var(--muted)}dd{margin:0;font-weight:600}
.btn{display:inline-flex;justify-content:center;align-items:center;min-height:46px;padding:0 18px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.btn.ghost{background:var(--surface);color:var(--fg);border-color:var(--line)}.btn.danger{background:var(--surface);color:var(--bad);border-color:var(--bad)}
input,textarea{width:100%;min-height:46px;border:1px solid var(--line);border-radius:8px;padding:10px 12px;font:inherit;font-size:16px;background:var(--surface);color:var(--fg)}
label{display:grid;gap:6px;font-size:14px;color:var(--muted);font-weight:500}.note{padding:10px 14px;border-radius:8px;background:var(--ok-soft);color:var(--ok);font-weight:600}
.err{padding:10px 14px;border-radius:8px;background:var(--bad-soft);color:var(--bad);font-weight:600}
.stars{display:flex;gap:6px;justify-content:center;flex-direction:row-reverse}.stars input{position:absolute;opacity:0;width:1px;height:1px}
.stars label{font-size:40px;line-height:1;color:var(--line);cursor:pointer;padding:4px}.stars input:checked~label,.stars label:hover,.stars label:hover~label{color:#E0A526}
.stars input:focus-visible+label{outline:2px solid var(--accent);border-radius:6px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}footer{text-align:center;color:var(--muted);font-size:12px;margin-top:18px}footer a{color:inherit}
</style></head><body><header><img src="/icons/icon-180.png" alt=""><b>${esc(DB.settings.name)}</b></header><main>${inner}</main></body></html>`;
}
function loginPage(err) {
  return page('Anmelden – Langwies Reservierungen', `<form class="card" method="post" action="/login"><h1>Team-Anmeldung</h1><p class="muted">Reservierungsbuch, Tischplan und Gästeliste.</p>${err ? `<p class="err">${esc(err)}</p>` : ''}
<label>Passwort<input type="password" name="pw" autocomplete="current-password" required autofocus></label><button class="btn">Anmelden</button>
<p class="muted">Gäste reservieren hier: <a href="/buchen">Online-Reservierung</a></p></form>`);
}
function managePage(r, msg) {
  const past = new Date(r.date + 'T' + r.time + ':00').getTime() < Date.now();
  return page('Ihre Reservierung', `<div class="card"><h1>${r.status === 'storno' ? 'Reservierung storniert' : 'Ihre Reservierung'}</h1>${msg ? `<p class="note">${esc(msg)}</p>` : ''}
<dl><dt>Datum</dt><dd>${esc(fmtDate(r.date))}</dd><dt>Uhrzeit</dt><dd>${esc(r.time)} Uhr</dd><dt>Personen</dt><dd>${esc(r.pers)}</dd><dt>Name</dt><dd>${esc(r.name)}</dd>${r.note ? `<dt>Anmerkung</dt><dd>${esc(r.note)}</dd>` : ''}</dl>
${r.status !== 'storno' && !past ? `<form method="post" action="/b/${esc(r.token)}/storno" onsubmit="return this.c.checked"><label style="display:flex;gap:10px;align-items:center;color:var(--fg)"><input type="checkbox" name="c" style="width:22px;min-height:22px" required> Ich möchte diese Reservierung stornieren.</label><p style="margin:12px 0 0"><button class="btn danger">Reservierung stornieren</button></p></form>` : ''}
${DB.settings.phone ? `<p class="muted">Änderungen oder Fragen? Rufen Sie uns an: <b>${esc(DB.settings.phone)}</b></p>` : ''}
<a class="btn ghost" href="/buchen">Neue Reservierung</a></div>`);
}
function feedbackPage(r, done) {
  if (done) return page('Danke!', `<div class="card"><h1>Vielen Dank!</h1><p>Ihr Feedback ist bei uns angekommen. Wir freuen uns auf Ihren nächsten Besuch.</p></div>`);
  const stars = [5, 4, 3, 2, 1].map(n => `<input type="radio" name="rating" id="s${n}" value="${n}" required><label for="s${n}" title="${n} von 5">★</label>`).join('');
  return page('Wie war Ihr Besuch?', `<form class="card" method="post"><h1>Wie war Ihr Besuch?</h1><p class="muted">${esc(r.name)} · ${esc(new Date(r.date + 'T12:00').toLocaleDateString('de-AT'))}, ${esc(r.time)} Uhr</p>
<fieldset style="border:0;padding:0;margin:0"><legend class="muted" style="margin-bottom:6px">Ihre Bewertung</legend><div class="stars">${stars}</div></fieldset>
<label>Möchten Sie uns noch etwas sagen? (optional)<textarea name="comment" rows="4" maxlength="1500"></textarea></label><button class="btn">Feedback senden</button></form>`);
}
const byToken = t => [...DB.res.values()].find(r => r.token === t);

async function handle(req, res) {
  const url = new URL(req.url, 'http://x'), p = url.pathname, M = req.method;
  try {
    if (p === '/api/health') return json(res, 200, { ok: true, store: store.kind, mail: mailReady() });
    if (p.startsWith('/icons/') || p === '/manifest.webmanifest') { if (serveStatic(res, p)) return; return send(res, 404, 'Nicht gefunden', 'text/plain'); }

    /* Gäste: Online-Buchung */
    if (!ONLINE && (p === '/buchen' || p.startsWith('/api/public/') || /^\/b\//.test(p))) {
      if (p.startsWith('/api/')) return json(res, 404, { error: 'Online-Reservierung ist derzeit nicht möglich.' });
      return send(res, 404, page('Nicht verfügbar', `<div class="card"><h1>Online-Reservierung derzeit nicht möglich</h1><p>Bitte reservieren Sie telefonisch${DB.settings.phone ? ' unter ' + esc(DB.settings.phone) : ''}. Vielen Dank!</p></div>`));
    }
    if (p === '/buchen' && M === 'GET') return send(res, 200, inject('buchen.html', publicInfo()));
    if (p === '/api/public/info') return json(res, 200, publicInfo());
    if (p === '/api/public/slots') {
      const date = url.searchParams.get('date'), pers = clamp(parseInt(url.searchParams.get('pers')) || 2, 1, 300);
      if (!DB.settings.online) return json(res, 200, { slots: [], closed: true });
      if (pers > DB.settings.maxPers) return json(res, 200, { slots: [], tooMany: true });
      return json(res, 200, { slots: slotsFor(date, pers), closed: DB.settings.closedDays.includes(date) });
    }
    if (p === '/api/public/next') { // nächste Tage mit freien Zeiten, wenn der gewünschte Tag voll ist
      const date = url.searchParams.get('date'), pers = clamp(parseInt(url.searchParams.get('pers')) || 2, 1, 300), days = [];
      if (!DB.settings.online || pers > DB.settings.maxPers || !isDate(date)) return json(res, 200, { days });
      const d = new Date(date + 'T12:00');
      for (let i = 0; i < 45 && days.length < 3; i++) {
        d.setDate(d.getDate() + 1);
        const ok = slotsFor(ymd(d), pers).filter(x => x.ok);
        if (ok.length) days.push({ date: ymd(d), times: ok.slice(0, 4).map(x => x.time) });
      }
      return json(res, 200, { days });
    }
    if (p === '/api/public/book' && M === 'POST') {
      if (limited('book:' + ipOf(req), 8, 3600000)) return json(res, 429, { error: 'Zu viele Reservierungen in kurzer Zeit. Bitte rufen Sie uns an.' });
      const b = await body(req), s = DB.settings, pers = clamp(parseInt(b.pers) || 0, 1, 300);
      if (b.website) return json(res, 200, { ok: true, token: 'x' }); // Spam-Falle
      if (!s.online) return json(res, 400, { error: 'Online-Reservierungen sind gerade nicht möglich.' });
      if (!str(b.name, 80) || !isEmail(b.email) || !isDate(b.date) || !isTime(b.time)) return json(res, 400, { error: 'Bitte Name, gültige E-Mail, Datum und Uhrzeit angeben.' });
      if (b.consent !== true && b.consent !== 'true') return json(res, 400, { error: 'Bitte der Datenverarbeitung zustimmen.' });
      if (pers > s.maxPers) return json(res, 400, { error: `Für Gruppen ab ${s.maxPers + 1} Personen rufen Sie uns bitte an.` });
      const slot = slotsFor(b.date, pers).find(x => x.time === b.time);
      if (!slot || !slot.ok) return json(res, 409, { error: 'Diese Uhrzeit ist leider nicht mehr frei. Bitte wählen Sie eine andere.' });
      const t = pickTable(b.date, b.time, pers);
      if (!t) return json(res, 409, { error: 'Diese Uhrzeit ist leider nicht mehr frei.' });
      const r = cleanRes({ name: b.name, email: b.email, phone: b.phone, note: b.note, pers, date: b.date, time: b.time, dur: s.dur, room: t.room, tables: [t.id], status: 'ok', tags: cleanTags(b.tags, GUEST_TAGS) });
      r.source = 'online'; setRes(r);
      log('Online-Buchung', r.date, r.time, r.pers);
      if (s.mailConfirm) mailConfirm(r); mailNotify(r);
      return json(res, 200, { ok: true, token: r.token, mail: mailReady() && s.mailConfirm });
    }
    let m;
    if ((m = p.match(/^\/b\/([\w-]{10,40})(\/storno)?$/))) {
      const r = byToken(m[1]); if (!r) return send(res, 404, page('Nicht gefunden', '<div class="card"><h1>Reservierung nicht gefunden</h1><p class="muted">Der Link ist ungültig oder die Reservierung wurde gelöscht.</p></div>'));
      if (m[2] && M === 'POST') {
        if (r.status !== 'storno' && new Date(r.date + 'T' + r.time + ':00').getTime() > Date.now()) { r.status = 'storno'; r.cancelledBy = 'gast'; setRes(r); log('Storno durch Gast', r.date, r.time); }
        res.writeHead(303, { Location: '/b/' + r.token + '?storniert=1' }); return res.end();
      }
      return send(res, 200, managePage(r, url.searchParams.get('storniert') ? 'Ihre Reservierung wurde storniert. Danke, dass Sie Bescheid gegeben haben.' : ''));
    }
    if ((m = p.match(/^\/f\/([\w-]{10,40})$/))) {
      if (!FEEDBACK) return send(res, 404, page('Nicht verfügbar', '<div class="card"><h1>Nicht verfügbar</h1><p>Diese Seite gibt es derzeit nicht.</p></div>'));
      const r = byToken(m[1]); if (!r) return send(res, 404, page('Nicht gefunden', '<div class="card"><h1>Link ungültig</h1></div>'));
      const exists = [...DB.fb.values()].some(f => f.resId === r.id);
      if (M === 'POST' && !exists) {
        const b = await body(req), rating = clamp(parseInt(b.rating) || 0, 1, 5);
        const f = { id: uid('f'), resId: r.id, name: r.name, date: r.date, time: r.time, pers: r.pers, rating, comment: str(b.comment, 1500), created: Date.now() };
        f.v = bump(); DB.fb.set(f.id, f); store.putFb(f); log('Feedback', rating);
        return send(res, 200, feedbackPage(r, true));
      }
      return send(res, 200, feedbackPage(r, exists));
    }

    /* Team: Anmeldung */
    if (NO_LOGIN && (p === '/login' || p === '/logout')) { res.writeHead(303, { Location: '/' }); return res.end(); }
    if (p === '/login' && M === 'GET') return send(res, 200, loginPage());
    if (p === '/login' && M === 'POST') {
      if (limited('login:' + ipOf(req), 10, 15 * 60000)) return send(res, 429, loginPage('Zu viele Versuche. Bitte in 15 Minuten nochmal.'));
      const b = await body(req), a = Buffer.from(String(b.pw || '')), e = Buffer.from(PASSWORD);
      if (a.length === e.length && crypto.timingSafeEqual(a, e)) { res.writeHead(303, { Location: '/', 'Set-Cookie': loginCookie(req) }); return res.end(); }
      return send(res, 401, loginPage('Falsches Passwort.'));
    }
    if (p === '/logout') { res.writeHead(303, { Location: '/login', 'Set-Cookie': 'lw=; Path=/; Max-Age=0' }); return res.end(); }

    if (!authed(req)) {
      if (p.startsWith('/api/')) return json(res, 401, { error: 'Bitte neu anmelden.' });
      res.writeHead(303, { Location: '/login' }); return res.end();
    }
    /* Team: App und Daten */
    if (p === '/' && M === 'GET') return send(res, 200, inject('app.html', fullState()));
    if (p === '/api/state') return json(res, 200, fullState());
    if (p === '/api/changes') return json(res, 200, changesSince(+url.searchParams.get('since'), url.searchParams.get('boot')));
    if (p === '/api/sync' && M === 'POST') {
      const b = await body(req), since = +b.since;
      const sendNow = [];
      for (const c of Array.isArray(b.upsert) ? b.upsert.slice(0, 500) : []) {
        const old = DB.res.get(c.id), r = cleanRes(c, old);
        setRes(r);
        if (c.mailReq === 'confirm' && r.email && DB.settings.mailConfirm) sendNow.push(r);
      }
      for (const id of Array.isArray(b.del) ? b.del.slice(0, 500) : []) removeRes(str(id, 30));
      if (b.rooms) { const rooms = cleanRooms(b.rooms); if (rooms) setRooms(rooms); }
      if (b.settings) setSettings(cleanSettings(b.settings));
      if (b.delFb) for (const id of [].concat(b.delFb)) { if (DB.fb.delete(id)) bump(); }
      sendNow.forEach(r => mailConfirm(r));
      return json(res, 200, changesSince(since, b.boot));
    }
    if (p === '/api/testmail' && M === 'POST') {
      const to = DB.settings.notifyEmail || DB.settings.email;
      if (!mailReady()) return json(res, 400, { error: 'E-Mail ist noch nicht eingerichtet (RESEND_API_KEY und MAIL_FROM fehlen auf Render).' });
      if (!to) return json(res, 400, { error: 'Bitte zuerst eine E-Mail-Adresse in den Einstellungen eintragen.' });
      const ok = await sendMail(to, 'Test-E-Mail der Reservierungs-App', mailLayout('Alles funktioniert', '<p>Diese Test-E-Mail zeigt, dass der E-Mail-Versand eingerichtet ist.</p>'));
      return json(res, ok ? 200 : 500, ok ? { ok: true, to } : { error: 'Versand fehlgeschlagen – Absender-Domain bei Resend prüfen.' });
    }
    return send(res, 404, page('Nicht gefunden', '<div class="card"><h1>Seite nicht gefunden</h1><a class="btn ghost" href="/">Zur App</a></div>'));
  } catch (e) {
    log('Fehler', req.method, p, e.stack || e.message);
    if (!res.headersSent) json(res, 500, { error: 'Interner Fehler' });
  }
}

initStore().then(() => {
  http.createServer(handle).listen(PORT, () => log(`Läuft auf Port ${PORT}${mailReady() ? ', E-Mail aktiv' : ', E-Mail nicht eingerichtet'}`));
  setTimeout(scheduler, 30000); setInterval(scheduler, 5 * 60000);
}).catch(e => { console.error('Start fehlgeschlagen:', e); process.exit(1); });
