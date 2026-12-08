/**
 * ============================================================
 *  BEYOND PORTAL API  -  VERSION v17  (Dec 9, 2026)
 *  To check which version is live, open the web app URL in a
 *  browser: it shows {"version":"v17"}. The portal menu shows it too.
 * ============================================================
 * Beyond Ski School Portal - API (Google Apps Script web app)
 * Rules: columns are found by header title only; every write is under a lock;
 * rows are never deleted; every drop-down value is checked before writing.
 * The front end calls this with fetch(POST, Content-Type text/plain, JSON body).
 */

const API_VERSION = 'v17';
const LOADER_CHECK_MINUTES = 1; // with the loader: how often it looks for a new version of this file

const CFG = {
  MASTER_ID: '1FyzcgFK5E8Dw-hZk4rCPyN75SiELlUJ6jJBi-5bnAdY',
  TEMPLATE_ID: '1Vosr3gJ9ts0TOulLBH99BD4NbkLR_lp_XpgbJQ0b2hQ', // season template; new seasons are copies of it
  TOKEN_DAYS: 60,
  TZ: 'Asia/Beirut',
  MAX_BAD_CODES: 10, // wrong codes allowed per 10 minutes, all users together
  CACHE_SECONDS: 120 // master tables (Users, Seasons) and season settings are kept in memory this long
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
  'Expense Categories': { book: 'config', prefix: 'EX', pad: 2, r: OC, w: ONLY_OWNER },
  'Lists': { book: 'config', readOnly: true, r: ALL, w: NOBODY },

  'Customers': { book: 'season', tab: 'Customers', prefix: 'CUS', r: OC, w: OC },
  'Guardians': { book: 'season', tab: 'Guardians', prefix: 'GRD', r: OC, w: OC },
  'Customer Guardians': { book: 'season', tab: 'Guardians', prefix: 'CGL', r: OC, w: OC },
  'Coaches': { book: 'season', tab: 'Coaches', prefix: 'COA', pad: 3, r: OC, w: ONLY_OWNER },
  'Sessions': { book: 'season', tab: 'Sessions', prefix: 'SES', r: OC, w: OC },
  'Session Clients': { book: 'season', tab: 'Session Links', prefix: 'SCL', r: OC, w: OC },
  'Session Coaches': { book: 'season', tab: 'Session Links', prefix: 'SCO', r: OC, w: OC },
  'Voided Payments': { book: 'season', tab: 'Voided', prefix: 'VOD', r: ONLY_OWNER, w: ONLY_OWNER },
  'Payments': { book: 'season', tab: 'Payments', prefix: 'PAY', r: OC, w: OC },
  'Booking Requests': { book: 'season', tab: 'Requests', prefix: 'REQ', r: OC, w: OC },
  'Cash Handovers': { book: 'season', tab: 'Cash & Expenses', prefix: 'HND', r: OC, w: OC },
  'Expenses': { book: 'season', tab: 'Cash & Expenses', prefix: 'EXP', r: ONLY_OWNER, w: ONLY_OWNER }, // the coordinator adds and voids his own through addExpense / voidExpense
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
  'Cash Handovers': ['Difference'],
  'Coach Ledger': ['Running Balance']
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
    case 'publicOptions': return publicOptions_();
    case 'requestBooking': return withLock_(function () { return requestBooking_(req); });
  }
  const user = auth_(req.token);
  switch (req.action) {
    case 'me': return { ok: true, version: API_VERSION, user: pubUser_(user), season: seasonInfo_() };
    case 'list': return list_(user, req);
    case 'today': return today_(user, req);
    case 'bookingData': return bookingData_(user, req);
    case 'createSession': return withLock_(function () { return createSession_(user, req); });
    case 'updateSession': return withLock_(function () { return updateSession_(user, req); });
    case 'sessionDetail': return sessionDetail_(user, req);
    case 'addPayment': return withLock_(function () { return addPayment_(user, req); });
    case 'voidPayment': return withLock_(function () { return voidPayment_(user, req); });
    case 'cashData': return cashData_(user);
    case 'moveCash': return withLock_(function () { return moveCash_(user, req); });
    case 'handover': return withLock_(function () { return handover_(user, req); });
    case 'setCoaches': return withLock_(function () { return setCoaches_(user, req); });
    case 'coachPayList': return coachPayList_(user);
    case 'payCoach': return withLock_(function () { return payCoach_(user, req); });
    case 'confirmHandover': return withLock_(function () { return confirmHandover_(user, req); });
    case 'customerDetail': return customerDetail_(user, req);
    case 'saveCustomer': return withLock_(function () { return saveCustomer_(user, req); });
    case 'saveGuardian': return withLock_(function () { return saveGuardian_(user, req); });
    case 'removeGuardian': return withLock_(function () { return removeGuardian_(user, req); });
    case 'setStage': return withLock_(function () { return setStage_(user, req); });
    case 'addComment': return withLock_(function () { return addComment_(user, req); });
    case 'addIncident': return withLock_(function () { return addIncident_(user, req); });
    case 'closeIncident': return withLock_(function () { return closeIncident_(user, req); });
    case 'coachesList': return coachesList_(user);
    case 'coachDetail': return coachDetail_(user, req);
    case 'saveCoach': return withLock_(function () { return saveCoach_(user, req); });
    case 'addLedger': return withLock_(function () { return addLedger_(user, req); });
    case 'usersList': return usersList_(user);
    case 'saveUser': return withLock_(function () { return saveUser_(user, req); });
    case 'createCoachLogins': return withLock_(function () { return createCoachLogins_(user); });
    case 'overview': return overview_(user);
    case 'expensesList': return expensesList_(user, req);
    case 'addExpense': return withLock_(function () { return addExpense_(user, req); });
    case 'voidExpense': return withLock_(function () { return voidExpense_(user, req); });
    case 'pl': return pl_(user);
    case 'seasonsList': return seasonsList_(user);
    case 'newSeason': return withLock_(function () { return newSeason_(user, req); });
    case 'coachDay': return coachDay_(user, req);
    case 'coachPay': return coachMyPay_(user);
    case 'goLive': return goLive_(user);
    case 'setActiveSeason': return withLock_(function () { return setActiveSeason_(user, req); });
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
  try {
    const res = fn();
    flushLog_();
    return res;
  } finally { LOGBUF.length = 0; lock.releaseLock(); }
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
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const users = records_('Users');
  const target = users.filter(function (u) { return u['User ID'] === req.userId; })[0];
  if (!target) throw new Error('User not found');
  if (user['Role'] !== OWNER && target['Role'] !== COACH) throw new Error('The coordinator can only give codes to coaches');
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

/* Speed: each tab is read once per request (one call for values, one for what is shown),
   then every table on it is sliced from memory. A write drops that tab so the next read is fresh. */
const TABS = {};
function tabKey_(sh) { return sh.getParent().getId() + '|' + sh.getName(); }
function tab_(sh) {
  const k = tabKey_(sh);
  if (!TABS[k]) {
    const r = sh.getDataRange();
    TABS[k] = { values: r.getValues(), shown: r.getDisplayValues() };
  }
  return TABS[k];
}
function dropTab_(sh) { delete TABS[tabKey_(sh)]; }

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
  const t = tab_(sh);
  if (t.values.length < 2) throw new Error('Missing table ' + key);
  const titles = t.values[0], hdr = t.values[1], lastCol = titles.length;
  const c0 = titles.indexOf(key);
  if (c0 < 0) throw new Error('Missing table ' + key);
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
  const t = tab_(L.sh), res = [];
  for (let i = 2; i < t.values.length; i++) {
    const vals = t.values[i], shown = t.shown[i];
    if (vals[L.c0 - 1] === '') continue;
    const o = { _row: i + 1 };
    for (let c = 0; c < L.w; c++) o[L.headers[c]] = ser_(vals[L.c0 - 1 + c], shown[L.c0 - 1 + c]);
    res.push(o);
  }
  return res;
}

/** Key column of a table, from memory: [{row, id}] for every row of the tab below the headers. */
function keysOf_(L) {
  const t = tab_(L.sh), out = [];
  for (let i = 2; i < t.values.length; i++) out.push({ row: i + 1, id: t.values[i][L.c0 - 1] });
  return out;
}

/* Master tables and season settings change rarely: keep them in the script cache. */
function cacheKey_(key) {
  const cfg = TABLES[key];
  if (cfg.book === 'master') return 'm|' + key;
  if (cfg.book === 'config') { const s = seasonRow_(); return 'c|' + (s ? s['Season Sheet ID'] : '-') + '|' + key; }
  return null;
}
function forget_(key) {
  const ck = cacheKey_(key);
  if (ck) CacheService.getScriptCache().remove(ck);
}

/** Internal read (no role checks). */
/* Rows typed straight into the sheet without an ID get the next one (ST-01, MP-01, COA-001…) the next time they are read. */
const AUTO_ID = ['Session Types', 'Starting Points', 'Levels & Stages', 'Expense Categories', 'Coaches'];
function fillIds_(L, cfg) {
  const t = tab_(L.sh), c = L.c0 - 1, todo = [];
  for (let i = 2; i < t.values.length; i++) {
    const row = t.values[i];
    if (String(row[c]).trim() !== '') continue;
    let any = false; for (let j = 1; j < L.w; j++) if (String(row[c + j]).trim() !== '') { any = true; break; }
    if (any) todo.push(i);
  }
  if (!todo.length) return;
  const lock = LockService.getScriptLock(); // another phone may be numbering the same rows
  if (!lock.tryLock(5000)) return;
  try {
    todo.forEach(function (i) {
      const id = nextId_(L, cfg);
      L.sh.getRange(i + 1, L.c0).setValue(id);
      t.values[i][c] = id; t.shown[i][c] = id;
      if (L.key === 'Coach ID') { // a coach typed into the sheet gets a login and code at the same time
        const nm = String(t.values[i][c + L.headers.indexOf('Full Name')] || '').trim();
        if (nm) try { addCoachLogin_({ 'Name': 'Portal (sheet entry)', 'Role': OWNER }, id, nm); } catch (e) { console.error('Login for ' + id + ': ' + e); }
      }
    });
  } finally { lock.releaseLock(); }
}

function records_(key) {
  const cfg = TABLES[key];
  const ck = (cfg.book === 'master' || cfg.book === 'config') ? cacheKey_(key) : null;
  if (ck) {
    const hit = CacheService.getScriptCache().get(ck);
    if (hit) return JSON.parse(hit);
  }
  let recs = [];
  try {
    const L0 = layout_(key, false);
    if (AUTO_ID.indexOf(key) >= 0) fillIds_(L0, cfg);
    recs = rowsOf_(L0);
  } catch (err) {
    if (cfg.book !== 'config') throw err; // no season sheet yet: fall back to the master defaults
  }
  if (cfg.book === 'config' && recs.length === 0) recs = rowsOf_(layout_(key, true));
  if (ck) {
    const txt = JSON.stringify(recs);
    if (txt.length < 90000) CacheService.getScriptCache().put(ck, txt, CFG.CACHE_SECONDS);
  }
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
  let max = 0;
  keysOf_(L).forEach(function (k) {
    const m = String(k.id).match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  const n = String(max + 1);
  const pad = cfg.pad || 5;
  return cfg.prefix + '-' + ('00000000' + n).slice(-Math.max(pad, n.length));
}

function firstFreeRow_(L) {
  const keys = keysOf_(L);
  let free = -1;
  for (let i = 0; i < keys.length; i++) if (keys[i].id === '') { free = keys[i].row; break; }
  if (free < 0) free = keys.length + 3;
  const max = L.sh.getMaxRows();
  if (free > max) L.sh.insertRowsAfter(max, 200);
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

/** Writes several cells of one row in a single call. Formulas inside the span are kept. */
function writeRow_(L, row, changes) {
  const idx = Object.keys(changes).map(function (h) {
    const i = L.headers.indexOf(h);
    if (i < 0) throw new Error('No column "' + h + '"');
    return i;
  });
  if (!idx.length) return;
  const a = Math.min.apply(null, idx), b = Math.max.apply(null, idx);
  const rng = L.sh.getRange(row, L.c0 + a, 1, b - a + 1);
  const f = rng.getFormulas()[0], v = rng.getValues()[0];
  const out = v.map(function (x, i) { return f[i] ? f[i] : x; });
  Object.keys(changes).forEach(function (h) {
    const i = L.headers.indexOf(h);
    if (/phone/i.test(h)) L.sh.getRange(row, L.c0 + i).setNumberFormat('@');
    let val = changes[h];
    if (val === null || val === undefined) val = '';
    // typed text that starts like a formula is stored as plain text
    if (typeof val === 'string' && /^[=+\-@]/.test(val) && !/phone/i.test(h) && !/^-?\d/.test(val.slice(1))) val = "'" + val;
    out[i - a] = val;
  });
  rng.setValues([out]);
  dropTab_(L.sh);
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
  const rec = insert_(L, key, data, user);
  forget_(key);
  return { ok: true, record: rec };
}

function createConfig_(user, req) {
  const key = req.table, cfg = TABLES[key];
  let L = layout_(key, false);
  if (rowsOf_(L).length === 0) throw new Error('This season has no ' + key + ' yet. Copy the defaults first.');
  const data = Object.assign({}, req.record || {});
  checkFields_(user, key, L, data, cfg.given);
  if (cfg.given) { if (!data[L.key]) throw new Error('Missing ' + L.key); }
  else data[L.key] = nextId_(L, cfg);
  const rec = insert_(L, key, data, user);
  forget_(key);
  return { ok: true, record: rec };
}

function insert_(L, key, data, user) {
  const row = firstFreeRow_(L);
  const rules = L.sh.getRange(row, L.c0, 1, L.w).getDataValidations()[0];
  Object.keys(data).forEach(function (h) { checkValue_(rules[L.headers.indexOf(h)], data[h], h); });
  writeRow_(L, row, data);
  log_(user, 'create', key, data[L.key], Object.keys(data).join(', '));
  return { _row: row, id: data[L.key] };
}

function update_(user, req) {
  const key = req.table;
  if (!canWrite_(user['Role'], key)) throw new Error('Not allowed');
  const L = layout_(key, false);
  const changes = Object.assign({}, req.changes || {});
  checkFields_(user, key, L, changes, false);
  const row = findRow_(L, req.id);
  const rules = L.sh.getRange(row, L.c0, 1, L.w).getDataValidations()[0];
  Object.keys(changes).forEach(function (h) { checkValue_(rules[L.headers.indexOf(h)], changes[h], h); });
  writeRow_(L, row, changes);
  forget_(key);
  log_(user, 'update', key, req.id, Object.keys(changes).join(', '));
  return { ok: true, id: req.id };
}

function findRow_(L, id) {
  const keys = keysOf_(L);
  for (let i = 0; i < keys.length; i++) if (String(keys[i].id) === String(id)) return keys[i].row;
  throw new Error('Record ' + id + ' not found');
}

/** Server-side write that may touch protected system columns (e.g. the access code). */
function writeInternal_(key, id, changes) {
  const L = layout_(key, false);
  Object.keys(changes).forEach(function (h) { if (L.headers.indexOf(h) < 0) throw new Error('No column "' + h + '"'); });
  writeRow_(L, findRow_(L, id), changes);
  forget_(key);
}

/** Activity log (season book). Entries are collected during the request and written in one go at the end. */
const LOGBUF = [];
function log_(user, action, key, id, details) {
  if (key === 'Activity Log' || TABLES[key].book === 'master') return;
  LOGBUF.push({ 'Timestamp': Utilities.formatDate(new Date(), CFG.TZ, 'yyyy-MM-dd HH:mm:ss'), 'User': user ? user['Name'] : 'system',
    'Action': action, 'Tab': key, 'Record ID': id, 'Details': details });
}
function flushLog_() {
  if (!LOGBUF.length) return;
  try {
    const L = layout_('Activity Log', false);
    const first = firstFreeRow_(L), n = LOGBUF.length;
    const last = first + n - 1;
    if (last > L.sh.getMaxRows()) L.sh.insertRowsAfter(L.sh.getMaxRows(), 200);
    for (let r = first + 1; r <= last; r++) prepareRow_(L, r);
    let num = 0;
    keysOf_(L).forEach(function (k) { const m = String(k.id).match(/(\d+)$/); if (m) num = Math.max(num, Number(m[1])); });
    const cfg = TABLES['Activity Log'];
    const rows = LOGBUF.map(function (e) {
      num++;
      e[L.key] = cfg.prefix + '-' + ('00000000' + num).slice(-Math.max(cfg.pad || 5, String(num).length));
      return L.headers.map(function (h) { return e[h] === undefined ? '' : e[h]; });
    });
    L.sh.getRange(first, L.c0, n, L.w).setValues(rows);
    dropTab_(L.sh);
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
  let newRequests = 0;
  if (role !== COACH) {
    try { newRequests = records_('Booking Requests').filter(function (r) { return r['Status'] === 'New'; }).length; } catch (err) {}
  }
  return { ok: true, version: API_VERSION, date: date, serverDate: todayStr_(), sessions: out, newRequests: newRequests };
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

/** Moves a session to a status and keeps the time stamps right (also when stepping back).
    Replies with the new status and stamps only (the portal already has the rest). */
function setStatus_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const L = layout_('Sessions', false);
  const row = findRow_(L, req.id);
  const rules = L.sh.getRange(row, L.c0, 1, L.w).getDataValidations()[0];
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
  const rec = Object.assign({}, rowsOf_(L).filter(function (r) { return r['Session ID'] === req.id; })[0] || {}, changes);
  writeRow_(L, row, changes);
  log_(user, 'status', 'Sessions', req.id, status);
  return { ok: true, session: { id: req.id, status: rec['Status'], arrivedAt: rec['Arrived At'], startedAt: rec['Started At'], finishedAt: rec['Finished At'] } };
}

/* ------------------------------------------------------------ New session */

function active_(r) { return !r['Status'] || r['Status'] === 'Active'; }

/** Everything the New session screen needs, in one call. */
function bookingData_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const guardians = byId_(records_('Guardians'), 'Guardian ID');
  const gl = records_('Customer Guardians').filter(active_);
  const types = records_('Session Types').filter(active_).map(function (t) {
    return { id: t['Type ID'], name: t['Type Name'], format: t['Format'], duration: t['Duration'],
      start: t['Default Start'], end: t['Default End'], price: Number(t['Default Price']) || 0, basis: t['Coach Pay Basis'] };
  });
  const pts = records_('Starting Points').filter(active_);
  const points = pts.map(function (p) {
    return { id: p['Starting Point ID'], name: p['Name'], parent: p['Parent Starting Point'] || '' };
  });
  const coaches = records_('Coaches').filter(active_).map(function (c) {
    return { id: c['Coach ID'], name: c['Full Name'] };
  });
  const customers = records_('Customers').filter(function (c) { return (req && req.all) || active_(c); }).map(function (c) {
    const gs = gl.filter(function (l) { return l['Customer ID'] === c['Customer ID']; }).map(function (l) {
      const g = guardians[l['Guardian ID']] || {};
      return { id: l['Guardian ID'], name: g['Full Name'] || '', phones: [g['Phone 1'], g['Phone 2'], g['Phone 3']].filter(String).map(String), primary: l['Is Primary'] === 'Yes', rel: l['Relationship'] || '' };
    });
    return { id: c['Customer ID'], name: c['Full Name'], level: c['Level'] || '', medical: String(c['Medical Notes'] || c['Allergies'] || c['Medical Conditions'] || '').trim(), phone: String(c['Own Phone'] || ''), guardians: gs,
      status: c['Status'] || 'Active', type: c['Client Type'] || (gs.length ? 'Child' : 'Adult'), ageGroup: c['Age Group'] || '', dob: String(c['Date of Birth'] || '').slice(0, 10) };
  });
  let leads = []; try { leads = records_('Lists').filter(function (x) { return active_(x) && x['List Name'] === 'Lead source'; }).sort(function (a, b) { return Number(a['Order']) - Number(b['Order']); }).map(function (x) { return x['Value']; }); } catch (e) {}
  return { ok: true, version: API_VERSION, types: types, points: points, coaches: coaches, customers: customers, leadSources: leads };
}

function hoursBetween_(a, b) {
  const m = function (t) { const x = String(t || '').match(/(\d{1,2}):(\d{2})/); return x ? Number(x[1]) * 60 + Number(x[2]) : null; };
  const s = m(a), e = m(b);
  return (s === null || e === null || e <= s) ? 0 : (e - s) / 60;
}

function checkBooking_(b) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) throw new Error('Pick a date');
  const type = records_('Session Types').filter(function (t) { return t['Type ID'] === b.typeId; })[0];
  if (!type) throw new Error('Pick a session type');
  if (!/^\d{1,2}:\d{2}$/.test(String(b.start || '')) || !/^\d{1,2}:\d{2}$/.test(String(b.end || ''))) throw new Error('Set the start and end time');
  if (hoursBetween_(b.start, b.end) <= 0) throw new Error('The end time must be after the start time');
  if (!(b.clients || []).length) throw new Error('Add at least one client');
  return type;
}

/** A client cannot be in two sessions that overlap in time (AM and PM on the same day is fine). */
const NOT_HAPPENING = ['Cancelled', 'No-show', 'Rescheduled'];
function checkClientClash_(b, exceptSid) {
  const ids = (b.clients || []).map(function (c) { return c.id; }).filter(String);
  if (!ids.length) return;
  const m = function (t) { const x = String(t || '').match(/(\d{1,2}):(\d{2})/); return x ? Number(x[1]) * 60 + Number(x[2]) : null; };
  const s0 = m(b.start), e0 = m(b.end);
  const same = {};
  records_('Sessions').forEach(function (r) {
    if (String(r['Date']).slice(0, 10) !== b.date || r['Session ID'] === exceptSid || NOT_HAPPENING.indexOf(r['Status']) >= 0) return;
    const s1 = m(r['Start Time']), e1 = m(r['End Time']);
    if (s1 === null || e1 === null || !(s0 < e1 && e0 > s1)) return;
    same[r['Session ID']] = r['Start Time'] + '–' + r['End Time'];
  });
  if (!Object.keys(same).length) return;
  const custs = byId_(records_('Customers'), 'Customer ID');
  records_('Session Clients').forEach(function (l) {
    if (l['Status'] === 'Removed' || !same[l['Session ID']] || ids.indexOf(l['Customer ID']) < 0) return;
    throw new Error(((custs[l['Customer ID']] || {})['Full Name'] || l['Customer ID']) + ' already has a session at ' + same[l['Session ID']] + ' that day.');
  });
}

/** Existing clients are checked; new ones are created (with a parent when a parent name is given). Returns [{id, guardian}]. */
function ensureClients_(user, clients, now) {
  const custs = byId_(records_('Customers'), 'Customer ID');
  const made = [];
  return clients.map(function (c, idx) {
    const out = (function () {
    if (c.id) {
      if (!custs[c.id]) throw new Error('Client ' + c.id + ' not found');
      return { id: c.id, guardian: c.guardianId || '' };
    }
    const n = c.new || {};
    const name = String(n.name || '').trim();
    if (!name) throw new Error('New client: type the name');
    // "Same parent as": an existing parent, or the parent of a new client earlier in this booking
    let sameG = n.guardianId || '';
    if (!sameG && n.sameAs !== undefined && n.sameAs !== null && n.sameAs !== '' && made[Number(n.sameAs)]) sameG = made[Number(n.sameAs)].guardian;
    const phone = String(n.phone || '').trim(), parent = String(n.parentName || '').trim();
    if (!sameG && !phone) throw new Error('New client: type a phone number');
    const cL = layout_('Customers', false);
    const cust = { 'Full Name': name, 'Status': 'Active', 'Created At': now };
    if (n.level) cust['Level'] = n.level;
    if (n.medical) cust['Medical Notes'] = String(n.medical).trim();
    if (n.language) cust['Language'] = n.language;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(n.dob || ''))) cust['Date of Birth'] = n.dob;
    if (n.notes) cust['Notes'] = String(n.notes).trim();
    if (n.source) cust['Lead Source'] = n.source;
    if (!parent && !sameG) cust['Own Phone'] = phone;
    cust[cL.key] = nextId_(cL, TABLES['Customers']);
    insert_(cL, 'Customers', cust, user);
    let gid = '';
    if (sameG) { // linked to the same parent: no new parent record
      gid = sameG;
      const lL0 = layout_('Customer Guardians', false);
      const link0 = { 'Customer ID': cust[cL.key], 'Guardian ID': gid, 'Is Primary': 'Yes', 'Status': 'Active' };
      if (n.relationship) link0['Relationship'] = n.relationship;
      link0[lL0.key] = nextId_(lL0, TABLES['Customer Guardians']);
      insert_(lL0, 'Customer Guardians', link0, user);
    } else if (parent) {
      const gL = layout_('Guardians', false);
      const g = { 'Full Name': parent, 'Phone 1': phone, 'Phone 1 Label': 'Mobile', 'Phone 1 WhatsApp': 'Yes', 'Status': 'Active' };
      g[gL.key] = nextId_(gL, TABLES['Guardians']);
      insert_(gL, 'Guardians', g, user);
      gid = g[gL.key];
      const lL = layout_('Customer Guardians', false);
      const link = { 'Customer ID': cust[cL.key], 'Guardian ID': gid, 'Is Primary': 'Yes', 'Status': 'Active' };
      if (n.relationship) link['Relationship'] = n.relationship;
      link[lL.key] = nextId_(lL, TABLES['Customer Guardians']);
      insert_(lL, 'Customer Guardians', link, user);
    }
    return { id: cust[cL.key], guardian: gid };
    })();
    made[idx] = out;
    return out;
  });
}

function addClientLink_(user, sid, c) {
  let g = c.guardian;
  if (!g) {
    const mine = records_('Customer Guardians').filter(active_).filter(function (l) { return l['Customer ID'] === c.id; });
    const prim = mine.filter(function (l) { return l['Is Primary'] === 'Yes'; })[0] || mine[0];
    g = prim ? prim['Guardian ID'] : '';
  }
  const L = layout_('Session Clients', false);
  const rec = { 'Session ID': sid, 'Customer ID': c.id, 'Status': 'Active' };
  if (g) rec['Responsible Guardian ID'] = g;
  rec[L.key] = nextId_(L, TABLES['Session Clients']);
  insert_(L, 'Session Clients', rec, user);
}

/** Coach pay for a session, from the coach's own rate or the grade default. */
function coachPay_(coach, basis, hours) {
  const gr = byId_(records_('Grades'), 'Grade')[coach['Grade']] || {};
  const pick = function (h) { const v = coach[h] !== '' && coach[h] !== undefined ? coach[h] : gr[h]; return v === '' || v === undefined ? '' : Number(v); };
  if (basis === 'Full') return pick('Full Day Pay');
  if (basis === 'Half') return pick('Half Day Pay');
  if (basis === 'Hour') { const h1 = pick('One Hour Pay'); return h1 === '' ? '' : Math.round(h1 * hours * 100) / 100; }
  return '';
}

function addCoachLink_(user, sid, cid, type, hours) {
  const c = byId_(records_('Coaches'), 'Coach ID')[cid];
  if (!c) throw new Error('Coach ' + cid + ' not found');
  const basis = type['Coach Pay Basis'] || '';
  const pay = coachPay_(c, basis, hours);
  const L = layout_('Session Coaches', false);
  const rec = { 'Session ID': sid, 'Coach ID': cid, 'Pay Locked': 'No', 'Status': 'Active' };
  if (basis) rec['Pay Basis'] = basis;
  if (pay !== '') rec['Coach Pay'] = pay;
  rec[L.key] = nextId_(L, TABLES['Session Coaches']);
  insert_(L, 'Session Coaches', rec, user);
}

function sessionFields_(b, user) {
  const f = { 'Date': b.date, 'Session Type ID': b.typeId, 'Start Time': b.start, 'End Time': b.end,
    'Starting Point ID': b.pointId || '', 'Booking Source': b.source || '', 'Transport Needed': b.transport ? 'Yes' : 'No', 'Notes': String(b.notes || '').trim() };
  f['Price'] = (b.price === '' || b.price === null || b.price === undefined) ? '' : (Number(b.price) || 0);
  return f;
}

/** Creates a session with its clients (new ones too) and coaches, all in one call. */
function createSession_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const b = req.booking || {};
  const type = checkBooking_(b);
  checkClientClash_(b, '');
  const now = nowStr_();
  const ids = ensureClients_(user, b.clients, now);
  const sL = layout_('Sessions', false);
  const ses = sessionFields_(b, user);
  Object.keys(ses).forEach(function (k) { if (ses[k] === '') delete ses[k]; });
  ses['Status'] = 'Booked'; ses['Booked By'] = user['Name']; ses['Created At'] = now;
  ses[sL.key] = nextId_(sL, TABLES['Sessions']);
  insert_(sL, 'Sessions', ses, user);
  const sid = ses[sL.key];
  ids.forEach(function (c) { addClientLink_(user, sid, c); });
  const hours = hoursBetween_(b.start, b.end);
  (b.coaches || []).forEach(function (cid) { addCoachLink_(user, sid, cid, type, hours); });

  if (b.requestId) { // a website request that became this session
    try {
      const rL = layout_('Booking Requests', false);
      writeRow_(rL, findRow_(rL, b.requestId), { 'Status': 'Booked', 'Session ID': sid, 'Handled By': user['Name'], 'Handled At': now });
      log_(user, 'update', 'Booking Requests', b.requestId, 'Booked as ' + sid);
    } catch (err) { console.error('request link failed: ' + err); }
  }
  return { ok: true, id: sid, date: b.date, newClients: ids.map(function (x) { return x.id; }) };
}

/** Changes a session: details, clients and coaches. Removed links are marked "Removed", never deleted. */
function updateSession_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const b = req.booking || {}, sid = req.id;
  const type = checkBooking_(b);
  checkClientClash_(b, sid);
  const sL = layout_('Sessions', false);
  const row = findRow_(sL, sid);
  const now = nowStr_();
  const ids = ensureClients_(user, b.clients, now);
  const changes = sessionFields_(b, user);
  const rules = sL.sh.getRange(row, sL.c0, 1, sL.w).getDataValidations()[0];
  Object.keys(changes).forEach(function (h) { if (sL.headers.indexOf(h) < 0) delete changes[h]; else checkValue_(rules[sL.headers.indexOf(h)], changes[h], h); });
  writeRow_(sL, row, changes);
  log_(user, 'update', 'Sessions', sid, Object.keys(changes).join(', '));

  const clL = layout_('Session Clients', false);
  const have = rowsOf_(clL).filter(function (l) { return l['Session ID'] === sid && l['Status'] !== 'Removed'; });
  const want = ids.map(function (c) { return c.id; });
  have.forEach(function (l) {
    if (want.indexOf(l['Customer ID']) < 0) { writeRow_(clL, l._row, { 'Status': 'Removed' }); log_(user, 'update', 'Session Clients', l['Link ID'], 'Removed'); }
  });
  const haveIds = have.map(function (l) { return l['Customer ID']; });
  ids.forEach(function (c) { if (haveIds.indexOf(c.id) < 0) addClientLink_(user, sid, c); });

  const coL = layout_('Session Coaches', false);
  const haveC = rowsOf_(coL).filter(function (l) { return l['Session ID'] === sid && l['Status'] !== 'Removed'; });
  const wantC = b.coaches || [];
  haveC.forEach(function (l) {
    if (wantC.indexOf(l['Coach ID']) < 0) { writeRow_(coL, l._row, { 'Status': 'Removed' }); log_(user, 'update', 'Session Coaches', l['Link ID'], 'Removed'); }
  });
  const haveCIds = haveC.map(function (l) { return l['Coach ID']; });
  const hours = hoursBetween_(b.start, b.end);
  wantC.forEach(function (cid) { if (haveCIds.indexOf(cid) < 0) addCoachLink_(user, sid, cid, type, hours); });
  return { ok: true, id: sid, date: b.date };
}

/** Changes only the coaches of a session (Planner and the session screen). Removed links are marked "Removed". */
function setCoaches_(user, req) {
  onlyOC_(user);
  const sid = req.id, want = (req.coaches || []).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
  const s = records_('Sessions').filter(function (r) { return r['Session ID'] === sid; })[0];
  if (!s) throw new Error('Session not found');
  const type = records_('Session Types').filter(function (t) { return t['Type ID'] === s['Session Type ID']; })[0] || {};
  const coL = layout_('Session Coaches', false);
  const have = rowsOf_(coL).filter(function (l) { return l['Session ID'] === sid && l['Status'] !== 'Removed'; });
  have.forEach(function (l) {
    if (want.indexOf(l['Coach ID']) < 0) { writeRow_(coL, l._row, { 'Status': 'Removed' }); log_(user, 'update', 'Session Coaches', l['Link ID'], 'Removed'); }
  });
  const haveIds = have.map(function (l) { return l['Coach ID']; });
  const hours = hoursBetween_(s['Start Time'], s['End Time']);
  want.forEach(function (cid) { if (haveIds.indexOf(cid) < 0) addCoachLink_(user, sid, cid, type, hours); });
  const coaches = byId_(records_('Coaches'), 'Coach ID');
  return { ok: true, id: sid, coaches: want.map(function (cid) { const c = coaches[cid] || {}; return { id: cid, name: c['Full Name'] || cid, phone: String(c['Phone'] || '') }; }) };
}

/* ------------------------------------------------------------ Session details and payments */

function money_(v) { const n = Number(v); return isNaN(n) ? 0 : Math.round(n * 100) / 100; }

function sessionMoney_(sid, price) {
  const pays = records_('Payments').filter(function (p) { return p['Session ID'] === sid; });
  const paid = pays.filter(function (p) { return p['Status'] === 'Recorded'; }).reduce(function (a, p) { return a + money_(p['Amount']); }, 0);
  const pr = price === '' || price === undefined ? null : money_(price);
  const bal = pr === null ? null : Math.round((pr - paid) * 100) / 100;
  return {
    price: pr, paid: Math.round(paid * 100) / 100, balance: bal,
    payStatus: paid <= 0 ? 'Unpaid' : (pr !== null && paid >= pr ? 'Paid' : 'Partial'),
    payments: pays.map(function (p) {
      return { id: p['Payment ID'], at: p['Date and Time'], amount: money_(p['Amount']), method: p['Method'], paidBy: p['Paid By'], receivedBy: p['Received By'],
        cash: p['Cash Location'], cashNote: p['Cash Location Note'] || '', handover: p['Handover ID'] || '', notes: p['Notes'] || '', status: p['Status'] };
    })
  };
}

/** Price, payments, and who to call for a session (coordinator and owner only). */
function sessionDetail_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const sid = req.id;
  const s = records_('Sessions').filter(function (r) { return r['Session ID'] === sid; })[0];
  if (!s) throw new Error('Session not found');
  const guardians = byId_(records_('Guardians'), 'Guardian ID');
  const gl = records_('Customer Guardians').filter(active_);
  const custs = byId_(records_('Customers'), 'Customer ID');
  const coaches = byId_(records_('Coaches'), 'Coach ID');
  const clients = records_('Session Clients').filter(function (l) { return l['Session ID'] === sid && l['Status'] !== 'Removed'; }).map(function (l) {
    const c = custs[l['Customer ID']] || {};
    const gs = gl.filter(function (x) { return x['Customer ID'] === l['Customer ID']; }).map(function (x) {
      const g = guardians[x['Guardian ID']] || {};
      return { id: x['Guardian ID'], name: g['Full Name'] || '', rel: x['Relationship'] || '', phone: String(g['Phone 1'] || ''), primary: x['Is Primary'] === 'Yes', responsible: x['Guardian ID'] === l['Responsible Guardian ID'] };
    });
    return { id: l['Customer ID'], name: c['Full Name'] || '', ownPhone: String(c['Own Phone'] || ''), guardians: gs };
  });
  const coachList = records_('Session Coaches').filter(function (l) { return l['Session ID'] === sid && l['Status'] !== 'Removed'; }).map(function (l) {
    const c = coaches[l['Coach ID']] || {};
    return { id: l['Coach ID'], name: c['Full Name'] || '', phone: String(c['Phone'] || '') };
  });
  return { ok: true, id: sid, booking: { date: s['Date'], typeId: s['Session Type ID'], start: s['Start Time'], end: s['End Time'], pointId: s['Starting Point ID'] || '',
      price: s['Price'] === '' ? '' : money_(s['Price']), source: s['Booking Source'] || '', transport: s['Transport Needed'] === 'Yes', notes: s['Notes'] || '' },
    clients: clients, coaches: coachList, money: sessionMoney_(sid, s['Price']) };
}

const CASH_PLACES = { 'Coach': 'With coach', 'Coordinator': 'With coordinator', 'Owner': 'With owner' };

function addPayment_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const p = req.payment || {};
  const s = records_('Sessions').filter(function (r) { return r['Session ID'] === p.sessionId; })[0];
  if (!s) throw new Error('Session not found');
  const amount = money_(p.amount);
  if (!(amount > 0)) throw new Error('Type the amount');
  const method = String(p.method || '');
  const receivedBy = String(p.receivedBy || 'Coordinator');
  let place = method === 'Cash' ? (p.cashLocation || CASH_PLACES[receivedBy] || 'With coordinator') : 'Not cash';
  if (place === 'Other' && !String(p.cashNote || '').trim()) throw new Error('Type where the cash is');
  const L = layout_('Payments', false);
  const rec = { 'Session ID': p.sessionId, 'Date and Time': nowStr_(), 'Amount': amount, 'Method': method, 'Paid By': String(p.paidBy || '').trim(),
    'Received By': receivedBy, 'Cash Location': place, 'Status': 'Recorded' };
  if (place === 'Other') rec['Cash Location Note'] = String(p.cashNote).trim();
  if (place === 'With coordinator' && receivedBy === 'Coordinator') rec['Handed To Coordinator At'] = nowStr_();
  if (p.notes) rec['Notes'] = String(p.notes).trim();
  if (L.headers.indexOf('Cash Location Note') < 0) delete rec['Cash Location Note'];
  rec[L.key] = nextId_(L, TABLES['Payments']);
  insert_(L, 'Payments', rec, user);
  return { ok: true, id: rec[L.key], money: sessionMoney_(p.sessionId, s['Price']) };
}

function voidPayment_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const L = layout_('Payments', false);
  const pay = rowsOf_(L).filter(function (r) { return r['Payment ID'] === req.id; })[0];
  if (!pay) throw new Error('Payment not found');
  if (pay['Handover ID'] && user['Role'] !== OWNER) throw new Error('This cash was already handed to the owner. Ask the owner.');
  const reason = String(req.reason || '').trim();
  if (!reason) throw new Error('Write why you are voiding this payment');
  writeRow_(L, pay._row, { 'Status': 'Voided' });
  const s = records_('Sessions').filter(function (r) { return r['Session ID'] === pay['Session ID']; })[0] || {};
  // Every detail, for the Activity Log and the Voided tab
  const custs = byId_(records_('Customers'), 'Customer ID'), coaches = byId_(records_('Coaches'), 'Coach ID'), types = byId_(records_('Session Types'), 'Type ID');
  const clients = records_('Session Clients').filter(function (l) { return l['Session ID'] === pay['Session ID'] && l['Status'] !== 'Removed'; }).map(function (l) { return (custs[l['Customer ID']] || {})['Full Name'] || l['Customer ID']; }).join(', ');
  const cos = records_('Session Coaches').filter(function (l) { return l['Session ID'] === pay['Session ID'] && l['Status'] !== 'Removed'; }).map(function (l) { return (coaches[l['Coach ID']] || {})['Full Name'] || l['Coach ID']; }).join(', ');
  const v = { 'Voided At': nowStr_(), 'Voided By': user['Name'], 'Reason': reason, 'Payment ID': req.id, 'Session ID': pay['Session ID'], 'Session Date': String(s['Date'] || '').slice(0, 10),
    'Session Type': (types[s['Session Type ID']] || {})['Type Name'] || '', 'Clients': clients, 'Coaches': cos, 'Amount': money_(pay['Amount']), 'Method': pay['Method'] || '',
    'Cash Location': pay['Cash Location'] || '', 'Paid By': pay['Paid By'] || '', 'Received By': pay['Received By'] || '', 'Paid At': pay['Date and Time'] || '' };
  log_(user, 'update', 'Payments', req.id, 'Voided ' + v['Amount'] + ' ' + v['Method'] + ' · session ' + v['Session ID'] + ' (' + v['Session Date'] + ', ' + v['Session Type'] + ') · clients: ' + (clients || '—') +
    ' · coach: ' + (cos || '—') + ' · paid by ' + (v['Paid By'] || '—') + ', received by ' + (v['Received By'] || '—') + (v['Cash Location'] ? ', cash ' + v['Cash Location'] : '') + ' · reason: ' + reason);
  try { // seasons made before the Voided tab existed simply skip this
    const vL = layout_('Voided Payments', false);
    Object.keys(v).forEach(function (k) { if (vL.headers.indexOf(k) < 0) delete v[k]; });
    v[vL.key] = nextId_(vL, TABLES['Voided Payments']);
    insert_(vL, 'Voided Payments', v, Object.assign({}, user, { 'Role': OWNER }));
  } catch (e) { console.error('Voided tab: ' + e); }
  return { ok: true, money: sessionMoney_(pay['Session ID'], s['Price']) };
}

/* ------------------------------------------------------------ Cash */

/* The coordinator's cash drawer: a running balance.
   In  = cash payments that reached the coordinator (still with him, or already part of a handover).
   Out = cash he spent (expenses and coach pay paid in cash) and cash handed to the owner.
   What he does not hand over carries to the next day. */
function handedOf_(h) { return h['Handed Amount'] !== undefined && h['Handed Amount'] !== '' ? money_(h['Handed Amount']) : money_(h['Counted Cash']); }
function drawer_() {
  const today = todayStr_(), r2 = function (n) { return Math.round(n * 100) / 100; };
  const coords = records_('Users').filter(function (u) { return u['Role'] === COORD; }).map(function (u) { return u['Name']; });
  const pays = records_('Payments').filter(function (p) {
    return p['Status'] === 'Recorded' && p['Method'] === 'Cash' && (p['Handover ID'] || p['Cash Location'] === 'With coordinator');
  });
  const dayOf = function (p) { return String(p['Handed To Coordinator At'] || p['Date and Time'] || '').slice(0, 10); };
  const spent = [], cats = byId_(records_('Expense Categories'), 'Category ID');
  records_('Expenses').forEach(function (e) {
    if (e['Status'] === 'Voided' || e['Payment Method'] !== 'Cash' || coords.indexOf(e['Entered By']) < 0) return;
    spent.push({ id: e['Expense ID'], date: String(e['Date']).slice(0, 10), what: [(cats[e['Category ID']] || {})['Category Name'] || e['Category ID'], e['Description']].filter(String).join(' · '), to: e['Paid To'] || '', amount: money_(e['Amount']) });
  });
  const cname = byId_(records_('Coaches'), 'Coach ID');
  records_('Coach Ledger').forEach(function (l) {
    if (l['Entry Type'] !== 'Payout' || l['Status'] === 'Voided') return;
    const m = String(l['Description'] || '').match(/^Paid by (.+?) · Cash/);
    if (!m || coords.indexOf(m[1]) < 0) return;
    spent.push({ id: l['Entry ID'], date: String(l['Date']).slice(0, 10), what: 'Coach pay', to: (cname[l['Coach ID']] || {})['Full Name'] || '', amount: money_(l['Debit']) });
  });
  const hands = records_('Cash Handovers').filter(function (h) { return h['Status'] !== 'Voided'; });
  const sum = function (a, f) { return r2(a.reduce(function (t, x) { return t + f(x); }, 0)); };
  const tIn = sum(pays, function (p) { return money_(p['Amount']); }), tOut = sum(spent, function (x) { return x.amount; }), tHand = sum(hands, handedOf_);
  const balance = r2(tIn - tOut - tHand);
  const inToday = pays.filter(function (p) { return dayOf(p) === today; }), spentToday = spent.filter(function (x) { return x.date === today; }),
    handToday = hands.filter(function (h) { return String(h['Date']).slice(0, 10) === today; });
  const collected = sum(inToday, function (p) { return money_(p['Amount']); }), spentT = sum(spentToday, function (x) { return x.amount; }), handedT = sum(handToday, handedOf_);
  return { balance: balance, carried: r2(balance - collected + spentT + handedT), collected: collected, spent: spentT, handed: handedT,
    spentItems: spentToday, collectedIds: inToday.map(function (p) { return p['Payment ID']; }) };
}

/** Cash not yet with the owner (the coordinator's drawer, with coaches, elsewhere), and the handovers. */
function cashData_(user) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const sessions = byId_(records_('Sessions'), 'Session ID');
  const custs = byId_(records_('Customers'), 'Customer ID');
  const coaches = byId_(records_('Coaches'), 'Coach ID');
  const cl = records_('Session Clients').filter(function (l) { return l['Status'] !== 'Removed'; });
  const co = records_('Session Coaches').filter(function (l) { return l['Status'] !== 'Removed'; });
  const D = drawer_();
  const cash = records_('Payments').filter(function (p) {
    if (p['Status'] !== 'Recorded' || p['Method'] !== 'Cash' || p['Handover ID'] || p['Cash Location'] === 'With owner') return false;
    return p['Cash Location'] !== 'With coordinator' || D.collectedIds.indexOf(p['Payment ID']) >= 0; // the drawer shows only today's collections one by one
  }).map(function (p) {
    const s = sessions[p['Session ID']] || {};
    return { id: p['Payment ID'], sessionId: p['Session ID'], date: s['Date'] || '', at: p['Date and Time'], amount: money_(p['Amount']), paidBy: p['Paid By'] || '',
      receivedBy: p['Received By'], place: p['Cash Location'], note: p['Cash Location Note'] || '',
      clients: cl.filter(function (l) { return l['Session ID'] === p['Session ID']; }).map(function (l) { return (custs[l['Customer ID']] || {})['Full Name'] || ''; }),
      coaches: co.filter(function (l) { return l['Session ID'] === p['Session ID']; }).map(function (l) { return (coaches[l['Coach ID']] || {})['Full Name'] || ''; }) };
  });
  const hand = records_('Cash Handovers').map(function (h) {
    return { id: h['Handover ID'], date: h['Date'], expected: money_(h['Expected Cash']), counted: h['Counted Cash'] === '' ? null : money_(h['Counted Cash']), handed: handedOf_(h), by: h['Counted By'] || '',
      receivedBy: h['Received By'] || '', confirmed: h['Owner Confirmed Amount'] === '' ? null : money_(h['Owner Confirmed Amount']), confirmedAt: h['Confirmed At'] || '', status: h['Status'], notes: h['Notes'] || '' };
  }).reverse().slice(0, 20);
  delete D.collectedIds;
  return { ok: true, cash: cash, handovers: hand, drawer: D };
}

/** Cash moved, e.g. a coach gave it to the coordinator or to the owner. */
function moveCash_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const L = layout_('Payments', false);
  const pay = rowsOf_(L).filter(function (r) { return r['Payment ID'] === req.id; })[0];
  if (!pay) throw new Error('Payment not found');
  if (pay['Handover ID']) throw new Error('Already handed to the owner');
  const place = String(req.place || '');
  if (['With coach', 'With coordinator', 'With owner', 'Other'].indexOf(place) < 0) throw new Error('Pick where the cash is');
  const ch = { 'Cash Location': place };
  if (L.headers.indexOf('Cash Location Note') >= 0) ch['Cash Location Note'] = place === 'Other' ? String(req.note || '').trim() : '';
  if (place === 'Other' && !ch['Cash Location Note']) throw new Error('Type where the cash is');
  if (place === 'With coordinator') ch['Handed To Coordinator At'] = nowStr_();
  writeRow_(L, pay._row, ch);
  log_(user, 'update', 'Payments', req.id, 'Cash: ' + place);
  return { ok: true };
}

/** Cash from the coordinator's drawer to the owner: the full balance or a typed amount.
    From the coordinator's phone it waits for the owner to confirm; from the owner's phone it is confirmed at once. */
function handover_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const D = drawer_();
  const amt = req.full ? D.balance : money_(req.amount);
  if (!(amt > 0)) throw new Error(req.full ? 'The drawer is empty' : 'Type the amount handed over');
  const own = user['Role'] === OWNER;
  const hL = layout_('Cash Handovers', false);
  const has = function (h) { return hL.headers.indexOf(h) >= 0; };
  const rec = { 'Date': todayStr_(), 'Expected Cash': D.balance, 'Counted By': own ? 'Coordinator (owner entered)' : user['Name'], 'Status': own ? 'Closed' : 'Counted' };
  if (has('Handed Amount')) { rec['Handed Amount'] = amt; if (req.counted !== '' && req.counted !== undefined && req.counted !== null) rec['Counted Cash'] = money_(req.counted); }
  else rec['Counted Cash'] = amt;
  if (own) { rec['Owner Confirmed Amount'] = amt; rec['Confirmed At'] = nowStr_(); rec['Received By'] = user['Name']; }
  if (req.notes) rec['Notes'] = String(req.notes).trim();
  rec[hL.key] = nextId_(hL, TABLES['Cash Handovers']);
  insert_(hL, 'Cash Handovers', rec, user);
  const left = Math.round((D.balance - amt) * 100) / 100;
  if (left <= 0.004) { // drawer emptied: the payments it held now belong to this handover
    const pL = layout_('Payments', false);
    rowsOf_(pL).forEach(function (p) {
      if (p['Status'] === 'Recorded' && p['Method'] === 'Cash' && !p['Handover ID'] && p['Cash Location'] === 'With coordinator') writeRow_(pL, p._row, { 'Handover ID': rec[hL.key], 'Cash Location': 'With owner' });
    });
  }
  log_(user, 'update', 'Cash Handovers', rec[hL.key], 'Handed ' + amt + ', left ' + left);
  return { ok: true, id: rec[hL.key], handed: amt, left: left };
}

/** The owner confirms the cash received from a handover. */
function confirmHandover_(user, req) {
  if (user['Role'] !== OWNER) throw new Error('Only the owner can confirm');
  const L = layout_('Cash Handovers', false);
  const h = rowsOf_(L).filter(function (r) { return r['Handover ID'] === req.id; })[0];
  if (!h) throw new Error('Handover not found');
  const amt = money_(req.amount);
  writeRow_(L, h._row, { 'Owner Confirmed Amount': amt, 'Confirmed At': nowStr_(), 'Received By': user['Name'], 'Status': 'Closed' });
  log_(user, 'update', 'Cash Handovers', req.id, 'Confirmed ' + amt);
  return { ok: true };
}

/* ------------------------------------------------------------ Customers */

const CUST_FIELDS = ['Full Name', 'Client Type', 'Date of Birth', 'Sport', 'Language', 'Level', 'Current Stage ID', 'Preferred Coach ID', 'Photo Consent', 'Own Phone',
  'Lead Source', 'Notes', 'Status', 'Medical Notes', 'Blood Type', 'Allergies', 'Medical Conditions', 'Medications', 'Emergency Contact Name', 'Emergency Contact Phone'];

function onlyOC_(user) { if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed'); }
/* After the own-client check, a coach writes these entries with coordinator rights (their name is kept on the record). */
function asWriter_(user) { return user['Role'] === COACH ? Object.assign({}, user, { 'Role': COORD }) : user; }
/* Coordinator and owner always; a coach only for clients in one of their own sessions. */
function ocOrOwnClient_(user, customerId) {
  if (OC.indexOf(user['Role']) >= 0) return;
  if (user['Role'] !== COACH || !user['Coach ID']) throw new Error('Not allowed');
  const mine = {};
  records_('Session Coaches').forEach(function (l) { if (l['Coach ID'] === user['Coach ID'] && l['Status'] !== 'Removed') mine[l['Session ID']] = true; });
  const ok = records_('Session Clients').some(function (l) { return mine[l['Session ID']] && l['Customer ID'] === customerId && l['Status'] !== 'Removed'; });
  if (!ok) throw new Error('This client is not in one of your sessions');
}
function pick_(obj, keys, L) {
  const o = {};
  keys.forEach(function (k) { if (obj[k] !== undefined && (!L || L.headers.indexOf(k) >= 0)) o[k] = Array.isArray(obj[k]) ? obj[k].join(', ') : obj[k]; });
  return o;
}
function stages_() {
  return records_('Levels & Stages').filter(active_).map(function (g) {
    return { id: g['Stage ID'], name: g['Stage Name'], level: g['Level'], order: Number(g['Stage Order']) || 0 };
  }).sort(function (a, b) { return a.order - b.order; });
}

/** Everything on a client's page in one call. */
function customerDetail_(user, req) {
  onlyOC_(user);
  const id = req.id;
  const c = records_('Customers').filter(function (r) { return r['Customer ID'] === id; })[0];
  if (!c) throw new Error('Client not found');
  const out = {};
  CUST_FIELDS.concat(['Customer ID', 'Age Group', 'Created At', 'Visits', 'Total Hours', 'First Visit', 'Last Visit', 'Total Billed', 'Total Paid', 'Unpaid']).forEach(function (k) { if (c[k] !== undefined) out[k] = c[k]; });
  const guardians = byId_(records_('Guardians'), 'Guardian ID');
  const parents = records_('Customer Guardians').filter(function (l) { return l['Customer ID'] === id && active_(l); }).map(function (l) {
    const g = guardians[l['Guardian ID']] || {};
    return { linkId: l['Link ID'], id: l['Guardian ID'], name: g['Full Name'] || '', rel: l['Relationship'] || '', primary: l['Is Primary'] === 'Yes',
      phones: [1, 2, 3].map(function (n) { return { phone: String(g['Phone ' + n] || ''), label: g['Phone ' + n + ' Label'] || '', wa: g['Phone ' + n + ' WhatsApp'] === 'Yes' }; }).filter(function (p) { return p.phone; }),
      email: g['Email'] || '' };
  });
  const sessions = byId_(records_('Sessions'), 'Session ID');
  const types = byId_(records_('Session Types'), 'Type ID');
  const coaches = byId_(records_('Coaches'), 'Coach ID');
  const co = records_('Session Coaches').filter(function (l) { return l['Status'] !== 'Removed'; });
  const hist = records_('Session Clients').filter(function (l) { return l['Customer ID'] === id && l['Status'] !== 'Removed'; }).map(function (l) {
    const s = sessions[l['Session ID']] || {};
    return { id: l['Session ID'], date: s['Date'] || '', type: (types[s['Session Type ID']] || {})['Type Name'] || '', start: s['Start Time'] || '', end: s['End Time'] || '',
      status: s['Status'] || '', payStatus: s['Payment Status'] || '', price: s['Price'] === '' ? null : money_(s['Price']),
      coaches: co.filter(function (x) { return x['Session ID'] === l['Session ID']; }).map(function (x) { return (coaches[x['Coach ID']] || {})['Full Name'] || x['Coach ID']; }) };
  }).sort(function (a, b) { return String(b.date + b.start).localeCompare(String(a.date + a.start)); });
  const done = hist.filter(function (h) { return h.status === 'Finished'; });
  const totals = { sessions: hist.filter(function (h) { return NOT_HAPPENING.indexOf(h.status) < 0; }).length, finished: done.length,
    hours: Math.round(done.reduce(function (a, h) { return a + hoursBetween_(h.start, h.end); }, 0) * 10) / 10,
    unpaid: hist.filter(function (h) { return h.status === 'Finished' && h.payStatus !== 'Paid'; }).length };
  const coachName = function (cid) { return (coaches[cid] || {})['Full Name'] || ''; };
  const comments = records_('Coach Comments').filter(function (r) { return r['Customer ID'] === id; }).map(function (r) {
    return { id: r['Comment ID'], date: r['Date'], sessionId: r['Session ID'] || '', coach: coachName(r['Coach ID']), comment: r['Comment'] || '', next: r['Next Session Focus'] || '' };
  }).reverse();
  const incidents = records_('Incidents').filter(function (r) { return r['Customer ID'] === id; }).map(function (r) {
    return { id: r['Incident ID'], date: r['Date'], type: r['Type'] || '', description: r['Description'] || '', action: r['Action Taken'] || '', by: r['Reported By'] || '', status: r['Status'] || '', coach: coachName(r['Coach ID']) };
  }).reverse();
  const stageHist = records_('Stage History').filter(function (r) { return r['Customer ID'] === id; }).map(function (r) {
    return { date: r['Date'], from: r['From Stage ID'], to: r['To Stage ID'], by: r['Changed By'] || '', note: r['Note'] || '' };
  }).reverse();
  return { ok: true, customer: out, parents: parents, sessions: hist, totals: totals, comments: comments, incidents: incidents, stageHistory: stageHist, stages: stages_(),
    coaches: Object.keys(coaches).filter(function (k) { return active_(coaches[k]); }).map(function (k) { return { id: k, name: coaches[k]['Full Name'] }; }) };
}

/** Creates or changes a client. Only the client fields listed above can be written. */
function saveCustomer_(user, req) {
  onlyOC_(user);
  const L = layout_('Customers', false);
  const f = pick_(req.fields || {}, CUST_FIELDS, L);
  if (req.id) { update_(user, { table: 'Customers', id: req.id, changes: f }); return { ok: true, id: req.id }; }
  if (!String(f['Full Name'] || '').trim()) throw new Error('Type the client name');
  f['Status'] = f['Status'] || 'Active';
  f['Created At'] = nowStr_();
  const r = create_(user, { table: 'Customers', record: f });
  return { ok: true, id: r.record.id };
}

/** Adds a parent to a client, or changes one. Several parents per client are allowed; one is the main contact. */
function saveGuardian_(user, req) {
  onlyOC_(user);
  const cid = req.customerId, g = req.guardian || {};
  if (!cid) throw new Error('Client missing');
  const gf = {};
  if (g.name !== undefined) gf['Full Name'] = String(g.name).trim();
  [1, 2, 3].forEach(function (n) {
    if (g['phone' + n] !== undefined) { gf['Phone ' + n] = String(g['phone' + n]).trim(); if (gf['Phone ' + n]) { gf['Phone ' + n + ' Label'] = g['label' + n] || 'Mobile'; gf['Phone ' + n + ' WhatsApp'] = g['wa' + n] === false ? 'No' : 'Yes'; } else { gf['Phone ' + n + ' Label'] = ''; gf['Phone ' + n + ' WhatsApp'] = ''; } }
  });
  if (g.email !== undefined) gf['Email'] = String(g.email).trim();
  const gL = layout_('Guardians', false);
  Object.keys(gf).forEach(function (k) { if (gL.headers.indexOf(k) < 0) delete gf[k]; });
  let gid = req.guardianId;
  if (gid) update_(user, { table: 'Guardians', id: gid, changes: gf });
  else {
    if (!gf['Full Name']) throw new Error('Type the parent name');
    if (!gf['Phone 1']) throw new Error('Type a phone number');
    gf['Status'] = 'Active';
    gid = create_(user, { table: 'Guardians', record: gf }).record.id;
  }
  const links = records_('Customer Guardians').filter(function (l) { return l['Customer ID'] === cid && active_(l); });
  let linkId = req.linkId;
  const lf = {};
  if (req.rel !== undefined) lf['Relationship'] = req.rel;
  if (req.primary !== undefined || !links.length) lf['Is Primary'] = (req.primary || !links.length) ? 'Yes' : 'No';
  if (linkId) { if (Object.keys(lf).length) update_(user, { table: 'Customer Guardians', id: linkId, changes: lf }); }
  else { lf['Customer ID'] = cid; lf['Guardian ID'] = gid; lf['Status'] = 'Active'; if (!lf['Is Primary']) lf['Is Primary'] = 'No'; linkId = create_(user, { table: 'Customer Guardians', record: lf }).record.id; }
  if (lf['Is Primary'] === 'Yes') links.forEach(function (l) { if (l['Link ID'] !== linkId && l['Is Primary'] === 'Yes') update_(user, { table: 'Customer Guardians', id: l['Link ID'], changes: { 'Is Primary': 'No' } }); });
  return { ok: true, guardianId: gid, linkId: linkId };
}

function removeGuardian_(user, req) {
  onlyOC_(user);
  update_(user, { table: 'Customer Guardians', id: req.linkId, changes: { 'Status': 'Inactive', 'Is Primary': 'No' } });
  return { ok: true };
}

/** Moves a client to a slope stage; the level follows the stage. Kept in Stage History. */
function setStage_(user, req) {
  ocOrOwnClient_(user, req.customerId);
  user = asWriter_(user);
  const st = stages_().filter(function (g) { return g.id === req.stageId; })[0];
  if (!st) throw new Error('Stage not found');
  const c = records_('Customers').filter(function (r) { return r['Customer ID'] === req.customerId; })[0];
  if (!c) throw new Error('Client not found');
  const from = c['Current Stage ID'] || '';
  if (from === st.id) return { ok: true };
  update_(user, { table: 'Customers', id: req.customerId, changes: { 'Current Stage ID': st.id, 'Level': st.level } });
  create_(user, { table: 'Stage History', record: { 'Customer ID': req.customerId, 'Date': nowStr_(), 'From Stage ID': from, 'To Stage ID': st.id, 'Changed By': user['Name'], 'Note': String(req.note || '') } });
  return { ok: true, level: st.level };
}

/** Session feedback: what we did today, what to work on next time. */
function addComment_(user, req) {
  ocOrOwnClient_(user, req.customerId);
  if (user['Role'] === COACH) req.coachId = user['Coach ID']; // a coach writes as themselves
  user = asWriter_(user);
  const r = { 'Customer ID': req.customerId, 'Date': nowStr_(), 'Comment': String(req.comment || '').trim(), 'Next Session Focus': String(req.next || '').trim() };
  if (!r['Comment'] && !r['Next Session Focus']) throw new Error('Write the feedback first');
  if (req.sessionId) r['Session ID'] = req.sessionId;
  if (req.coachId) r['Coach ID'] = req.coachId;
  return { ok: true, id: create_(user, { table: 'Coach Comments', record: r }).record.id };
}

function addIncident_(user, req) {
  ocOrOwnClient_(user, req.customerId);
  if (user['Role'] === COACH) req.coachId = user['Coach ID'];
  user = asWriter_(user);
  const r = { 'Customer ID': req.customerId, 'Date': nowStr_(), 'Type': req.type || 'Other', 'Description': String(req.description || '').trim(),
    'Action Taken': String(req.taken || '').trim(), 'Reported By': user['Name'], 'Status': 'Open' };
  if (!r['Description']) throw new Error('Describe what happened');
  if (req.sessionId) r['Session ID'] = req.sessionId;
  if (req.coachId) r['Coach ID'] = req.coachId;
  return { ok: true, id: create_(user, { table: 'Incidents', record: r }).record.id };
}

function closeIncident_(user, req) {
  onlyOC_(user);
  update_(user, { table: 'Incidents', id: req.id, changes: { 'Status': 'Closed' } });
  return { ok: true };
}

/* ------------------------------------------------------------ Coaches */

const COACH_PUBLIC = ['Coach ID', 'Full Name', 'Phone', 'Emergency Contact Name', 'Emergency Contact Phone', 'Sport', 'Languages', 'Teaching Levels', 'Level Notes',
  'Certified', 'Certifying Body', 'Certification Level', 'Certification Expiry', 'Years of Experience', 'Years With School', 'Type', 'Availability', 'Status'];

function coachesList_(user) {
  onlyOC_(user);
  const own = user['Role'] === OWNER;
  const all = records_('Coaches'); // read first: coaches typed into the sheet get their ID and login here
  const logins = {}; records_('Users').forEach(function (u) { if (u['Role'] === COACH && u['Coach ID'] && u['Status'] === 'Active') logins[u['Coach ID']] = true; });
  const coaches = all.map(function (c) {
    return { id: c['Coach ID'], name: c['Full Name'], phone: String(c['Phone'] || ''), status: c['Status'] || 'Active', sport: c['Sport'] || '', languages: c['Languages'] || '',
      certified: c['Certified'] || '', type: c['Type'] || '', grade: own ? (c['Grade'] || '') : undefined, hasLogin: !!logins[c['Coach ID']] };
  });
  let lists = []; try { lists = records_('Lists').filter(active_); } catch (e) {}
  const langs = lists.filter(function (x) { return x['List Name'] === 'Language'; }).sort(function (a, b) { return Number(a['Order']) - Number(b['Order']); }).map(function (x) { return x['Value']; });
  const levels = []; (function () { try { return stages_(); } catch (e) { return []; } })().forEach(function (g) { if (g.level && levels.indexOf(g.level) < 0) levels.push(g.level); });
  return { ok: true, coaches: coaches, options: { languages: langs, levels: levels } };
}

/** A coach's page. The coordinator sees contact details only; the owner also sees pay, the statement, holdback and deductions. */
function coachDetail_(user, req) {
  onlyOC_(user);
  const own = user['Role'] === OWNER;
  const c = records_('Coaches').filter(function (r) { return r['Coach ID'] === req.id; })[0];
  if (!c) throw new Error('Coach not found');
  const fields = {};
  Object.keys(c).forEach(function (k) { if (k !== '_row' && (own || COACH_PUBLIC.indexOf(k) >= 0)) fields[k] = c[k]; });
  const res = { ok: true, coach: fields };
  const u = records_('Users').filter(function (x) { return x['Role'] === COACH && x['Coach ID'] === req.id; })[0];
  res.login = u ? { id: u['User ID'], code: String(u['Access Code'] || ''), status: u['Status'] || 'Active' } : null;
  if (!own) return res;
  const grades = records_('Grades').map(function (g) { return { grade: g['Grade'], full: g['Full Day Pay'], half: g['Half Day Pay'], extra: g['Extra Hour Pay'], hour: g['One Hour Pay'], guide: g['Guide'] || '' }; });
  const sessions = byId_(records_('Sessions'), 'Session ID');
  const types = byId_(records_('Session Types'), 'Type ID');
  const custs = byId_(records_('Customers'), 'Customer ID');
  const cl = records_('Session Clients').filter(function (l) { return l['Status'] !== 'Removed'; });
  const work = records_('Session Coaches').filter(function (l) { return l['Coach ID'] === req.id && l['Status'] !== 'Removed'; }).map(function (l) {
    const s = sessions[l['Session ID']] || {};
    return { id: l['Session ID'], date: s['Date'] || '', start: s['Start Time'] || '', status: s['Status'] || '', type: (types[s['Session Type ID']] || {})['Type Name'] || '',
      basis: l['Pay Basis'] || '', pay: l['Coach Pay'] === '' ? null : money_(l['Coach Pay']), locked: l['Pay Locked'] === 'Yes',
      clients: cl.filter(function (x) { return x['Session ID'] === l['Session ID']; }).map(function (x) { return (custs[x['Customer ID']] || {})['Full Name'] || ''; }) };
  }).sort(function (a, b) { return String(a.date + a.start).localeCompare(String(b.date + b.start)); });
  const ledger = records_('Coach Ledger').filter(function (r) { return r['Coach ID'] === req.id && r['Status'] !== 'Voided'; }).map(function (r) {
    return { id: r['Entry ID'], date: r['Date'], type: r['Entry Type'], sessionId: r['Session ID'] || '', description: r['Description'] || '',
      credit: money_(r['Credit']), debit: money_(r['Debit']), visible: r['Visible To Coach'] === 'Yes' };
  });
  // Season holdback: a share of the first full days taught (settings: "Holdback share" and "Holdback days (full days)")
  const set = {}; records_('Settings').forEach(function (r) { set[r['Setting']] = r['Value']; });
  const share = Number(set['Holdback share']) || 0, days = Number(set['Holdback days (full days)']) || 0;
  // Coach pay counts only once it is paid on the Coach pay page (a Payout entry for that session)
  const paidIds = {}; ledger.forEach(function (e) { if (e.type === 'Payout' && e.sessionId) paidIds[e.sessionId] = true; });
  work.forEach(function (w) { w.paid = !!paidIds[w.id]; });
  const done = work.filter(function (w) { return w.status === 'Finished' && w.paid; });
  const earned = done.reduce(function (a, w) { return a + (w.pay || 0); }, 0);
  const hbIds = holdbackIds_(work, days);
  const holdback = done.filter(function (w) { return hbIds[w.id]; }).reduce(function (a, w) { return a + (w.pay || 0) * share; }, 0);
  const sum = function (t, k) { return ledger.filter(function (e) { return e.type === t; }).reduce(function (a, e) { return a + e[k]; }, 0); };
  const released = sum('Holdback release', 'credit') + sum('Holdback release', 'debit');
  const payouts = sum('Payout', 'debit'), deductions = sum('Deduction', 'debit'), cashHeld = sum('Cash held', 'debit');
  const adjust = sum('Adjustment', 'credit') - sum('Adjustment', 'debit') + sum('Earning', 'credit');
  const held = Math.max(0, holdback - released);
  const r2 = function (n) { return Math.round(n * 100) / 100; };
  res.grades = grades;
  res.work = work.reverse();
  res.ledger = ledger.reverse();
  res.statement = { earned: r2(earned), sessions: done.length, holdback: r2(holdback), holdbackHeld: r2(held), released: r2(released), payouts: r2(payouts), deductions: r2(deductions),
    cashHeld: r2(cashHeld), adjustments: r2(adjust), due: r2(earned - held - payouts - deductions - cashHeld + adjust) };
  return res;
}

/* The owner changes everything. The coordinator adds coaches and edits their details, never grade, pay, owner notes or status. */
function saveCoach_(user, req) {
  onlyOC_(user);
  const own = user['Role'] === OWNER;
  const L = layout_('Coaches', false);
  const f = {};
  Object.keys(req.fields || {}).forEach(function (k) {
    if (L.headers.indexOf(k) < 0 || k === L.key) return;
    if (!own && (COACH_PUBLIC.indexOf(k) < 0 || k === 'Status')) return;
    f[k] = req.fields[k];
  });
  const writer = own ? user : Object.assign({}, user, { 'Role': OWNER }); // the coordinator's name stays on the log
  if (req.id) { update_(writer, { table: 'Coaches', id: req.id, changes: f }); return { ok: true, id: req.id }; }
  if (!String(f['Full Name'] || '').trim()) throw new Error('Type the coach name');
  f['Status'] = f['Status'] || 'Active';
  const id = create_(writer, { table: 'Coaches', record: f }).record.id;
  const login = addCoachLogin_(writer, id, f['Full Name']); // every new coach gets a login with a code
  return { ok: true, id: id, userId: login.id, code: login.code, phone: String(f['Phone'] || '') };
}

/** Creates a Coach login (with a new 4-digit code) linked to a coach record, unless one exists. */
function addCoachLogin_(user, coachId, name) {
  const users = records_('Users');
  const has = users.filter(function (u) { return u['Coach ID'] === coachId; })[0];
  if (has) return { id: has['User ID'], code: String(has['Access Code'] || ''), existed: true };
  const L = layout_('Users', false);
  const f = { 'Name': String(name).trim(), 'Role': COACH, 'Coach ID': coachId, 'Status': 'Active', 'Access Code': newCode_(users, '') };
  f[L.key] = nextId_(L, TABLES['Users']);
  insert_(L, 'Users', f, user);
  forget_('Users');
  return { id: f[L.key], code: f['Access Code'] };
}

/** Owner: gives a login to every active coach who has none yet. */
function createCoachLogins_(user) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const linked = {};
  records_('Users').forEach(function (u) { if (u['Coach ID']) linked[u['Coach ID']] = true; });
  const made = [];
  records_('Coaches').filter(active_).forEach(function (c) {
    if (linked[c['Coach ID']]) return;
    const l = addCoachLogin_(user, c['Coach ID'], c['Full Name']);
    made.push({ userId: l.id, name: c['Full Name'], code: l.code, phone: String(c['Phone'] || '') });
  });
  return { ok: true, made: made };
}

/** Owner: a payout, deduction, adjustment, cash held or holdback release for a coach. */
function addLedger_(user, req) {
  if (user['Role'] !== OWNER) throw new Error('Not allowed');
  const e = req.entry || {};
  const amt = money_(e.amount);
  if (!(amt > 0)) throw new Error('Type the amount');
  const credit = e.type === 'Adjustment' ? e.direction === 'credit' : (e.type === 'Earning');
  const r = { 'Coach ID': req.coachId, 'Date': nowStr_(), 'Entry Type': e.type, 'Description': String(e.description || '').trim(), 'Status': 'Recorded',
    'Visible To Coach': e.type === 'Deduction' ? 'No' : (e.visible === false ? 'No' : 'Yes') };
  r[credit ? 'Credit' : 'Debit'] = amt;
  if (e.sessionId) r['Session ID'] = e.sessionId;
  return { ok: true, id: create_(user, { table: 'Coach Ledger', record: r }).record.id };
}

/* ------------------------------------------------------------ People and codes (owner) */

/* The owner sees everyone. The coordinator sees and manages coach logins only (to hand coaches their codes). */
function usersList_(user) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const own = user['Role'] === OWNER;
  const coaches = records_('Coaches').map(function (c) { return { id: c['Coach ID'], name: c['Full Name'], phone: String(c['Phone'] || ''), status: c['Status'] || 'Active' }; });
  return { ok: true, scope: own ? 'all' : 'coaches', users: records_('Users').filter(function (u) { return own || u['Role'] === COACH; }).map(function (u) {
    return { id: u['User ID'], name: u['Name'], email: u['Email'] || '', role: u['Role'], coachId: u['Coach ID'] || '', status: u['Status'], code: String(u['Access Code'] || '') };
  }), coaches: coaches };
}

/** Adds a person (with a new 4-digit code) or changes one. */
function saveUser_(user, req) {
  if (OC.indexOf(user['Role']) < 0) throw new Error('Not allowed');
  const u = req.user || {};
  if (user['Role'] !== OWNER) { // coordinator: coach logins only
    if (u.role !== undefined && u.role !== COACH) throw new Error('The coordinator can only add coach logins');
    if (req.id) { const t = records_('Users').filter(function (x) { return x['User ID'] === req.id; })[0]; if (!t || t['Role'] !== COACH) throw new Error('The coordinator can only change coach logins'); }
  }
  const f = {};
  if (u.name !== undefined) f['Name'] = String(u.name).trim();
  if (u.email !== undefined) f['Email'] = String(u.email).trim();
  if (u.role !== undefined) { if ([OWNER, 'Coordinator', COACH].indexOf(u.role) < 0) throw new Error('Pick a role'); f['Role'] = u.role; }
  if (u.coachId !== undefined) f['Coach ID'] = u.coachId;
  if (u.status !== undefined) f['Status'] = u.status;
  if (req.id) {
    if (req.id === user['User ID'] && (f['Status'] === 'Inactive' || (f['Role'] && f['Role'] !== OWNER))) throw new Error('You cannot switch off or change your own owner access');
    writeInternal_('Users', req.id, f);
    return { ok: true, id: req.id };
  }
  if (!f['Name']) throw new Error('Type the name');
  if (!f['Role']) throw new Error('Pick a role');
  const users = records_('Users');
  const L = layout_('Users', false);
  f['Status'] = f['Status'] || 'Active';
  f['Access Code'] = newCode_(users, '');
  f[L.key] = nextId_(L, TABLES['Users']);
  insert_(L, 'Users', f, user);
  forget_('Users');
  return { ok: true, id: f[L.key], code: f['Access Code'] };
}

/* ------------------------------------------------------------ Coach pay page (owner and coordinator) */

/* Holdback: a share of the coach's first N full days (finished), in date order. */
function holdbackIds_(work, days) {
  const ids = {};
  work.filter(function (w) { return w.status === 'Finished' && w.basis === 'Full'; })
    .sort(function (a, b) { return String(a.date + a.start).localeCompare(String(b.date + b.start)); })
    .slice(0, days).forEach(function (w) { ids[w.id] = true; });
  return ids;
}
function holdbackSettings_() {
  const set = {}; records_('Settings').forEach(function (r) { set[r['Setting']] = r['Value']; });
  return { share: Number(set['Holdback share']) || 0, days: Number(set['Holdback days (full days)']) || 0 };
}

/** Every coach with finished sessions not paid yet: one box each, with the holdback status. */
function coachPayList_(user) {
  onlyOC_(user);
  const H = holdbackSettings_(), r2 = function (n) { return Math.round(n * 100) / 100; };
  const sessions = byId_(records_('Sessions'), 'Session ID'), types = byId_(records_('Session Types'), 'Type ID'), custs = byId_(records_('Customers'), 'Customer ID');
  const cl = records_('Session Clients').filter(function (l) { return l['Status'] !== 'Removed'; });
  const paid = {}; records_('Coach Ledger').forEach(function (e) { if (e['Entry Type'] === 'Payout' && e['Status'] !== 'Voided' && e['Session ID']) paid[e['Coach ID'] + '|' + e['Session ID']] = true; });
  const links = records_('Session Coaches').filter(function (l) { return l['Status'] !== 'Removed'; });
  const boxes = records_('Coaches').map(function (c) {
    const cid = c['Coach ID'];
    const work = links.filter(function (l) { return l['Coach ID'] === cid; }).map(function (l) {
      const s = sessions[l['Session ID']] || {};
      return { id: l['Session ID'], date: String(s['Date'] || '').slice(0, 10), start: s['Start Time'] || '', status: s['Status'] || '', basis: l['Pay Basis'] || '',
        pay: l['Coach Pay'] === '' ? 0 : money_(l['Coach Pay']), paid: !!paid[cid + '|' + l['Session ID']], type: (types[s['Session Type ID']] || {})['Type Name'] || '',
        clients: cl.filter(function (x) { return x['Session ID'] === l['Session ID']; }).map(function (x) { return (custs[x['Customer ID']] || {})['Full Name'] || ''; }).join(', ') };
    });
    const hb = holdbackIds_(work, H.days);
    const lines = work.filter(function (w) { return w.status === 'Finished' && !w.paid; }).sort(function (a, b) { return String(a.date + a.start).localeCompare(String(b.date + b.start)); })
      .map(function (w) { return { sessionId: w.id, date: w.date, type: w.type, clients: w.clients, pay: w.pay, held: hb[w.id] ? r2(w.pay * H.share) : 0, inHoldback: !!hb[w.id] }; });
    if (!lines.length) return null;
    const fullDone = work.filter(function (w) { return w.status === 'Finished' && w.basis === 'Full'; }).length;
    const heldBefore = r2(work.filter(function (w) { return w.paid && hb[w.id]; }).reduce(function (t, w) { return t + w.pay * H.share; }, 0));
    return { coachId: cid, name: c['Full Name'], lines: lines, holdback: { share: H.share, days: H.days, heldBefore: heldBefore, complete: H.days > 0 && fullDone >= H.days, fullDone: fullDone } };
  }).filter(Boolean).sort(function (a, b) { return a.name.localeCompare(b.name); });
  return { ok: true, coaches: boxes };
}

/** Pays a coach for some finished sessions. An edited amount simply becomes that session's pay.
    Only now does the pay reach the coach's statement and the P&L. */
function payCoach_(user, req) {
  onlyOC_(user);
  const cid = req.coachId, method = String(req.method || 'Cash');
  const coach = records_('Coaches').filter(function (c) { return c['Coach ID'] === cid; })[0];
  if (!coach) throw new Error('Coach not found');
  const want = (req.lines || []).filter(function (x) { return x && x.sessionId; });
  if (!want.length) throw new Error('Nothing to pay');
  const H = holdbackSettings_(), r2 = function (n) { return Math.round(n * 100) / 100; };
  const sessions = byId_(records_('Sessions'), 'Session ID');
  const lL = layout_('Session Coaches', false);
  const links = rowsOf_(lL).filter(function (l) { return l['Coach ID'] === cid && l['Status'] !== 'Removed'; });
  const already = {}; records_('Coach Ledger').forEach(function (e) { if (e['Entry Type'] === 'Payout' && e['Status'] !== 'Voided' && e['Coach ID'] === cid && e['Session ID']) already[e['Session ID']] = true; });
  const work = links.map(function (l) { const s = sessions[l['Session ID']] || {}; return { id: l['Session ID'], date: String(s['Date'] || '').slice(0, 10), start: s['Start Time'] || '', status: s['Status'] || '', basis: l['Pay Basis'] || '' }; });
  const hb = holdbackIds_(work, H.days);
  const writer = Object.assign({}, user, { 'Role': OWNER }), eL = layout_('Coach Ledger', false);
  let total = 0, held = 0;
  want.forEach(function (x) {
    const l = links.filter(function (k) { return k['Session ID'] === x.sessionId; })[0];
    if (!l) throw new Error('Session ' + x.sessionId + ' is not on ' + coach['Full Name']);
    if ((sessions[x.sessionId] || {})['Status'] !== 'Finished') throw new Error('Session ' + x.sessionId + ' is not finished');
    if (already[x.sessionId]) throw new Error('Session ' + x.sessionId + ' is already paid');
    const amt = money_(x.amount);
    if (!(amt >= 0)) throw new Error('Check the amount for ' + x.sessionId);
    writeRow_(lL, l._row, { 'Coach Pay': amt, 'Pay Locked': 'Yes' });
    const h = hb[x.sessionId] ? r2(amt * H.share) : 0;
    const e = { 'Coach ID': cid, 'Date': todayStr_(), 'Entry Type': 'Payout', 'Session ID': x.sessionId, 'Debit': r2(amt - h), 'Status': 'Recorded', 'Visible To Coach': 'Yes',
      'Description': PAID_BY + user['Name'] + ' · ' + method + ' · Coach pay' + (h ? ' (' + h + ' held back)' : '') };
    Object.keys(e).forEach(function (k) { if (eL.headers.indexOf(k) < 0) delete e[k]; });
    e[eL.key] = nextId_(eL, TABLES['Coach Ledger']);
    insert_(eL, 'Coach Ledger', e, writer);
    total += amt - h; held += h;
  });
  log_(user, 'update', 'Coach Ledger', cid, 'Paid ' + coach['Full Name'] + ' ' + r2(total) + ' ' + method + ' for ' + want.length + ' session(s)' + (held ? ', ' + r2(held) + ' held back' : ''));
  return { ok: true, paid: r2(total), held: r2(held) };
}

/* ------------------------------------------------------------ Coach portal */

/** A coach's own sessions for a day, with what they need on the slope: levels, stages, medical notes, last feedback.
    No prices and no parent phone numbers (coaches never contact parents). */
function coachDay_(user, req) {
  if (user['Role'] !== COACH || !user['Coach ID']) throw new Error('Not allowed');
  const me = user['Coach ID'], date = req.date || todayStr_();
  const mineLinks = records_('Session Coaches').filter(function (l) { return l['Coach ID'] === me && l['Status'] !== 'Removed'; });
  const mine = {}; mineLinks.forEach(function (l) { mine[l['Session ID']] = l; });
  const types = byId_(records_('Session Types'), 'Type ID'), points = byId_(records_('Starting Points'), 'Starting Point ID');
  const custs = byId_(records_('Customers'), 'Customer ID'), coaches = byId_(records_('Coaches'), 'Coach ID');
  const st = stages_(), stName = {}; st.forEach(function (g) { stName[g.id] = g.name; });
  const cl = records_('Session Clients').filter(function (l) { return mine[l['Session ID']] && l['Status'] !== 'Removed'; });
  const co = records_('Session Coaches').filter(function (l) { return mine[l['Session ID']] && l['Status'] !== 'Removed'; });
  const comments = records_('Coach Comments');
  const sessions = records_('Sessions').filter(function (s) { return mine[s['Session ID']] && String(s['Date']).slice(0, 10) === date && NOT_HAPPENING.indexOf(s['Status']) < 0; }).map(function (s) {
    const t = types[s['Session Type ID']] || {}, p = points[s['Starting Point ID']] || {};
    return { id: s['Session ID'], date: date, start: s['Start Time'], end: s['End Time'], status: s['Status'], typeName: t['Type Name'] || '', duration: t['Duration'] || '', format: t['Format'] || '',
      point: p['Name'] ? (p['Parent Starting Point'] ? p['Parent Starting Point'] + ' · ' + p['Name'] : p['Name']) : '', notes: s['Notes'] || '',
      others: co.filter(function (l) { return l['Session ID'] === s['Session ID'] && l['Coach ID'] !== me; }).map(function (l) { return (coaches[l['Coach ID']] || {})['Full Name'] || ''; }),
      clients: cl.filter(function (l) { return l['Session ID'] === s['Session ID']; }).map(function (l) {
        const c = custs[l['Customer ID']] || {};
        const last = comments.filter(function (r) { return r['Customer ID'] === l['Customer ID']; }).pop() || {};
        return { id: l['Customer ID'], name: c['Full Name'] || '', level: c['Level'] || '', stageId: c['Current Stage ID'] || '', stage: stName[c['Current Stage ID']] || '',
          dob: String(c['Date of Birth'] || '').slice(0, 10), ageGroup: c['Age Group'] || '', languages: c['Language'] || '',
          medical: { blood: c['Blood Type'] || '', allergies: c['Allergies'] || '', conditions: c['Medical Conditions'] || '', meds: c['Medications'] || '', notes: c['Medical Notes'] || '' },
          lastNext: last['Next Session Focus'] || '', lastDate: last['Date'] || '',
          feedbackToday: comments.some(function (r) { return r['Customer ID'] === l['Customer ID'] && r['Session ID'] === s['Session ID']; }) };
      }) };
  }).sort(function (a, b) { return String(a.start).localeCompare(String(b.start)); });
  return { ok: true, version: API_VERSION, date: date, serverDate: todayStr_(), sessions: sessions, stages: st };
}

/** The coach's own pay: earned, paid out, season holdback. Deductions and hidden entries are not shown. */
function coachMyPay_(user) {
  if (user['Role'] !== COACH || !user['Coach ID']) throw new Error('Not allowed');
  const full = coachDetail_({ 'Role': OWNER, 'Name': user['Name'] }, { id: user['Coach ID'] });
  const S = full.statement;
  return { ok: true, statement: { earned: S.earned, sessions: S.sessions, holdback: S.holdback, holdbackHeld: S.holdbackHeld, released: S.released, payouts: S.payouts },
    work: full.work.map(function (w) { return { date: w.date, type: w.type, status: w.status, pay: w.paid ? w.pay : null, paid: w.paid, clients: w.clients }; }),
    ledger: full.ledger.filter(function (e) { return e.visible && e.type !== 'Deduction'; }) };
}

/* ------------------------------------------------------------ Go-live (owner) */

/** What is ready for the real season, and what is not. */
function goLive_(user) {
  if (user['Role'] !== OWNER) throw new Error('Not allowed');
  const seasons = records_('Seasons').map(function (s) { return { id: s['Season ID'], name: s['Season Name'], status: s['Status'], hasSheet: !!s['Season Sheet ID'] }; });
  const users = records_('Users');
  const coaches = records_('Coaches').filter(active_);
  const linked = {}; users.forEach(function (u) { if (u['Coach ID'] && u['Status'] === 'Active') linked[u['Coach ID']] = true; });
  return { ok: true, seasons: seasons, active: seasonInfo_(),
    counts: { coaches: coaches.length, coachesWithLogin: coaches.filter(function (c) { return linked[c['Coach ID']]; }).length,
      types: records_('Session Types').filter(active_).length, points: records_('Starting Points').filter(active_).length,
      customers: records_('Customers').filter(active_).length, sessions: records_('Sessions').length,
      coordinators: users.filter(function (u) { return u['Role'] === COORD && u['Status'] === 'Active'; }).length } };
}

/** Owner: makes one season the active one. The season that was active is closed (its data stays in its own sheet). */
function setActiveSeason_(user, req) {
  if (user['Role'] !== OWNER) throw new Error('Only the owner can switch seasons');
  const L = layout_('Seasons', false);
  const all = rowsOf_(L);
  const target = all.filter(function (s) { return s['Season ID'] === req.id; })[0];
  if (!target) throw new Error('Season not found');
  if (!target['Season Sheet ID']) throw new Error('This season has no sheet yet');
  all.forEach(function (s) {
    if (s['Season ID'] === req.id) { if (s['Status'] !== 'Active') writeRow_(L, s._row, { 'Status': 'Active' }); }
    else if (s['Status'] === 'Active') writeRow_(L, s._row, { 'Status': 'Closed' });
  });
  forget_('Seasons');
  ['Settings', 'Grades', 'Session Types', 'Starting Points', 'Levels & Stages', 'Expense Categories', 'Lists'].forEach(function (k) { try { if (TABLES[k]) CacheService.getScriptCache().remove('c|' + target['Season Sheet ID'] + '|' + k); } catch (e) {} });
  return { ok: true, active: target['Season Name'] };
}

/* ------------------------------------------------------------ Owner: overview, expenses, P&L */

function onlyOwner_(user) { if (user['Role'] !== OWNER) throw new Error('Only the owner can see this'); }
function monthOf_(d) { return String(d || '').slice(0, 7); }
function weekStart_(dateStr) {
  const d = new Date(dateStr + 'T12:00:00'); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day);
  return Utilities.formatDate(d, CFG.TZ, 'yyyy-MM-dd');
}

/** Shared numbers: every session with its price, coach pay and payments. */
function money_book_() {
  const sessions = records_('Sessions'), types = byId_(records_('Session Types'), 'Type ID');
  const paidKey = {}; records_('Coach Ledger').forEach(function (e) { if (e['Entry Type'] === 'Payout' && e['Status'] !== 'Voided' && e['Session ID']) paidKey[e['Coach ID'] + '|' + e['Session ID']] = true; });
  const pay = {}; records_('Session Coaches').forEach(function (l) { // coach pay is a cost once it is paid on the Coach pay page
    if (l['Status'] !== 'Removed' && paidKey[l['Coach ID'] + '|' + l['Session ID']]) pay[l['Session ID']] = (pay[l['Session ID']] || 0) + money_(l['Coach Pay']); });
  const paid = {}; const payments = records_('Payments').filter(function (p) { return p['Status'] === 'Recorded'; });
  payments.forEach(function (p) { paid[p['Session ID']] = (paid[p['Session ID']] || 0) + money_(p['Amount']); });
  const list = sessions.map(function (s) {
    const t = types[s['Session Type ID']] || {};
    return { id: s['Session ID'], date: String(s['Date']).slice(0, 10), status: s['Status'], type: t['Type Name'] || s['Session Type ID'], format: t['Format'] || '',
      price: money_(s['Price']), coachPay: pay[s['Session ID']] || 0, paid: paid[s['Session ID']] || 0 };
  });
  const expenses = records_('Expenses').filter(function (e) { return e['Status'] !== 'Voided'; }).map(function (e) {
    return { id: e['Expense ID'], date: String(e['Date']).slice(0, 10), category: e['Category ID'], amount: money_(e['Amount']) };
  });
  return { sessions: list, payments: payments, expenses: expenses };
}

/** Owner dashboard: today, this week, the season so far. */
function overview_(user) {
  onlyOwner_(user);
  const B = money_book_(), today = todayStr_(), wk = weekStart_(today);
  const done = B.sessions.filter(function (s) { return s.status === 'Finished'; });
  const live = B.sessions.filter(function (s) { return NOT_HAPPENING.indexOf(s.status) < 0; });
  const r2 = function (n) { return Math.round(n * 100) / 100; };
  const sum = function (a, k) { return r2(a.reduce(function (t, x) { return t + x[k]; }, 0)); };
  const todayS = live.filter(function (s) { return s.date === today; });
  const weekS = live.filter(function (s) { return s.date >= wk && s.date <= today; });
  const cashToday = B.payments.filter(function (p) { return String(p['Date and Time']).slice(0, 10) === today; }).reduce(function (t, p) { return t + money_(p['Amount']); }, 0);
  const cashWeek = B.payments.filter(function (p) { const d = String(p['Date and Time']).slice(0, 10); return d >= wk && d <= today; }).reduce(function (t, p) { return t + money_(p['Amount']); }, 0);
  const unpaid = done.filter(function (s) { return s.price > s.paid; });
  const coaches = byId_(records_('Coaches'), 'Coach ID'), cnt = {};
  records_('Session Coaches').forEach(function (l) { if (l['Status'] === 'Removed') return; const s = done.filter(function (x) { return x.id === l['Session ID']; })[0]; if (s) cnt[l['Coach ID']] = (cnt[l['Coach ID']] || 0) + 1; });
  const top = Object.keys(cnt).map(function (k) { return { name: (coaches[k] || {})['Full Name'] || k, sessions: cnt[k] }; }).sort(function (a, b) { return b.sessions - a.sessions; }).slice(0, 5);
  const revenue = sum(done, 'price'), coachPay = sum(done, 'coachPay'), expenses = sum(B.expenses, 'amount');
  const by = {}; todayS.forEach(function (s) { by[s.status] = (by[s.status] || 0) + 1; });
  return { ok: true, today: { date: today, sessions: todayS.length, byStatus: by, cash: r2(cashToday) },
    week: { from: wk, sessions: weekS.length, finished: weekS.filter(function (s) { return s.status === 'Finished'; }).length, revenue: sum(weekS.filter(function (s) { return s.status === 'Finished'; }), 'price'), cash: r2(cashWeek) },
    season: { sessions: done.length, revenue: revenue, coachPay: coachPay, expenses: expenses, profit: r2(revenue - coachPay - expenses), collected: r2(B.payments.reduce(function (t, p) { return t + money_(p['Amount']); }, 0)) },
    unpaid: { count: unpaid.length, amount: r2(unpaid.reduce(function (t, s) { return t + s.price - s.paid; }, 0)) }, topCoaches: top };
}

/* Expenses and coach payouts. The owner sees everything; the coordinator sees only what he entered. */
const PAID_BY = 'Paid by ';
function expensesList_(user, req) {
  onlyOC_(user);
  const own = user['Role'] === OWNER;
  const cats = records_('Expense Categories').map(function (c) { return { id: c['Category ID'], name: c['Category Name'], group: c['Group'] || '', active: active_(c) }; });
  const list = records_('Expenses').filter(function (e) { return own || e['Entered By'] === user['Name']; }).map(function (e) {
    return { id: e['Expense ID'], kind: 'expense', date: String(e['Date']).slice(0, 10), category: e['Category ID'], description: e['Description'] || '', amount: money_(e['Amount']),
      paidTo: e['Paid To'] || '', method: e['Payment Method'] || '', receipt: e['Receipt Link'] || '', by: e['Entered By'] || '', status: e['Status'] || 'Recorded' };
  });
  const coaches = records_('Coaches');
  const cname = byId_(coaches, 'Coach ID');
  const payouts = records_('Coach Ledger').filter(function (r) {
    return r['Entry Type'] === 'Payout' && (own || String(r['Description'] || '').indexOf(PAID_BY + user['Name']) === 0);
  }).map(function (r) {
    const d = String(r['Description'] || ''), m = d.match(/^Paid by ([^·]+?)(?: · (\w+))?(?: · (.*))?$/) || [];
    return { id: r['Entry ID'], kind: 'payout', date: String(r['Date']).slice(0, 10), coachId: r['Coach ID'], paidTo: (cname[r['Coach ID']] || {})['Full Name'] || r['Coach ID'],
      amount: money_(r['Debit']), by: m[1] || '', method: m[2] || '', description: m[3] || (m.length ? '' : d), status: r['Status'] === 'Voided' ? 'Voided' : 'Recorded' };
  });
  const all = list.concat(payouts).sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
  // What each active coach is owed now, so whoever pays knows the amount
  const owed = coaches.filter(active_).map(function (c) {
    let due = 0; try { due = coachDetail_({ 'Role': OWNER, 'Name': user['Name'] }, { id: c['Coach ID'] }).statement.due; } catch (e) {}
    return { id: c['Coach ID'], name: c['Full Name'], due: due };
  });
  return { ok: true, categories: cats, expenses: all, coaches: owed };
}

function addExpense_(user, req) {
  onlyOC_(user);
  const e = req.expense || {};
  const amt = money_(e.amount);
  if (!(amt > 0)) throw new Error('Type the amount');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(e.date || ''))) throw new Error('Pick the date');
  if (e.category === 'PAYOUT') { // a coach payout goes to the coach's ledger (coach pay is already counted in the P&L from the sessions)
    const c = records_('Coaches').filter(function (x) { return x['Coach ID'] === e.coachId; })[0];
    if (!c) throw new Error('Pick the coach');
    const desc = [PAID_BY + user['Name'], e.method || '', String(e.description || '').trim()].filter(Boolean).join(' · ');
    const r = { 'Coach ID': c['Coach ID'], 'Date': e.date, 'Entry Type': 'Payout', 'Description': desc, 'Debit': amt, 'Status': 'Recorded', 'Visible To Coach': 'Yes' };
    return { ok: true, id: create_(Object.assign({}, user, { 'Role': OWNER }), { table: 'Coach Ledger', record: r }).record.id };
  }
  if (!e.category) throw new Error('Pick a category');
  const r = { 'Date': e.date, 'Category ID': e.category, 'Description': String(e.description || '').trim(), 'Amount': amt, 'Paid To': String(e.paidTo || '').trim(),
    'Payment Method': e.method || '', 'Receipt Link': String(e.receipt || '').trim(), 'Entered By': user['Name'], 'Status': 'Recorded' };
  return { ok: true, id: create_(Object.assign({}, user, { 'Role': OWNER }), { table: 'Expenses', record: r }).record.id };
}

/* The owner can void anything; the coordinator only what he entered. */
function voidExpense_(user, req) {
  onlyOC_(user);
  const own = user['Role'] === OWNER;
  if (String(req.id).indexOf('EXP') === 0) {
    const e = records_('Expenses').filter(function (x) { return x['Expense ID'] === req.id; })[0];
    if (!e) throw new Error('Expense not found');
    if (!own && e['Entered By'] !== user['Name']) throw new Error('You can only void what you entered');
    update_(Object.assign({}, user, { 'Role': OWNER }), { table: 'Expenses', id: req.id, changes: { 'Status': 'Voided' } });
  } else {
    const l = records_('Coach Ledger').filter(function (x) { return x['Entry ID'] === req.id; })[0];
    if (!l || l['Entry Type'] !== 'Payout') throw new Error('Payout not found');
    if (!own && String(l['Description'] || '').indexOf(PAID_BY + user['Name']) !== 0) throw new Error('You can only void what you entered');
    update_(Object.assign({}, user, { 'Role': OWNER }), { table: 'Coach Ledger', id: req.id, changes: { 'Status': 'Voided' } });
  }
  return { ok: true };
}

/** P&L by month and for the season. Income = price of finished sessions; coach pay = their pay on those sessions; expenses by category. */
function pl_(user) {
  onlyOwner_(user);
  const B = money_book_();
  const cats = byId_(records_('Expense Categories'), 'Category ID');
  const months = {};
  const M = function (m) { return months[m] || (months[m] = { month: m, income: {}, incomeTotal: 0, coachPay: 0, expenses: {}, expensesTotal: 0, sessions: 0 }); };
  B.sessions.filter(function (s) { return s.status === 'Finished'; }).forEach(function (s) {
    const m = M(monthOf_(s.date)); m.income[s.type] = (m.income[s.type] || 0) + s.price; m.incomeTotal += s.price; m.coachPay += s.coachPay; m.sessions++;
  });
  B.expenses.forEach(function (e) {
    const name = (cats[e.category] || {})['Category Name'] || e.category || 'Other';
    const m = M(monthOf_(e.date)); m.expenses[name] = (m.expenses[name] || 0) + e.amount; m.expensesTotal += e.amount;
  });
  const r2 = function (n) { return Math.round(n * 100) / 100; };
  const list = Object.keys(months).sort().map(function (k) {
    const m = months[k]; Object.keys(m.income).forEach(function (x) { m.income[x] = r2(m.income[x]); }); Object.keys(m.expenses).forEach(function (x) { m.expenses[x] = r2(m.expenses[x]); });
    m.incomeTotal = r2(m.incomeTotal); m.coachPay = r2(m.coachPay); m.expensesTotal = r2(m.expensesTotal); m.profit = r2(m.incomeTotal - m.coachPay - m.expensesTotal); return m;
  });
  const season = { month: 'Season', income: {}, incomeTotal: 0, coachPay: 0, expenses: {}, expensesTotal: 0, sessions: 0 };
  list.forEach(function (m) {
    Object.keys(m.income).forEach(function (x) { season.income[x] = r2((season.income[x] || 0) + m.income[x]); });
    Object.keys(m.expenses).forEach(function (x) { season.expenses[x] = r2((season.expenses[x] || 0) + m.expenses[x]); });
    season.incomeTotal += m.incomeTotal; season.coachPay += m.coachPay; season.expensesTotal += m.expensesTotal; season.sessions += m.sessions;
  });
  season.incomeTotal = r2(season.incomeTotal); season.coachPay = r2(season.coachPay); season.expensesTotal = r2(season.expensesTotal); season.profit = r2(season.incomeTotal - season.coachPay - season.expensesTotal);
  const unpaid = r2(B.sessions.filter(function (s) { return s.status === 'Finished' && s.price > s.paid; }).reduce(function (t, s) { return t + s.price - s.paid; }, 0));
  return { ok: true, months: list, season: season, unpaid: unpaid, season_name: (seasonInfo_() || {}).name || '' };
}

/* ------------------------------------------------------------ Owner: seasons */

function seasonsList_(user) {
  onlyOwner_(user);
  return { ok: true, seasons: records_('Seasons').map(function (s) {
    return { id: s['Season ID'], name: s['Season Name'], start: String(s['Start Date'] || '').slice(0, 10), end: String(s['End Date'] || '').slice(0, 10), status: s['Status'],
      sheetId: s['Season Sheet ID'] || '', url: s['Season Sheet URL'] || '', copiedFrom: s['Copied From Season ID'] || '', created: s['Created At'] || '' };
  }) };
}

/** Run once from the Apps Script editor after pasting v12: lets the API copy the season template in Google Drive. */
function authorizeDrive() { Logger.log('Drive access OK: ' + DriveApp.getFileById(CFG.TEMPLATE_ID).getName()); }

/** New season: a copy of the season template, filled from a previous season with what the owner picked
    (settings and prices, coaches, customers with their parents). */
function newSeason_(user, req) {
  onlyOwner_(user);
  const name = String(req.name || '').trim();
  if (!name) throw new Error('Type the season name (e.g. 2027-28)');
  const seasons = records_('Seasons');
  const sid = 'SEA-' + name.replace(/[^A-Za-z0-9-]/g, '');
  if (seasons.some(function (s) { return s['Season ID'] === sid || s['Season Name'] === name; })) throw new Error('A season with this name already exists');
  const from = req.copyFrom ? seasons.filter(function (s) { return s['Season ID'] === req.copyFrom; })[0] : null;
  if (req.copyFrom && (!from || !from['Season Sheet ID'])) throw new Error('The season to copy from has no sheet');
  const copy = req.copy || {};

  const tpl = DriveApp.getFileById(CFG.TEMPLATE_ID);
  const parents = tpl.getParents();
  const file = parents.hasNext() ? tpl.makeCopy('Beyond Season ' + name, parents.next()) : tpl.makeCopy('Beyond Season ' + name);
  const dst = SpreadsheetApp.openById(file.getId());
  const src = from ? SpreadsheetApp.openById(from['Season Sheet ID']) : SpreadsheetApp.openById(CFG.MASTER_ID);

  // Settings tables: from the previous season, or from the master defaults
  const settingTables = ['Settings', 'Grades', 'Session Types', 'Starting Points', 'Levels & Stages', 'Expense Categories', 'Lists'];
  const groups = [];
  if (copy.settings !== false) settingTables.forEach(function (t) { groups.push({ table: t, srcTab: from ? 'Settings' : 'Defaults', dstTab: 'Settings' }); });
  if (from && copy.coaches) groups.push({ table: 'Coaches', srcTab: 'Coaches', dstTab: 'Coaches' });
  if (from && copy.customers) ['Customers', 'Guardians', 'Customer Guardians'].forEach(function (t) { groups.push({ table: t, srcTab: TABLES[t].tab, dstTab: TABLES[t].tab }); });
  const copied = {};
  groups.forEach(function (g) {
    const n = copyTable_(src.getSheetByName(g.srcTab), dst.getSheetByName(g.dstTab), g.table);
    copied[g.table] = n;
  });

  // Register the season in the master (Planned until the owner makes it active)
  const L = layout_('Seasons', false);
  const rec = { 'Season ID': sid, 'Season Name': name, 'Season Sheet ID': file.getId(), 'Season Sheet URL': dst.getUrl(), 'Status': 'Planned', 'Created At': nowStr_() };
  if (from) rec['Copied From Season ID'] = from['Season ID'];
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.start || ''))) rec['Start Date'] = req.start;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.end || ''))) rec['End Date'] = req.end;
  Object.keys(rec).forEach(function (k) { if (L.headers.indexOf(k) < 0) delete rec[k]; });
  insert_(L, 'Seasons', rec, user);
  forget_('Seasons');
  return { ok: true, id: sid, url: dst.getUrl(), copied: copied };
}

/** Copies the data rows of one table between two sheets, matching columns by header. Formula columns in the new sheet are left alone. */
function copyTable_(srcSh, dstSh, title) {
  if (!srcSh || !dstSh) return 0;
  const find = function (sh) {
    const v = sh.getDataRange().getValues(); const t = v[0] || [], h = v[1] || [];
    const c0 = t.indexOf(title); if (c0 < 0) return null;
    let c1 = c0; while (c1 + 1 < h.length && String(h[c1 + 1]).trim() !== '') c1++;
    return { c0: c0, headers: h.slice(c0, c1 + 1).map(String), values: v };
  };
  const S = find(srcSh), D = find(dstSh);
  if (!S || !D) return 0;
  const rows = S.values.slice(2).filter(function (r) { return r[S.c0] !== '' && r[S.c0] !== null; });
  if (!rows.length) return 0;
  const need = rows.length + 2;
  if (dstSh.getMaxRows() < need) dstSh.insertRowsAfter(dstSh.getMaxRows(), need - dstSh.getMaxRows() + 50);
  const f = dstSh.getRange(3, D.c0 + 1, 1, D.headers.length).getFormulas()[0];
  D.headers.forEach(function (h, j) {
    const si = S.headers.indexOf(h);
    if (si < 0 || f[j] || (FORMULA_COLS[title] || []).indexOf(h) >= 0) return;
    dstSh.getRange(3, D.c0 + 1 + j, rows.length, 1).setValues(rows.map(function (r) { return [r[S.c0 + si] === null ? '' : r[S.c0 + si]]; }));
  });
  return rows.length;
}

/* ------------------------------------------------------------ Website booking requests (no sign-in) */

/** Session types and starting points for the public booking form. No money other than list prices, no people. */
function publicOptions_() {
  const types = records_('Session Types').filter(active_).map(function (t) {
    return { id: t['Type ID'], name: t['Type Name'], format: t['Format'], duration: t['Duration'], start: t['Default Start'], end: t['Default End'], price: Number(t['Default Price']) || 0 };
  });
  const points = records_('Starting Points').filter(active_).map(function (p) {
    return { id: p['Starting Point ID'], name: p['Name'], parent: p['Parent Starting Point'] || '' };
  });
  return { ok: true, version: API_VERSION, types: types, points: points };
}

function clip_(v, n) { return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); }

/** A booking request from the website form. Saved as "New" for the coordinator to confirm. */
function requestBooking_(req) {
  const r = req.request || {};
  if (r.website) return { ok: true }; // hidden field filled = a robot; pretend it worked
  const cache = CacheService.getScriptCache();
  const all = Number(cache.get('rb_all') || 0);
  if (all >= 60) throw new Error('Too many requests right now. Please message us on WhatsApp.');
  const name = clip_(r.name, 80), phone = clip_(r.phone, 30), digits = phone.replace(/\D/g, '');
  if (!name) throw new Error('Please type your name');
  if (digits.length < 7) throw new Error('Please type a valid phone number');
  const mine = Number(cache.get('rb_' + digits) || 0);
  if (mine >= 5) throw new Error('We already have your requests. We will contact you on WhatsApp.');
  const people = (Array.isArray(r.people) ? r.people : []).slice(0, 10).map(function (x) {
    return { name: clip_(x.name, 60), age: clip_(x.age, 3).replace(/\D/g, ''), level: clip_(x.level, 30) };
  }).filter(function (x) { return x.name; });
  if (!people.length) throw new Error('Please add who is skiing');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) ? r.date : '';
  if (!date) throw new Error('Please pick a date');
  if (date < todayStr_()) throw new Error('Please pick a date from today on');
  const types = records_('Session Types').filter(active_), points = records_('Starting Points').filter(active_);
  const typeId = types.some(function (t) { return t['Type ID'] === r.typeId; }) ? r.typeId : '';
  const pointId = points.some(function (p) { return p['Starting Point ID'] === r.pointId; }) ? r.pointId : '';
  const language = ['English', 'Arabic', 'French'].indexOf(r.language) >= 0 ? r.language : '';
  const L = layout_('Booking Requests', false);
  const rec = {
    'Received At': nowStr_(), 'Contact Name': name, 'Phone': phone, 'Preferred Date': date, 'Status': 'New',
    'Participants': people.map(function (x) { return x.name + ' (' + [x.age ? x.age + ' yrs' : '', x.level].filter(String).join(', ') + ')'; }).join('; '),
    'Notes': clip_(r.notes, 500),
    'Details JSON': JSON.stringify({ people: people, time: clip_(r.time, 5) })
  };
  if (typeId) rec['Session Type ID'] = typeId;
  if (pointId) rec['Starting Point ID'] = pointId;
  if (language) rec['Language'] = language;
  rec[L.key] = nextId_(L, TABLES['Booking Requests']);
  insert_(L, 'Booking Requests', rec, null);
  cache.put('rb_all', String(all + 1), 3600);
  cache.put('rb_' + digits, String(mine + 1), 3600);
  return { ok: true, id: rec[L.key] };
}
