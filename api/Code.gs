/**
 * ============================================================
 *  BEYOND PORTAL API  -  VERSION v4  (Dec 6, 2026)
 *  To check which version is live, open the web app URL in a
 *  browser: it shows {"version":"v4"}. The portal menu shows it too.
 * ============================================================
 * Beyond Ski School Portal - API (Google Apps Script web app)
 * Rules: columns are found by header title only; every write is under a lock;
 * rows are never deleted; every drop-down value is checked before writing.
 * The front end calls this with fetch(POST, Content-Type text/plain, JSON body).
 */

const API_VERSION = 'v4';

const CFG = {
  MASTER_ID: '1FyzcgFK5E8Dw-hZk4rCPyN75SiELlUJ6jJBi-5bnAdY',
  TOKEN_DAYS: 60,
  TZ: 'Asia/Beirut',
  MAX_BAD_CODES: 10 // wrong codes allowed per 10 minutes, all users together
};

const OWNER = 'Owner', COORD = 'Coordinator', COACH = 'Coach';
const OC = [OWNER, COORD], ALL = [OWNER, COORD, COACH], ONLY_OWNER = [OWNER], NOBODY = [];

/** Table registry. book: master | season | config (season copy, falls back to master defaults). */
const TABLES = {
  'Seasons': { book: 'master', tab: 'Control', given: true, r: OC, w: ONLY_OWNER },
  'Users': { book: 'master', tab: 'Control', prefix: 'USR', pad: 3, r: ONLY_OWNER, w: ONLY_OWNER },

  'Settings': { book: 'config', given: true, r: ALL, w: ONLY_OWNER },
  'Grades': { book: 'config', given: true, r: ONLY_OWNER, w: ONLY_OWNER },
  'Session Types': { book: 'config', prefix: 'ST', pad: 2, r: ALL, w: ONLY_OWNER },
  'Starting Points': { book: 'config', prefix: 'MP', pad: 2, r: ALL, w: ONLY_OWNER },
  'Levels & Stages': { book: 'config', prefix: 'SG', pad: 2, r: ALL, w: ONLY_OWNER },
  'Expense Categories': { book: 'config', prefix: 'EX', pad: 2, r: ONLY_OWNER, w: ONLY_OWNER },
  'Lists': { book: 'config', readOnly: true, r: ALL, w: NOBODY },

  'Customers': { book: 'season', tab: 'Customers', prefix: 'CUS', r: OC, w: OC },
  'Guardians': { book: 'season', tab: 'Guardians', prefix: 'GRD', r: OC, w: OC },
  'Customer Guardians': { book: 'season', tab: 'Guardians', prefix: 'CGL', r: OC, w: OC },
  'Coaches': { book: 'season', tab: 'Coaches', prefix: 'COA', pad: 3, r: OC, w: ONLY_OWNER },
  'Sessions': { book: 'season', tab: 'Sessions', prefix: 'SES', r: OC, w: OC },
  'Session Clients': { book: 'season', tab: 'Session Links', prefix: 'SCL', r: OC, w: OC },
  'Session Coaches': { book: 'season', tab: 'Session Links', prefix: 'SCO', r: OC, w: OC },
  'Payments': { book: 'season', tab: 'Payments', prefix: 'PAY', r: OC, w: OC },
  'Cash Handovers': { book: 'season', tab: 'Cash & Expenses', prefix: 'HND', r: OC, w: OC },
  'Expenses': { book: 'season', tab: 'Cash & Expenses', prefix: 'EXP', r: ONLY_OWNER, w: ONLY_OWNER },
  'Coach Ledger': { book: 'season', tab: 'Coach Ledger', prefix: 'LED', r: ONLY_OWNER, w: ONLY_OWNER },
  'Stage History': { book: 'season', tab: 'Client Notes', prefix: 'STG', r: OC, w: OC },
  'Coach Comments': { book: 'season', tab: 'Client Notes', prefix: 'CMT', r: OC, w: OC },
  'Incidents': { book: 'season', tab: 'Client Notes', prefix: 'INC', r: OC, w: OC },
  'Season Review': { book: 'season', tab: 'Season Log', prefix: 'REV', r: ONLY_OWNER, w: ONLY_OWNER },
  'Activity Log': { book: 'season', tab: 'Season Log', prefix: 'LOG', r: ONLY_OWNER, w: NOBODY }
};

/** Columns filled by sheet formulas: the API never writes them. */
const FORMULA_COLS = {
  'Customers': ['Age Group'],
  'Sessions': ['Amount Paid', 'Balance', 'Payment Status'],
  'Cash Handovers': ['Difference']
};

/** Columns only the owner may read or write. */
const OWNER_FIELDS = {
  'Coaches': ['Grade', 'Full Day Pay', 'Half Day Pay', 'Extra Hour Pay', 'One Hour Pay', 'Owner Notes'],
  'Session Coaches': ['Coach Pay', 'Pay Locked']
};

/* ------------------------------------------------------------ entry */

function doGet() {
  return out_({ ok: true, name: 'Beyond Portal API', version: API_VERSION });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: 'Bad request' });
  }
  try {
    return out_(route_(req));
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function route_(req) {
  switch (req.action) {
    case 'ping': return { ok: true, version: API_VERSION, time: new Date().toISOString() };
    case 'login': return login_(req.code);
  }
  const user = auth_(req.token);
  switch (req.action) {
    case 'me': return { ok: true, version: API_VERSION, user: pubUser_(user), season: seasonInfo_() };
    case 'list': return list_(user, req);
    case 'today': return today_(user, req);
    case 'setStatus': return withLock_(function () { return setStatus_(user, req); });
    case 'create': return withLock_(function () { return create_(user, req); });
    case 'update': return withLock_(function () { return update_(user, req); });
    case 'resetCode': return withLock_(function () { return resetCode_(user, req); });
    default: throw new Error('Unknown action');
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ------------------------------------------------------------ auth */

function secret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty('SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('SECRET', s);
  }
  return s;
}

function sign_(payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, secret_()));
}

function login_(code) {
  code = String(code || '').trim();
  const cache = CacheService.getScriptCache();
  const bad = Number(cache.get('bad') || 0);
  if (bad >= CFG.MAX_BAD_CODES) throw new Error('Too many wrong codes. Try again in 10 minutes.');
  const users = records_('Users').filter(function (u) { return u['Status'] === 'Active'; });
  let found = null;
  for (let i = 0; i < users.length; i++) {
    if (code && String(users[i]['Access Code']).trim() === code) { found = users[i]; break; }
  }
  if (!found) {
    cache.put('bad', String(bad + 1), 600);
    throw new Error('Wrong code');
  }
  const payload = Utilities.base64EncodeWebSafe(JSON.stringify({ u: found['User ID'], e: Date.now() + CFG.TOKEN_DAYS * 86400000 }));
  return { ok: true, version: API_VERSION, token: payload + '.' + sign_(payload), user: pubUser_(found), season: seasonInfo_() };
}

function auth_(token) {
  token = String(token || '');
  const parts = token.split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) throw new Error('Please sign in again');
  const p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  if (!p.e || p.e < Date.now()) throw new Error('Please sign in again');
  const user = records_('Users').filter(function (u) { return u['User ID'] === p.u; })[0];
  if (!user || user['Status'] !== 'Active') throw new Error('Please sign in again');
  return user;
}

function pubUser_(u) {
  return { id: u['User ID'], name: u['Name'], role: u['Role'], coachId: u['Coach ID'] || '' };
}

/** Codes are 4 digits and never start with 0 (1000 to 9999). */
function newCode_(existingUsers, userId) {
  for (let tries = 0; tries < 200; tries++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    const clash = existingUsers.some(function (u) {
      return u['User ID'] !== userId && String(u['Access Code']).trim() === code;
    });
    if (!clash) return code;
  }
  throw new Error('Could not make a unique code');
}

/** Owner only. Makes a new 4-digit code for a user, writes it to the master Users table and returns it. */
function resetCode_(user, req) {
  if (user['Role'] !== OWNER) throw new Error('Not allowed');
  const users = records_('Users');
  const target = users.filter(function (u) { return u['User ID'] === req.userId; })[0];
  if (!target) throw new Error('User not found');
  const code = newCode_(users, target['User ID']);
  writeInternal_('Users', target['User ID'], { 'Access Code': code });
  return { ok: true, userId: target['User ID'], code: code };
}

/** Run from the Apps Script editor: gives a code to every active user who has none. Codes are visible in the master Users table. */
function setupCodes() {
  withLock_(function () {
    const users = records_('Users');
    users.forEach(function (u) {
      if (u['Status'] === 'Active' && !String(u['Access Code']).trim()) {
        const code = newCode_(users, u['User ID']);
        writeInternal_('Users', u['User ID'], { 'Access Code': code });
        u['Access Code'] = code;
        Logger.log(u['Name'] + ' (' + u['Role'] + '): ' + code);
      }
    });
  });
}

/* ------------------------------------------------------------ books and tables */

const BOOKS = {};
const LAYOUTS = {};

function openBook_(name) {
  if (BOOKS[name]) return BOOKS[name];
  let id;
  if (name === 'master') id = CFG.MASTER_ID;
  else {
    const s = seasonRow_();
    if (!s || !s['Season Sheet ID']) throw new Error('No season sheet yet');
    id = s['Season Sheet ID'];
  }
  BOOKS[name] = SpreadsheetApp.openById(id);
  return BOOKS[name];
}

function seasonRow_() {
  const all = records_('Seasons').filter(function (s) { return s['Season Sheet ID']; });
  const active = all.filter(function (s) { return s['Status'] === 'Active'; });
  const pick = active.length ? active : all;
  return pick.length ? pick[pick.length - 1] : null;
}

function seasonInfo_() {
  const s = seasonRow_();
  return s ? { id: s['Season ID'], name: s['Season Name'], status: s['Status'] } : null;
}

/** Finds a table by its title in row 1, and its columns by the headers in row 2. */
function layout_(key, forceMaster) {
  const cfg = TABLES[key];
  if (!cfg) throw new Error('Unknown table');
  let bookName = cfg.book, tab = cfg.tab;
  if (cfg.book === 'config') {
    bookName = forceMaster ? 'master' : 'season';
    tab = forceMaster ? 'Defaults' : 'Settings';
  }
  const book = openBook_(bookName);
  const lk = book.getId() + '|' + tab + '|' + key;
  if (LAYOUTS[lk]) return LAYOUTS[lk];
  const sh = book.getSheetByName(tab);
  if (!sh) throw new Error('Missing tab ' + tab);
  const lastCol = sh.getLastColumn();
  const titles = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const c0 = titles.indexOf(key);
  if (c0 < 0) throw new Error('Missing table ' + key);
  const hdr = sh.getRange(2, 1, 1, lastCol).getValues()[0];
  let c1 = c0;
  while (c1 + 1 < lastCol && String(hdr[c1 + 1]).trim() !== '') c1++;
  const headers = hdr.slice(c0, c1 + 1).map(String);
  LAYOUTS[lk] = { sh: sh, c0: c0 + 1, w: headers.length, headers: headers, key: headers[0], name: key };
  return LAYOUTS[lk];
}

function ser_(v, shown) {
  if (v instanceof Date) {
    if (v.getFullYear() < 1950) return shown; // time of day, as displayed in the sheet
    const hasTime = Utilities.formatDate(v, CFG.TZ, 'HH:mm') !== '00:00';
    return Utilities.formatDate(v, CFG.TZ, hasTime ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  }
  return v;
}

/** All records of a table: array of objects keyed by header, plus _row. */
function rowsOf_(L) {
  const max = L.sh.getMaxRows();
  if (max < 3) return [];
  const keys = L.sh.getRange(3, L.c0, max - 2, 1).getValues();
  let last = 2;
  for (let i = 0; i < keys.length; i++) if (keys[i][0] !== '') last = i + 3;
  if (last < 3) return [];
  const rng = L.sh.getRange(3, L.c0, last - 2, L.w);
  const vals = rng.getValues(), shown = rng.getDisplayValues();
  const res = [];
  for (let i = 0; i < vals.length; i++) {
    if (vals[i][0] === '') continue;
    const o = { _row: i + 3 };
    for (let c = 0; c < L.w; c++) o[L.headers[c]] = ser_(vals[i][c], shown[i][c]);
    res.push(o);
  }
  return res;
}

/** Internal read (no role checks). */
function records_(key) {
  const cfg = TABLES[key];
  let recs = [];
  try {
    recs = rowsOf_(layout_(key, false));
  } catch (err) {
    if (cfg.book !== 'config') throw err; // no season sheet yet: fall back to the master defaults
  }
  if (cfg.book === 'config' && recs.length === 0) recs = rowsOf_(layout_(key, true));
  return recs;
}

/* ------------------------------------------------------------ list / create / update */

function canRead_(role, key) { return TABLES[key] && TABLES[key].r.indexOf(role) >= 0; }
function canWrite_(role, key) { return TABLES[key] && TABLES[key].w.indexOf(role) >= 0; }

function hidden_(role, key) {
  const h = (TABLES[key].secret || []).slice();
  if (role !== OWNER) (OWNER_FIELDS[key] || []).forEach(function (x) { h.push(x); });
  return h;
}

function list_(user, req) {
  const key = req.table, role = user['Role'];
  if (!canRead_(role, key)) throw new Error('Not allowed');
  const hide = hidden_(role, key);
  const where = req.where || {};
  let recs = records_(key).filter(function (r) {
    return Object.keys(where).every(function (h) { return String(r[h]) === String(where[h]); });
  });
  recs = recs.map(function (r) {
    const o = {};
    Object.keys(r).forEach(function (h) { if (hide.indexOf(h) < 0) o[h] = r[h]; });
    return o;
  });
  if (req.limit) recs = recs.slice(-Number(req.limit));
  const headers = layout_(key, false).headers.filter(function (h) { return hide.indexOf(h) < 0; });
  return { ok: true, table: key, headers: headers, records: recs };
}

function checkFields_(user, key, L, data, allowKey) {
  const role = user ? user['Role'] : OWNER;
  Object.keys(data).forEach(function (h) {
    if (L.headers.indexOf(h) < 0) throw new Error('No column "' + h + '" in ' + key);
    if ((FORMULA_COLS[key] || []).indexOf(h) >= 0) throw new Error('"' + h + '" is calculated by the sheet');
    if (user && (TABLES[key].secret || []).indexOf(h) >= 0) throw new Error('Not allowed: ' + h);
    if (user && role !== OWNER && (OWNER_FIELDS[key] || []).indexOf(h) >= 0) throw new Error('Only the owner can change ' + h);
    if (user && h === L.key && !allowKey) throw new Error('The ID cannot be changed');
  });
}

function checkValue_(rule, v, header) {
  if (!rule || v === '' || v === null || v === undefined) return;
  const type = rule.getCriteriaType(), args = rule.getCriteriaValues();
  const C = SpreadsheetApp.DataValidationCriteria;
  let allowed = null;
  if (type === C.VALUE_IN_LIST) allowed = args[0];
  else if (type === C.VALUE_IN_RANGE) {
    const r = args[0], sh = r.getSheet();
    const rows = Math.max(sh.getMaxRows() - r.getRow() + 1, r.getNumRows());
    allowed = sh.getRange(r.getRow(), r.getColumn(), rows, 1).getValues().reduce(function (a, x) { return a.concat(x); }, []).filter(function (x) { return x !== ''; });
  }
  if (allowed && allowed.map(String).indexOf(String(v)) < 0) throw new Error(header + ': "' + v + '" is not an allowed value');
}

function nextId_(L, cfg) {
  const keys = L.sh.getRange(3, L.c0, Math.max(L.sh.getMaxRows() - 2, 1), 1).getValues();
  let max = 0;
  keys.forEach(function (r) {
    const m = String(r[0]).match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  const n = String(max + 1);
  const pad = cfg.pad || 5;
  return cfg.prefix + '-' + ('00000000' + n).slice(-Math.max(pad, n.length));
}

function firstFreeRow_(L) {
  const max = L.sh.getMaxRows();
  const keys = L.sh.getRange(3, L.c0, Math.max(max - 2, 1), 1).getValues();
  let free = -1;
  for (let i = 0; i < keys.length; i++) if (keys[i][0] === '') { free = i + 3; break; }
  if (free < 0) { L.sh.insertRowsAfter(max, 200); free = max + 1; }
  prepareRow_(L, free);
  return free;
}

/** Tables grow by themselves: a row past the prepared area gets the same look, drop-downs and formulas as the row above it. */
function prepareRow_(L, row) {
  if (row <= 3) return;
  const bgNew = L.sh.getRange(row, L.c0).getBackground();
  const bgAbove = L.sh.getRange(row - 1, L.c0).getBackground();
  if (bgNew === bgAbove) return;
  const src = L.sh.getRange(row - 1, L.c0, 1, L.w), dst = L.sh.getRange(row, L.c0, 1, L.w);
  src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
  (FORMULA_COLS[L.name] || []).forEach(function (h) {
    const i = L.headers.indexOf(h) + 1;
    if (i > 0) dst.getCell(1, i).setFormulaR1C1(src.getCell(1, i).getFormulaR1C1());
  });
}

function writeCell_(L, row, header, value) {
  const cell = L.sh.getRange(row, L.c0 + L.headers.indexOf(header));
  if (/phone/i.test(header)) cell.setNumberFormat('@');
  cell.setValue(value === null ? '' : value);
}

function create_(user, req) {
  const key = req.table, cfg = TABLES[key];
  if (!canWrite_(user['Role'], key)) throw new Error('Not allowed');
  if (cfg.book === 'config') return createConfig_(user, req);
  const L = layout_(key, false);
  const data = Object.assign({}, req.record || {});
  checkFields_(user, key, L, data, cfg.given);
  if (cfg.given) { if (!data[L.key]) throw new Error('Missing ' + L.key); }
  else data[L.key] = nextId_(L, cfg);
  return { ok: true, record: insert_(L, key, data, user) };
}

function createConfig_(user, req) {
  const key = req.table, cfg = TABLES[key];
  let L = layout_(key, false);
  if (rowsOf_(L).length === 0) throw new Error('This season has no ' + key + ' yet. Copy the defaults first.');
  const data = Object.assign({}, req.record || {});
  checkFields_(user, key, L, data, cfg.given);
  if (cfg.given) { if (!data[L.key]) throw new Error('Missing ' + L.key); }
  else data[L.key] = nextId_(L, cfg);
  return { ok: true, record: insert_(L, key, data, user) };
}

function insert_(L, key, data, user) {
  const row = firstFreeRow_(L);
  const rng = L.sh.getRange(row, L.c0, 1, L.w);
  const rules = rng.getDataValidations()[0];
  Object.keys(data).forEach(function (h) { checkValue_(rules[L.headers.indexOf(h)], data[h], h); });
  Object.keys(data).forEach(function (h) { writeCell_(L, row, h, data[h]); });
  log_(user, 'create', key, data[L.key], Object.keys(data).join(', '));
  return { _row: row, id: data[L.key] };
}

function update_(user, req) {
  const key = req.table, cfg = TABLES[key];
  if (!canWrite_(user['Role'], key)) throw new Error('Not allowed');
  const L = layout_(key, false);
  const changes = Object.assign({}, req.changes || {});
  checkFields_(user, key, L, changes, false);
  const row = findRow_(L, req.id);
  const rules = L.sh.getRange(row, L.c0, 1, L.w).getDataValidations()[0];
  Object.keys(changes).forEach(function (h) { checkValue_(rules[L.headers.indexOf(h)], changes[h], h); });
  Object.keys(changes).forEach(function (h) { writeCell_(L, row, h, changes[h]); });
  log_(user, 'update', key, req.id, Object.keys(changes).join(', '));
  return { ok: true, id: req.id };
}

function findRow_(L, id) {
  const keys = L.sh.getRange(3, L.c0, Math.max(L.sh.getMaxRows() - 2, 1), 1).getValues();
  for (let i = 0; i < keys.length; i++) if (String(keys[i][0]) === String(id)) return i + 3;
  throw new Error('Record ' + id + ' not found');
}

/** Server-side write that may touch protected system columns (e.g. the access code hash). */
function writeInternal_(key, id, changes) {
  const L = layout_(key, false);
  const row = findRow_(L, id);
  Object.keys(changes).forEach(function (h) {
    if (L.headers.indexOf(h) < 0) throw new Error('No column "' + h + '"');
    writeCell_(L, row, h, changes[h]);
  });
}

/** Activity log (season book). Never blocks the real write. */
function log_(user, action, key, id, details) {
  try {
    if (key === 'Activity Log' || TABLES[key].book === 'master') return;
    const L = layout_('Activity Log', false);
    const row = firstFreeRow_(L);
    const rec = {};
    rec[L.key] = nextId_(L, TABLES['Activity Log']);
    rec['Timestamp'] = Utilities.formatDate(new Date(), CFG.TZ, 'yyyy-MM-dd HH:mm:ss');
    rec['User'] = user ? user['Name'] : 'system';
    rec['Action'] = action;
    rec['Tab'] = key;
    rec['Record ID'] = id;
    rec['Details'] = details;
    Object.keys(rec).forEach(function (h) { if (L.headers.indexOf(h) >= 0) writeCell_(L, row, h, rec[h]); });
  } catch (err) {
    console.error('log failed: ' + err);
  }
}

/* ------------------------------------------------------------ Today */

function byId_(recs, key) {
  const m = {};
  recs.forEach(function (r) { m[r[key]] = r; });
  return m;
}

function todayStr_() {
  return Utilities.formatDate(new Date(), CFG.TZ, 'yyyy-MM-dd');
}

function nowStr_() {
  return Utilities.formatDate(new Date(), CFG.TZ, 'yyyy-MM-dd HH:mm');
}

/** Everything the Today screen needs, in one call. Money amounts are not sent. */
function today_(user, req) {
  const role = user['Role'];
  if (ALL.indexOf(role) < 0) throw new Error('Not allowed');
  const date = req.date || todayStr_();
  const sessions = records_('Sessions').filter(function (s) { return String(s['Date']) === date; });
  const ids = {};
  sessions.forEach(function (s) { ids[s['Session ID']] = true; });
  const links = records_('Session Clients').filter(function (l) { return ids[l['Session ID']] && l['Status'] !== 'Removed'; });
  const cLinks = records_('Session Coaches').filter(function (l) { return ids[l['Session ID']] && l['Status'] !== 'Removed'; });
  const custs = byId_(records_('Customers'), 'Customer ID');
  const coaches = byId_(records_('Coaches'), 'Coach ID');
  const types = byId_(records_('Session Types'), 'Type ID');
  const points = byId_(records_('Starting Points'), 'Starting Point ID');
  let out = sessions.map(function (s) { return sessionView_(s, links, cLinks, custs, coaches, types, points); });
  if (role === COACH) out = out.filter(function (v) { return v.coaches.some(function (c) { return c.id === user['Coach ID']; }); });
  out.sort(function (a, b) { return String(a.start).localeCompare(String(b.start)) || a.id.localeCompare(b.id); });
  return { ok: true, version: API_VERSION, date: date, serverDate: todayStr_(), sessions: out };
}

function sessionView_(s, links, cLinks, custs, coaches, types, points) {
  const id = s['Session ID'], t = types[s['Session Type ID']] || {}, p = points[s['Starting Point ID']] || {};
  return {
    id: id,
    date: s['Date'],
    typeId: s['Session Type ID'],
    typeName: t['Type Name'] || '',
    duration: t['Duration'] || '',
    format: t['Format'] || '',
    start: s['Start Time'], end: s['End Time'],
    status: s['Status'],
    pointId: s['Starting Point ID'], point: p['Name'] || '',
    perHour: t['Duration'] === 'Hour',
    notes: s['Notes'] || '',
    payStatus: s['Payment Status'] || '',
    arrivedAt: s['Arrived At'], startedAt: s['Started At'], finishedAt: s['Finished At'],
    clients: links.filter(function (l) { return l['Session ID'] === id; }).map(function (l) {
      const c = custs[l['Customer ID']] || {};
      return { id: l['Customer ID'], name: c['Full Name'] || l['Customer ID'], medical: String(c['Medical Notes'] || '').trim(), level: c['Level'] || '' };
    }),
    coaches: cLinks.filter(function (l) { return l['Session ID'] === id; }).map(function (l) {
      const c = coaches[l['Coach ID']] || {};
      return { id: l['Coach ID'], name: c['Full Name'] || l['Coach ID'] };
    })
  };
}

const STATUS_STAMPS = { 'Arrived': 'Arrived At', 'Started': 'Started At', 'Finished': 'Finished At' };
const STATUS_ORDER = ['Booked', 'Arrived', 'Started', 'Finished'];

/** Moves a session to a status and keeps the time stamps right (also when stepping back). */
function setStatus_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const L = layout_('Sessions', false);
  const row = findRow_(L, req.id);
  const rng = L.sh.getRange(row, L.c0, 1, L.w);
  const rules = rng.getDataValidations()[0];
  const status = req.status;
  checkValue_(rules[L.headers.indexOf('Status')], status, 'Status');
  const changes = { 'Status': status };
  const idx = STATUS_ORDER.indexOf(status);
  if (idx >= 0) {
    Object.keys(STATUS_STAMPS).forEach(function (st) {
      const col = STATUS_STAMPS[st], pos = STATUS_ORDER.indexOf(st);
      if (pos > idx) changes[col] = '';
      else if (pos === idx && pos > 0) changes[col] = nowStr_();
    });
  }
  Object.keys(changes).forEach(function (h) { writeCell_(L, row, h, changes[h]); });
  log_(user, 'status', 'Sessions', req.id, status);
  const day = String(rowsOf_(L).filter(function (r) { return r['Session ID'] === req.id; })[0]['Date']);
  const view = today_(user, { date: day }).sessions.filter(function (v) { return v.id === req.id; })[0];
  return { ok: true, session: view };
}
