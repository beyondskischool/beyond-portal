/* =====================================================================
   BEYOND PORTAL - API LOADER (paste once, deploy once)
   The real API lives in GitHub (api/Code.gs). This loader keeps a copy
   of it, checks GitHub for a newer version every few minutes, and runs it.
   New versions go live by themselves; no more pasting or redeploying.

   One-time setup:
   1. Replace everything in Code.gs with this file. Save.
   2. Run the function "setup" once and allow access when Google asks.
   3. Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy.
      The web app URL stays the same.
   ===================================================================== */

const LOADER = {
  SOURCE: 'https://raw.githubusercontent.com/beyondskischool/beyond-portal/main/api/Code.gs',
  CHECK_MINUTES: 1,   // how often to look for a new version (the API can change this itself: LOADER_CHECK_MINUTES)
  CHUNK: 8000         // stored in pieces (script properties hold 9 KB each)
};

function doGet(e) { return api_().doGet(e); }
function doPost(e) { return api_().doPost(e); }

/** Run once after pasting: downloads the API and shows its version. */
function setup() { const v = refresh_(true); Logger.log("API loaded: " + v); }
/** Run any time to load the newest version right away (instead of waiting a few minutes). */
function updateNow() { Logger.log('API loaded: ' + refresh_(true)); }
/** Setup helpers of the API, still runnable from the editor. */
function setupCodes() { api_().setupCodes(); }
function authorizeDrive() { api_().authorizeDrive(); }

let API_ = null;
function api_() {
  if (API_) return API_;
  const props = PropertiesService.getScriptProperties();
  const checked = Number(props.getProperty('SRC_CHECKED') || 0);
  const every = Number(props.getProperty('CHECK_MINUTES')) || LOADER.CHECK_MINUTES;
  if (!props.getProperty('SRC_PARTS') || Date.now() - checked > every * 60000) {
    try { refresh_(false); } catch (err) { console.error('API update check failed, using the saved copy: ' + err); }
  }
  API_ = compile_(read_(PropertiesService.getScriptProperties()));
  return API_;
}

/* Compiles the API in its own scope and hands back its entry points. */
function compile_(src) {
  if (!src) throw new Error('The API is not loaded yet. Run "setup" in the Apps Script editor.');
  return new Function(src + '\n;return { doGet: doGet, doPost: doPost, version: API_VERSION,' +
    ' setupCodes: typeof setupCodes === "function" ? setupCodes : function () {},' +
    ' authorizeDrive: typeof authorizeDrive === "function" ? authorizeDrive : function () {},' +
    ' checkMinutes: typeof LOADER_CHECK_MINUTES === "number" ? LOADER_CHECK_MINUTES : 0 };')();
}

function read_(props) {
  const all = props.getProperties(), n = Number(all.SRC_PARTS || 0);
  let src = '';
  for (let i = 0; i < n; i++) src += all['SRC_' + i] || '';
  return src;
}

/* Fetches the API from GitHub. A new version is saved only if it looks right and compiles. */
function refresh_(force) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(force ? 20000 : 1)) return 'busy';
  try {
    const props = PropertiesService.getScriptProperties();
    props.setProperty('SRC_CHECKED', String(Date.now()));
    const url = props.getProperty('SOURCE_URL') || LOADER.SOURCE; // SOURCE_URL can pin an older version if ever needed
    const res = UrlFetchApp.fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('GitHub answered ' + res.getResponseCode());
    const src = res.getContentText();
    if (src.indexOf('BEYOND PORTAL API') < 0) throw new Error('This does not look like the portal API');
    if (src === read_(props)) return 'no change';
    const mod = compile_(src); // throws if broken: the saved copy stays live
    const old = Number(props.getProperty('SRC_PARTS') || 0), parts = {};
    let n = 0;
    for (let i = 0; i < src.length; i += LOADER.CHUNK) parts['SRC_' + (n++)] = src.slice(i, i + LOADER.CHUNK);
    parts.SRC_PARTS = String(n);
    if (mod.checkMinutes > 0) parts.CHECK_MINUTES = String(mod.checkMinutes); // the API decides how often to look for the next version
    props.setProperties(parts);
    for (let i = n; i < old; i++) props.deleteProperty('SRC_' + i);
    return mod.version;
  } finally { lock.releaseLock(); }
}

/* Never called. It names the Google services the API uses, so Google asks for the right permissions. */
function scopes_() {
  SpreadsheetApp.openById('').insertSheet(''); DriveApp.getFileById('').makeCopy(''); DriveApp.getFileById('').getParents(); CacheService.getScriptCache(); LockService.getScriptLock();
  PropertiesService.getScriptProperties(); UrlFetchApp.fetch(''); Utilities.formatDate(new Date(), 'UTC', 'yyyy'); Logger.log('');
}
