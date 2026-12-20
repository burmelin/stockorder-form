// ============================================================
//  ORDER MANAGEMENT SYSTEM — Code.gs
//  Deployed automatically by GitHub Actions when merged into main
//  (see README → "Automatic Apps Script deploys"); don't edit it in the Apps Script editor
// ============================================================

// ─── CONFIGURATION ──────────────────────────────────────────
// Change these to match your business
var BUSINESS_NAME        = 'Burmelin';          // Your business name
var ORDERS_TAB_NAME      = 'Orders';               // Name for the new orders tab
var INVENTORY_SHEET_NAME = 'Palladium Stock';       // Palladium warehouse stock tab
var OLD_INVENTORY_SHEET_NAMES = ['Size Chart'];     // earlier name, still accepted
var RETAIL_STORES        = ['Bicasso 1', 'Bicasso 2', 'Bicasso Nana'];

// Passwords are NOT stored in this file (it's on GitHub). Set them in the Apps Script editor:
// Project Settings (⚙) → Script properties → EMPLOYEE_PASS, PASS_BICASSO_1, PASS_BICASSO_2, PASS_BICASSO_NANA, OWNER_PASS
// (or set/reset any of them from the sheet's Logins tab — see applyResetPassword)
var PASSWORD_PROPS   = PropertiesService.getScriptProperties().getProperties();
var EMPLOYEE_PASS    = PASSWORD_PROPS.EMPLOYEE_PASS || null;
var OWNER_PASS       = PASSWORD_PROPS.OWNER_PASS || null;   // opens the owner's Leave screen
var RETAIL_PASSWORDS = {
  'Bicasso 1':    PASSWORD_PROPS.PASS_BICASSO_1 || null,
  'Bicasso 2':    PASSWORD_PROPS.PASS_BICASSO_2 || null,
  'Bicasso Nana': PASSWORD_PROPS.PASS_BICASSO_NANA || null
};
// A password only matches when it has actually been set (an unset password never lets anyone in)
function isEmployee(p) { return !!EMPLOYEE_PASS && p === EMPLOYEE_PASS; }
function isStorePass(store, p) { return !!RETAIL_PASSWORDS[store] && p === RETAIL_PASSWORDS[store]; }
function isOwner(p) { return !!OWNER_PASS && p === OWNER_PASS; }

// ─── BOARD LOGIN (look only) ─────────────────────────────────
// The Board (the owner's partners) open stockorder-form.vercel.app/board/ and see the Office
// money pages, but can't change anything. Its password is BOARD_PASS (set it from the Logins
// tab, row "Board"). It must never be the same as another login's password: every check here
// goes by the password, so a Board password equal to the Office one would open everything.
// When it is the same as any other, the Board login simply doesn't work.
var BOARD_PASS = PASSWORD_PROPS.BOARD_PASS || null;
function otherPasswords() {
  return [EMPLOYEE_PASS, OWNER_PASS, RETAIL_PASSWORDS['Bicasso 1'], RETAIL_PASSWORDS['Bicasso 2'], RETAIL_PASSWORDS['Bicasso Nana']]
    .filter(function(x) { return !!x; });
}
function boardPass() { return BOARD_PASS && otherPasswords().indexOf(BOARD_PASS) === -1 ? BOARD_PASS : null; }
function isBoard(p) { var bp = boardPass(); return !!bp && p === bp; }
// The Office or the Board: may READ the Office pages (leave list, Needs you). Never for changes.
function isOfficeViewer(b) { return !!b && (isOwner(b.auth) || (b.authStore === 'Board' && isBoard(b.auth))); }

// ─── RESET A PASSWORD FROM THE SHEET ────────────────────────
// Optional "Logins" tab: a "Login" column (Palladium, Bicasso 1, …) and a "Reset Password" column.
// Type a new password in Reset Password, then log in with it: it becomes the real password
// (saved in Script properties like the others) and the cell is cleared. Devices still using
// the old password are asked to log in again on their next request.
var LOGINS_SHEET = 'Logins';
var PASSWORD_PROP_OF = { 'Palladium': 'EMPLOYEE_PASS', 'Bicasso 1': 'PASS_BICASSO_1',
                         'Bicasso 2': 'PASS_BICASSO_2', 'Bicasso Nana': 'PASS_BICASSO_NANA', 'Owner': 'OWNER_PASS',
                         'Board': 'BOARD_PASS' };
var RESET_MIN_LENGTH = 6;

// null = no reset for this login and password; {ok:true} = applied; {error} = refused
function applyResetPassword(login, typed) {
  if (!typed || !PASSWORD_PROP_OF[login]) return null;
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(LOGINS_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return null;
  var data = sheet.getDataRange().getValues();
  var head = data[0].map(function(h) { return String(h).trim().toLowerCase(); });
  var loginCol = head.indexOf('login'), resetCol = head.indexOf('reset password');
  if (loginCol < 0 || resetCol < 0) return null;            // column is optional
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][loginCol]).trim() !== login) continue;
    var wanted = String(data[r][resetCol]);
    if (!wanted || typed !== wanted) return null;
    if (wanted.length < RESET_MIN_LENGTH) {
      return { error: 'The new password typed in the sheet needs at least ' + RESET_MIN_LENGTH + ' characters' };
    }
    // The Board password can't be the same as another login's (see BOARD LOGIN)
    if ((login === 'Board' && otherPasswords().indexOf(wanted) !== -1) || (login !== 'Board' && BOARD_PASS && wanted === BOARD_PASS)) {
      return { error: 'This password is already used by another login. Type a different one in the Logins tab.' };
    }
    var lock = LockService.getScriptLock();
    try { lock.waitLock(25000); } catch (e) { return { error: 'Server busy — please try again.' }; }
    try {
      PropertiesService.getScriptProperties().setProperty(PASSWORD_PROP_OF[login], wanted);
      if (login === 'Palladium') EMPLOYEE_PASS = wanted;
      else if (login === 'Owner') OWNER_PASS = wanted;
      else if (login === 'Board') BOARD_PASS = wanted;
      else RETAIL_PASSWORDS[login] = wanted;
      sheet.getRange(r + 1, resetCol + 1).clearContent();
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    return { ok: true };
  }
  return null;
}
// ────────────────────────────────────────────────────────────

// Palladium's stock tab, by its current name or the old one (names compared without stray spaces)
function getPalladiumSheet(ss) {
  var wanted = [INVENTORY_SHEET_NAME].concat(OLD_INVENTORY_SHEET_NAMES);
  var sheets = ss.getSheets();
  for (var w = 0; w < wanted.length; w++) {
    for (var i = 0; i < sheets.length; i++) {
      if (sheets[i].getName().trim() === wanted[w]) return sheets[i];
    }
  }
  return null;
}

// ─── WEB APP ENTRY POINT ─────────────────────────────────────
// Now doubles as a JSON API for the Vercel-hosted frontend.
//   GET  ?action=getBusinessName | getInventory     → JSON
//   POST {action:'getOrders'|'submitOrder'|...}      → JSON
// Falls back to serving the old HTML pages if no action is given.
function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : '';
  if (action) return handleApi(action, e.parameter, null);

  // Old Apps Script links are disabled — redirect everyone to the new Vercel site
  return HtmlService.createHtmlOutput(
    '<meta http-equiv="refresh" content="0; url=https://stockorder-form.vercel.app">'
    + '<style>body{font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f0f2f5}'
    + '.box{text-align:center;padding:40px;background:#fff;border-radius:16px;box-shadow:0 2px 20px rgba(0,0,0,.1)}'
    + 'h2{color:#1a1a2e;margin-bottom:10px}p{color:#666;margin-bottom:20px}'
    + 'a{background:#4f46e5;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:700}'
    + '</style>'
    + '<div class="box"><h2>This link has moved</h2>'
    + '<p>Please use the new link below.</p>'
    + '<a href="https://stockorder-form.vercel.app">Go to Burmelin Office</a></div>'
  ).setTitle('Moved').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// POST entry — body is JSON: { action: '...', ...payload }
function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) {}
  return handleApi(body.action, body, body);
}

// Wrap any value as a JSON response (readable cross-origin by the Vercel site)
function jsonOut(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

// Reading stock, sales or history needs a logged-in store or Palladium. The app sends the
// login with every request as auth/authStore (in the request body, never in a link).
var READ_ACTIONS = { getInventory: 1, getAllRetailStock: 1, getStoreStock: 1, getStoreBundle: 1,
                     getSalesToday: 1, getStockHistory: 1, getSalesReport: 1 };
var OWNER_READS = { getInventory: 1, getStockHistory: 1 };   // the owner's Palladium Stock tab (recount)
function isLoggedIn(b) { return !!b && (isEmployee(b.auth) || isStorePass(b.authStore, b.auth)); }

// ─── 30-DAY SIGN-IN TOKENS ───────────────────────────────────
// After logging in, a phone keeps a signed token instead of the password:
//   "v1.<base64 {l: login, t: issued ms, f: password fingerprint}>.<HMAC signature>"
// The secret lives in Script properties (TOKEN_SECRET, created on first use). A token is
// renewed when it's over a day old, so a phone in daily use stays signed in; one unused for
// 30 days must log in again. Changing that login's password changes the fingerprint, which
// signs every phone using the old password out.
var TOKEN_DAYS = 30;
var DAY_MS = 24 * 60 * 60 * 1000;
var LOGIN_ACTIONS = { verifyRetailStore: 1, getOrders: 1, verifyOwner: 1, verifyBoard: 1 };  // getOrders is Palladium's login

function passwordOf(login) {
  return login === 'Palladium' ? EMPLOYEE_PASS : login === 'Owner' ? OWNER_PASS : login === 'Board' ? boardPass()
       : (RETAIL_PASSWORDS[login] || null);
}
var tokenSecret_ = null;
function tokenSecret() {
  if (tokenSecret_) return tokenSecret_;
  tokenSecret_ = PASSWORD_PROPS.TOKEN_SECRET || null;
  if (!tokenSecret_) {
    var lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      var props = PropertiesService.getScriptProperties();
      tokenSecret_ = props.getProperty('TOKEN_SECRET');
      if (!tokenSecret_) {
        tokenSecret_ = Utilities.getUuid() + Utilities.getUuid();
        props.setProperty('TOKEN_SECRET', tokenSecret_);
      }
    } finally { lock.releaseLock(); }
  }
  return tokenSecret_;
}
function tokenSign(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, tokenSecret()));
}
function passwordFingerprint(password) { return tokenSign('pw|' + password).slice(0, 16); }

function issueToken(login) {
  var password = passwordOf(login);
  if (!password) return null;
  var head = 'v1.' + Utilities.base64EncodeWebSafe(JSON.stringify({ l: login, t: Date.now(), f: passwordFingerprint(password) }));
  return head + '.' + tokenSign(head);
}
// {l, t} for a valid token, otherwise null
function readToken(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  if (tokenSign(parts[0] + '.' + parts[1]) !== parts[2]) return null;
  var s;
  try { s = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[1])).getDataAsString()); } catch (e) { return null; }
  if (!s || !s.l || !(s.t > 0) || Date.now() - s.t > TOKEN_DAYS * DAY_MS) return null;
  var password = passwordOf(s.l);
  if (!password || passwordFingerprint(password) !== s.f) return null;
  return { l: s.l, t: s.t };
}
// The login a successful login action was for
var LOYVERSE_NOW = { sellRetailStock: 1, sellRetailStockBatch: 1, transferStock: 1, addRetailStockItem: 1, addRetailStockItems: 1 };
function loginOfAction(action, body) {
  return action === 'getOrders' ? 'Palladium' : action === 'verifyOwner' ? 'Owner' : action === 'verifyBoard' ? 'Board'
       : (body && body.storeName);
}

// ─── LOCK A LOGIN AFTER TOO MANY WRONG PASSWORDS ─────────────
// Like the leave PIN: after 5 wrong passwords in a row for one login (a shop, Palladium or the
// Owner), that login refuses every password, right or wrong, for 10 minutes after the last wrong
// one, so nobody can keep guessing. Phones that are already logged in use their token and are
// not affected. Bicasso 1 and Bicasso 2 share one lock (the "Burmelin" login screen tries both
// passwords, so one wrong password there counts twice: 10 tries = 5 wrong passwords).
var LOGIN_TRIES     = 5;
var LOGIN_LOCK_SECS = 600;
// Palladium screens that send the Palladium password with the request
var PALLADIUM_PASS_ACTIONS = { sendInvoice: 1, deleteOrder: 1, editOrderItems: 1, markDone: 1, generateMasterSheet: 1 };

function loginLockKey(login)   { return 'loginfail:' + (SHARED_STOCK[login] ? SHARED_SHOP : login); }
function loginLockTries(login) { return SHARED_STOCK[login] ? LOGIN_TRIES * 2 : LOGIN_TRIES; }
function loginLockName(login)  {
  return SHARED_STOCK[login] ? SHARED_SHOP : login === 'Owner' ? 'the Office login' : login === 'Board' ? 'the Board login' : login;
}

// The password a request types for a login: { login, password, isLogin }, or null when it
// carries none (a phone with a token sends no password). isLogin: a login screen, where the
// password may also be a new one typed in the Logins tab, so the check itself happens later.
function passwordTry(action, params, body) {
  if (action === 'getOrders') {
    var p = params && params.password;
    return p == null ? null : { login: 'Palladium', password: String(p), isLogin: true };
  }
  if (!body) return null;
  if (action === 'verifyOwner' && body.password != null) return { login: 'Owner', password: String(body.password), isLogin: true };
  if (action === 'verifyBoard' && body.password != null) return { login: 'Board', password: String(body.password), isLogin: true };
  if (action === 'verifyRetailStore' && body.password != null && RETAIL_STORES.indexOf(body.storeName) !== -1) {
    return { login: body.storeName, password: String(body.password), isLogin: true };
  }
  if (PALLADIUM_PASS_ACTIONS[action] && body.password != null) return { login: 'Palladium', password: String(body.password), isLogin: false };
  if (!body.token && body.auth) {
    // an unknown login name is checked as Palladium, as isLoggedIn does
    var login = PASSWORD_PROP_OF[body.authStore] ? body.authStore : 'Palladium';
    return { login: login, password: String(body.auth), isLogin: false };
  }
  return null;
}

// null = go ahead; otherwise the answer to send (locked, or server busy).
// countIt: add one wrong try (done before the check on login screens, cleared when it succeeds).
function holdLoginTry(login, countIt) {
  var cache = CacheService.getScriptCache(), key = loginLockKey(login);
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var n = parseInt(cache.get(key), 10) || 0;
    if (n >= loginLockTries(login)) {
      return { success: false, showError: true, locked: true,
               error: 'Too many wrong passwords for ' + loginLockName(login) + '. Wait 10 minutes, then try again.' };
    }
    if (countIt) cache.put(key, String(n + 1), LOGIN_LOCK_SECS);
    return null;
  } finally { lock.releaseLock(); }
}
function clearLoginTries(login) { CacheService.getScriptCache().remove(loginLockKey(login)); }

// Central API router — maps an action name to the existing functions
function handleApi(action, params, body) {
  // A token stands in for the password: the functions below still receive auth/password as before
  var renewFor = null;
  var typed = passwordTry(action, params, body);
  if (typed) {
    var wrong = !typed.isLogin && passwordOf(typed.login) !== typed.password;
    var held = holdLoginTry(typed.login, typed.isLogin || wrong);   // login screens count first, cleared on success
    if (held) return jsonOut(held);
    if (wrong) {
      return jsonOut(PALLADIUM_PASS_ACTIONS[action] ? { success: false, error: 'Wrong password.' }
                                                    : { success: false, error: 'Please log out and log in again.', needLogin: true });
    }
  }
  if (body && body.token) {
    var who = readToken(body.token);
    if (!who) return jsonOut({ success: false, error: 'Please log out and log in again.', needLogin: true });
    var password = passwordOf(who.l);
    body.auth = password; body.authStore = who.l;
    if (body.password == null) body.password = password;
    if (Date.now() - who.t > DAY_MS) renewFor = who.l;
  } else if (body && body.auth && body.authStore && passwordOf(body.authStore) === body.auth) {
    renewFor = body.authStore;   // a phone still saving the password: switch it to a token
  }
  if ((READ_ACTIONS[action] || action === 'submitOrder') && !isLoggedIn(body) && !(OWNER_READS[action] && body && isOwner(body.auth))) {
    return jsonOut({ success: false, error: 'Please log out and log in again.', needLogin: true });
  }
  // Since 18 Nov 2026 shop stock is kept only in Loyverse: nothing (shop or Palladium phone, old
  // or new app) may change the old Bicasso 1 / Bicasso 2 / Nana Stock tabs any more
  if (LOYVERSE_NOW[action]) {
    return jsonOut({ success: false, error: 'Shop stock is kept in Loyverse now. Close the app and open it again to get the new version.' });
  }
  var out;
  switch (action) {
    case 'getBusinessName': out = BUSINESS_NAME; break;
    case 'getInventory':    out = getInventory(); break;
    case 'getOrders':       out = getOrders(params.password); break;
    case 'submitOrder':     out = submitOrder(body.order, body); break;
    case 'sendInvoice':     out = sendInvoice(body.orderId, body.password); break;
    case 'deleteOrder':     out = deleteOrder(body.orderId, body.password); break;
    case 'editOrderItems':  out = editOrderItems(body.orderId, body.newItems, body.password); break;
    case 'markDone':             out = markDone(body.orderId, body.password); break;
    // The Vercel server, adding a Burmelin delivery to Loyverse with the Palladium login's token
    case 'loyverseClaim':        out = loyverseClaim(body, body.orderId); break;
    case 'loyverseResult':       out = loyverseResult(body, body.orderId, body.result); break;
    // Moving pieces between Burmelin and Nana: the Vercel server claims and reports (shop login token)
    case 'transferClaim':        out = transferClaim(body, body.transferId, body.lines); break;
    case 'transferResult':       out = transferResult(body, body.transferId, body.result); break;
    case 'transferList':         out = transferList(body); break;
    case 'recountList':          out = recountList(body); break;
    case 'recountSubmit':        out = recountSubmit(body, body.recountId, body.lines, body.countedBy); break;
    case 'ownerRecountStart':    out = ownerRecountStart(body, body.recountId, body.shop, body.lines, body.note); break;
    case 'ownerRecountClaim':    out = ownerRecountClaim(body, body.recountId); break;
    case 'ownerRecountResult':   out = ownerRecountResult(body, body.recountId, body.result); break;
    case 'ownerRecountClose':    out = ownerRecountClose(body, body.recountId, body.again); break;
    case 'ownerNeedsYou':        out = ownerNeedsYou(body); break;
    case 'ownerByHandDone':      out = ownerByHandDone(body, body.orderId); break;
    // Finance Refresh (owner token): take paid website orders off Palladium stock right away
    case 'websiteStockOff':      out = (body && isOwner(body.auth)) ? websiteStockOff() : { success: false, error: 'Owner login required.', needLogin: true }; break;
    case 'getAllRetailStock':     out = getAllRetailStock(); break;
    case 'getStoreStock':        out = getRetailStock(body && body.storeName); break;
    case 'getSalesToday':        out = getSalesToday(body && body.storeName); break;
    case 'verifyRetailStore':    out = verifyRetailStore(body.storeName, body.password, body.withData); break;
    case 'getStoreBundle':       out = getStoreBundle(body && body.storeName); break;
    case 'generateMasterSheet':  out = generateMasterSheet(body.password, body.targets, body.retail); break;
    case 'getStockHistory':      out = getStockHistory(body, body.store, body.productId); break;
    case 'getSalesReport':       out = getSalesReport(body, body.days); break;
    case 'verifyOwner':          out = verifyOwner(body.password); break;
    case 'verifyBoard':          out = verifyBoard(body.password); break;
    // Which login a token is for (the finance server asks, e.g. for the Palladium cash drawer)
    case 'palladiumSell':        out = palladiumSell(body, body.items, body.saleId); break;
    case 'palladiumCounters':    out = palladiumCounters(body); break;
    case 'palladiumRecount':     out = palladiumRecount(body, body.lines, body.reason, body.note, body.countedBy, body.recountId); break;
    case 'palladiumAddItem':     out = palladiumAddItem(body, body.pid, body.name, body.lines, body.note, body.countedBy, body.addId); break;
    case 'whoAmI':               out = (body && body.token && body.authStore) ? { success: true, login: body.authStore } : { success: false, error: 'Please log in again.', needLogin: true }; break;
    case 'leaveStaffList':       out = leaveStaffList(body); break;
    case 'leaveSignIn':          out = leaveSignIn(body, body.staffId, body.pin); break;
    case 'leaveMine':            out = leaveMine(body); break;
    case 'leaveRequest':         out = leaveRequest(body, body.type, body.dates, body.reason, body.half); break;
    case 'leaveCancel':          out = leaveCancel(body, body.requestId); break;
    case 'ownerLeave':           out = ownerLeave(body); break;
    case 'ownerDecideLeave':     out = ownerDecideLeave(body, body.requestId, body.decision, body.note); break;
    case 'ownerAddLeave':        out = ownerAddLeave(body, body.staffId, body.type, body.dates, body.reason, body.half); break;
    case 'ownerEditLeave':       out = ownerEditLeave(body, body.requestId, body.staffId, body.type, body.dates, body.reason, body.half); break;
    case 'ownerRemoveLeave':     out = ownerRemoveLeave(body, body.requestId); break;
    case 'ownerSaveStaff':       out = ownerSaveStaff(body, body.staff); break;
    case 'ownerDeleteStaff':     out = ownerDeleteStaff(body, body.id); break;
    default:                     out = { success: false, error: 'Unknown action: ' + action };
  }
  if (typed && typed.isLogin && out && out.success === true) clearLoginTries(typed.login);
  // Hand the phone a (new) token after a password login, a switch-over, or a renewal
  if (!renewFor && !(body && body.token) && LOGIN_ACTIONS[action]) renewFor = loginOfAction(action, body);
  if (renewFor && out && typeof out === 'object' && out.success === true) {
    var token = issueToken(renewFor);
    if (token) out._token = token;
  }
  ensureBackupTrigger();
  ensureStatementEmailTrigger();
  ensureWebsiteStockTrigger();
  return jsonOut(out);
}

// ─── GET BUSINESS NAME (called by HTML pages) ─────────────────
function getBusinessName() {
  return BUSINESS_NAME;
}

// ─── GET INVENTORY (called by Customer form on load) ──────────
// Reads your sheet live so the form always shows current stock.
// Sheet columns: A=ID, B=ProductID, C=Category, D=Color, E=Size, F=Stock
function getInventory() {
  try {
    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = getPalladiumSheet(ss);
    if (!sheet) return { success: false, error: 'Palladium stock tab not found ("' + INVENTORY_SHEET_NAME + '").' };

    var data       = sheet.getDataRange().getValues();
    var inventory  = {};   // productId → { "Color X": { size: stock } }
    var categories = {};   // productId → category label

    // Find the header row (the row containing "Product ID" in column B)
    var dataStart = 1;
    for (var h = 0; h < data.length; h++) {
      if (String(data[h][1]).trim().toLowerCase() === 'product id') {
        dataStart = h + 1; // start reading from the row after headers
        break;
      }
    }

    for (var r = dataStart; r < data.length; r++) {
      var row       = data[r];
      var productId = String(row[1]).trim();
      var category  = String(row[2]).trim();
      var color     = String(row[3]).trim();
      var size      = String(row[4]).trim();
      var stock     = parseInt(row[5]);
      if (isNaN(stock)) stock = 0;

      if (!productId || !color || !size) continue;

      var colorKey = 'Color ' + color;

      if (!inventory[productId]) {
        inventory[productId] = {};
        categories[productId] = category;
      }
      if (!inventory[productId][colorKey]) inventory[productId][colorKey] = {};
      if (inventory[productId][colorKey][size] === undefined) inventory[productId][colorKey][size] = stock;
    }

    // Build groups from categories (preserves insertion order)
    var groupMap = {};
    var groupOrder = [];
    Object.keys(categories).forEach(function(pid) {
      var cat = categories[pid];
      if (!groupMap[cat]) { groupMap[cat] = []; groupOrder.push(cat); }
      groupMap[cat].push(pid);
    });
    var groups = groupOrder.map(function(cat) {
      return { label: cat, products: groupMap[cat] };
    });

    return { success: true, inventory: inventory, groups: groups };

  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

// ─── SUBMIT ORDER (called from Customer form) ─────────────────
// Dates are written as real dates with a fixed day/month/year format, so Sheets never guesses
// (a text '02/06/2026' was being read as 6 Feb). Read back, they become 'dd/MM/yyyy HH:mm' text.
var DATE_FMT = 'dd/MM/yyyy HH:mm';
function writeStamp(range, value) {
  if (value instanceof Date) range.setValue(value).setNumberFormat(DATE_FMT); else range.setValue(value);
}
function cellDateText(v) {
  return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), DATE_FMT) : String(v || '');
}

// orderData.orderToken: sent again unchanged on a retry, so a resend can't create a second order
// Only a logged-in shop or Palladium can order (handleApi checks). A shop always orders for
// itself, whatever the request says. No email goes to the "customer": anyone could type any
// address there, which would let strangers send mail from this Gmail.
function submitOrder(orderData, b) {
  orderData = orderData || {};
  if (b && !isEmployee(b.auth) && RETAIL_STORES.indexOf(b.authStore) > -1) {
    // Bicasso 1 and Bicasso 2 are one shop, "Burmelin", since 18 Nov 2026: its orders go to Burmelin
    var shop = SHARED_STOCK[b.authStore] ? SHARED_SHOP : b.authStore;
    orderData.shopName = shop;
    orderData.customerName = shop;
  }
  orderData.customerEmail = '';
  var items = orderData.items || [];
  if (!items.length) return { success: false, error: 'No items in the order.' };
  var token = String(orderData.orderToken || '');
  var cache = CacheService.getScriptCache();
  var lock  = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  var orderId, dateStr;
  try {
    if (token) {
      var prevId = cache.get('order:' + token);
      if (prevId) return { success: true, orderId: prevId, alreadyDone: true };
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var ordersSheet = ss.getSheetByName(ORDERS_TAB_NAME);

    // Create Orders tab if it doesn't exist
    if (!ordersSheet) {
      ordersSheet = ss.insertSheet(ORDERS_TAB_NAME);
      var headers = [['Order ID','Date','Customer Name','Customer Email',
                      'Customer Phone','Notes','Items (JSON)','Total Qty',
                      'Status','Invoice Sent At','Completed At','Order Type','Shop Name']];
      ordersSheet.getRange(1, 1, 1, 13).setValues(headers);
      ordersSheet.getRange(1, 1, 1, 13).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff');
      ordersSheet.setFrozenRows(1);
      ordersSheet.setColumnWidth(7, 300); // Items column wider
    }

    // Order ID: ORD-YYMMDD-XXXX, never reusing an existing one
    var now      = new Date();
    var tz       = Session.getScriptTimeZone();
    var datePart = Utilities.formatDate(now, tz, 'yyMMdd');
    dateStr      = Utilities.formatDate(now, tz, 'dd/MM/yyyy HH:mm');
    var taken = {};
    if (ordersSheet.getLastRow() > 1) {
      ordersSheet.getRange(2, 1, ordersSheet.getLastRow() - 1, 1).getValues()
        .forEach(function(r) { taken[String(r[0])] = true; });
    }
    do { orderId = 'ORD-' + datePart + '-' + Math.floor(1000 + Math.random() * 9000); } while (taken[orderId]);

    var totalQty = items.reduce(function(sum, i) { return sum + (parseInt(i.qty) || 0); }, 0);
    var row = ordersSheet.getLastRow() + 1;
    ordersSheet.getRange(row, 1, 1, 13).setValues([[
      orderId, now,
      orderData.customerName  || '',
      orderData.customerEmail || '',
      orderData.customerPhone || '',
      orderData.notes         || '',
      JSON.stringify(items), totalQty, 'Pending', '', '',
      orderData.orderType || 'customer',
      orderData.shopName  || ''
    ]]);
    ordersSheet.getRange(row, 2).setNumberFormat(DATE_FMT);
    ordersSheet.getRange(row, 9).setBackground('#fef9c3'); // Pending = yellow
    SpreadsheetApp.flush();
    if (token) cache.put('order:' + token, orderId, 21600);
  } catch (err) {
    return { success: false, error: err.toString() };
  } finally {
    lock.releaseLock();
  }

  // Emails after the lock is released, so they never hold up other requests
  try { notifyOwner(orderData, orderId, dateStr); } catch(e) {}
  return { success: true, orderId: orderId };
}

// ─── GET ALL ORDERS (called from Employee dashboard) ──────────
function getOrders(password) {
  if (!isEmployee(password)) {
    var reset = applyResetPassword('Palladium', password);
    if (reset && reset.error) return { success: false, error: reset.error, showError: true };
    if (!reset) return { success: false, error: 'Wrong password. Please try again.' };
  }
  try {
    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(ORDERS_TAB_NAME);

    if (!sheet || sheet.getLastRow() < 2) {
      return { success: true, orders: [] };
    }

    var numRows = sheet.getLastRow() - 1;
    var numCols = sheet.getLastColumn();
    var data    = sheet.getRange(2, 1, numRows, numCols).getValues();

    var orders = [];
    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      if (!row[0]) continue; // skip empty rows
      orders.push({
        orderId      : row[0],
        date         : cellDateText(row[1]),
        customerName : row[2],
        customerEmail: row[3],
        customerPhone: row[4],
        notes        : row[5],
        items        : JSON.parse(row[6] || '[]'),
        totalQty     : row[7],
        status       : row[8] || 'Pending',
        invoiceSent  : cellDateText(row[9]),
        completed    : cellDateText(row[10]),
        orderType    : row[11] || 'customer',
        shopName     : row[12] || '',
        loyverse     : String(row[13] || '')   // Burmelin deliveries: To add / Adding / Added / Failed
      });
    }

    // Sort: Pending first, then Invoiced, then Completed
    var order = { 'Pending': 0, 'Invoiced': 1, 'Completed': 2 };
    orders.sort(function(a, b) {
      return (order[a.status] || 0) - (order[b.status] || 0);
    });

    return { success: true, orders: orders };

  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

// ─── MARK ORDER AS INVOICED (called after employee prints invoice) ────
function sendInvoice(orderId, password) {
  if (!isEmployee(password)) {
    return { success: false, error: 'Wrong password.' };
  }
  try {
    var order = findOrder(orderId);
    if (!order) return { success: false, error: 'Order not found: ' + orderId };

    var sentAt = new Date();
    updateOrderRow(orderId, { status: 'Invoiced', invoiceSent: sentAt });

    return { success: true };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

// ─── DELETE ORDER (called from Employee dashboard) ────────────
function deleteOrder(orderId, password) {
  if (!isEmployee(password)) {
    return { success: false, error: 'Wrong password.' };
  }
  // Same lock as Done / edit, so an order can't be deleted while it is being completed
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(ORDERS_TAB_NAME);
    if (!sheet || sheet.getLastRow() < 2) return { success: false, error: 'No orders found.' };

    var cols = Math.min(14, sheet.getLastColumn());
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols).getValues();
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][0]) === String(orderId)) {
        // A sent order already took stock off Palladium (and may have added it to a shop in
        // Loyverse): deleting its row would leave no record of where those pieces went.
        if (String(data[i][8]) === 'Completed') return { success: false, error: 'This order was already sent, so it can no longer be deleted.' };
        var lv = String(data[i][13] || '');
        if (/^(Adding|Added)/.test(lv)) return { success: false, error: 'This order is being added to the shop\'s stock, so it can no longer be deleted.' };
        sheet.deleteRow(i + 2);
        return { success: true };
      }
    }
    return { success: false, error: 'Order not found.' };
  } catch (err) {
    return { success: false, error: err.toString() };
  } finally {
    lock.releaseLock();
  }
}

// ─── EDIT ORDER ITEMS (called from Employee dashboard) ───────
function editOrderItems(orderId, newItems, password) {
  if (!isEmployee(password)) {
    return { success: false, error: 'Wrong password.' };
  }
  if (!newItems || !newItems.length) return { success: false, error: 'An order must keep at least one item.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(ORDERS_TAB_NAME);
    if (!sheet || sheet.getLastRow() < 2) return { success: false, error: 'Orders sheet not found.' };

    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 11).getValues();
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][0]) === String(orderId)) {
        // Completed orders already moved stock; their items must match what was sent
        if (String(data[i][8]) === 'Completed') return { success: false, error: 'This order is already completed and can no longer be edited.' };
        var r        = i + 2;
        var totalQty = newItems.reduce(function(s, item) { return s + (parseInt(item.qty) || 0); }, 0);
        sheet.getRange(r, 7, 1, 2).setValues([[JSON.stringify(newItems), totalQty]]);
        return { success: true, totalQty: totalQty };
      }
    }
    return { success: false, error: 'Order not found.' };
  } catch (err) {
    return { success: false, error: err.toString() };
  } finally {
    lock.releaseLock();
  }
}

// ─── MARK ORDER DONE (called from Employee dashboard) ─────────
function markDone(orderId, password) {
  if (!isEmployee(password)) {
    return { success: false, error: 'Wrong password.' };
  }
  // One completion at a time, so a retry can't pass the "Completed" guard while the first is still running
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var order = findOrder(orderId);
    if (!order) return { success: false, error: 'Order not found: ' + orderId };

    // ── GUARD: if already completed, do nothing (prevents double deduction) ──
    if (order.status === 'Completed') {
      return { success: true, warnings: [], alreadyCompleted: true };
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var lines = order.items.map(function(it) {
      return {
        pid: String(it.lp || it.product || '').trim(),
        col: String(it.lc || (it.color || '').replace(/^Color\s*/i, '')).trim(),
        sz:  String(it.ls || it.size || '').trim(),
        qty: parseInt(it.qty) || 0,
        label: it.product + ' | ' + it.color + ' | ' + it.size
      };
    });
    // Every order leaves Palladium's stock. Since 18 Nov 2026 the shops' stock is in Loyverse, so
    // nothing is written to the old shop tabs: a Burmelin or Nana delivery is added to that store in
    // Loyverse by the app right after this (see loyverseClaim).
    var changes = [];
    var deducted = deductItemsFromWholesale(ss, order.items, lines, changes);
    if (deducted.short.length) {
      // Nothing was changed: the order stays Pending until it is fixed (Edit) or the stock recounted
      return { success: false, short: deducted.short,
        error: 'Not sent — Palladium does not have enough of: ' + deducted.short.join('; ') +
               '. Nothing was changed. Fix the order (Edit) or recount the stock, then try again.' };
    }
    var warnings = deducted.warnings;
    var dest = order.orderType === 'store' && order.shopName ? order.shopName : (order.customerName || 'customer');
    changes.forEach(function(c) { c.action = 'Sent to ' + dest; });
    logHistory(ss, changes, '', orderId, 'Palladium');

    // Mark as Completed — also record the invoice timestamp if not already set
    var doneAt  = new Date();
    var updates = { status: 'Completed', completed: doneAt };
    var lvNext = loyverseNext(order);
    if (lvNext) updates.loyverse = lvNext;
    if (!order.invoiceSent) updates.invoiceSent = doneAt;
    updateOrderRow(orderId, updates);

    // Save final confirmed items to Sent Orders sheet
    try { saveSentOrder(ss, order, doneAt); } catch(e) {}

    SpreadsheetApp.flush();
    return { success: true, warnings: warnings, loyverse: lvNext || '' };

  } catch (err) {
    return { success: false, error: err.toString() };
  } finally {
    lock.releaseLock();
  }
}

// ─── BURMELIN DELIVERIES INTO LOYVERSE ────────────────────────
// Since 18 Nov 2026 the shops' stock is kept in Loyverse. When Palladium taps Done on a Burmelin
// order (or an older Bicasso 1 / Bicasso 2 order), the Orders tab's Loyverse column (N) says
// "To add"; the Vercel server (POST /api/shop-stock) then claims the order here, adds the
// pieces to the Burmelin store in Loyverse, and reports back:
//   To add -> Adding <time> -> Added <time> · N pcs      (or Failed: <reason>, which can be retried)
// A claimed order can't be claimed again while it is being added or once it is added, so a
// double tap or a retry never adds the same delivery twice.
// Nana deliveries go to the Nana store the same way since 4 Dec 2026 (Nana was counted on 20 Nov).
// Older Nana orders still say "Add by hand" and are never claimed, so nothing is added twice.
function loyverseStore(order) {
  if (!order || order.orderType !== 'store') return '';
  var shop = String(order.shopName || '');
  if (shop === SHARED_SHOP || SHARED_STOCK[shop]) return 'burmelin';
  if (shop === 'Bicasso Nana') return 'nana';
  return '';
}
function loyverseNext(order) { return loyverseStore(order) ? 'To add' : ''; }
function loyverseLines(order) {
  var byKey = {}, out = [];
  (order.items || []).forEach(function(it) {
    var pid = String(it.lp || it.product || '').trim();
    var col = String(it.lc || String(it.color || '').replace(/^Color\s*/i, '')).trim();
    var sz  = String(it.ls || it.size || '').trim();
    var qty = parseInt(it.qty) || 0;
    if (!pid || qty <= 0) return;
    var k = pid + '|' + col + '|' + sz;
    if (!byKey[k]) { byKey[k] = { pid: pid, col: col, sz: sz, qty: 0, label: pid + ' · Colour ' + col + ' · Size ' + sz }; out.push(byKey[k]); }
    byKey[k].qty += qty;
  });
  return out;
}
function loyverseStamp() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM HH:mm'); }

function loyverseClaim(b, orderId) {
  if (!b || !isEmployee(b.auth)) return { success: false, error: 'Only Palladium can add deliveries to Loyverse.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var order = findOrder(orderId);
    if (!order) return { success: false, error: 'Order not found: ' + orderId };
    if (order.status !== 'Completed') return { success: false, error: 'Mark the order Done first.' };
    var store = loyverseStore(order);
    if (!store) return { success: false, error: 'Only Burmelin and Nana deliveries are added to Loyverse.' };
    var now = order.loyverse;
    if (/^Added/.test(now)) return { success: false, already: true, error: 'Already added to Loyverse (' + now + ').' };
    if (/^Adding/.test(now)) return { success: false, busy: true, error: 'Already being added (' + now + '). If it stays like this, check ' + (store === 'nana' ? 'Nana' : 'Burmelin') + ' in Loyverse.' };
    if (now && now !== 'To add' && !/^Failed/.test(now)) return { success: false, error: 'Not set to be added to Loyverse.' };
    // A server from before Nana deliveries would add a Nana order to Burmelin: it must say it knows stores
    if (store !== 'burmelin' && !b.stores) return { success: false, error: 'Please try again in a few minutes (the app is being updated).' };
    var lines = loyverseLines(order);
    if (!lines.length) return { success: false, error: 'The order has no pieces.' };
    updateOrderRow(orderId, { loyverse: 'Adding ' + loyverseStamp() });
    SpreadsheetApp.flush();
    return { success: true, orderId: String(order.orderId), shop: store === 'nana' ? 'Bicasso Nana' : SHARED_SHOP, store: store, lines: lines };
  } finally { lock.releaseLock(); }
}

// result: { ok: true, pcs: 12, missing: ['T9027 · Colour 3 · Size 50 ×2'] } or { ok: false, error: '…' }
function loyverseResult(b, orderId, result) {
  if (!b || !isEmployee(b.auth)) return { success: false, error: 'Only Palladium can add deliveries to Loyverse.' };
  result = result || {};
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var order = findOrder(orderId);
    if (!order) return { success: false, error: 'Order not found: ' + orderId };
    if (!/^Adding/.test(order.loyverse)) return { success: false, error: 'This order is not being added (' + (order.loyverse || 'nothing') + ').' };
    var text;
    if (result.ok) {
      var missing = (result.missing || []).map(String).slice(0, 20);
      var pcs = parseInt(result.pcs) || 0;
      // Nothing matched (19 Dec 2026: FD9042 had no colours/sizes in Loyverse, the sheet said
      // "Added · 0 pcs" and nobody noticed): say "Nothing added", not "Added".
      text = (pcs === 0 && missing.length ? 'Nothing added ' : 'Added ') + loyverseStamp() + ' · ' + pcs + ' pcs'
           + (missing.length ? ' · not in Loyverse, add by hand: ' + missing.join(', ') : '');
    } else {
      text = 'Failed: ' + String(result.error || 'unknown error').slice(0, 200);
    }
    updateOrderRow(orderId, { loyverse: text });
    SpreadsheetApp.flush();
    return { success: true, loyverse: text };
  } finally { lock.releaseLock(); }
}

// ─── MOVING STOCK BETWEEN BURMELIN AND NANA ────────────────────
// Since 4 Dec 2026 a shop can send pieces to the other shop from the app (My Store → Send).
// Each move gets an id on the phone and one row in the "Shop Transfers" tab. The Vercel server
// (POST /api/shop-stock { transfer }) claims it here, moves the pieces in Loyverse (off the sender,
// onto the other shop), and reports back:
//   Moving <time> -> Moved <time> · N pcs      (or Failed: <reason>, which the sender can try again)
// A move can't be claimed again while it is being made or once it is made, so a double tap, a
// retry or a lost connection never moves the same pieces twice.
var TRANSFER_SHEET   = 'Shop Transfers';
var TRANSFER_HEADERS = ['Transfer ID', 'Sent', 'From', 'To', 'Items', 'Pieces', 'Sent from', 'Status'];
var TRANSFER_MAX_LINES = 50;
var TRANSFER_STORE = { 'Bicasso 1': 'Burmelin', 'Bicasso 2': 'Burmelin', 'Bicasso Nana': 'Nana' };

function transferShop(b) {
  return b && TRANSFER_STORE[b.authStore] && isStorePass(b.authStore, b.auth) ? TRANSFER_STORE[b.authStore] : '';
}
function transferSheet(ss, create) {
  var sh = ss.getSheetByName(TRANSFER_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(TRANSFER_SHEET);
    sh.getRange(1, 1, 1, TRANSFER_HEADERS.length).setValues([TRANSFER_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
// Clean lines from the phone: { pid, col, sz, qty } (sizes) or { name, qty } (total only), same size added up
function transferLines(lines) {
  var cut = function(v) { return String(v == null ? '' : v).trim().slice(0, 60); };
  var byKey = {}, out = [];
  (Array.isArray(lines) ? lines : []).forEach(function(l) {
    if (!l) return;
    var qty = parseInt(l.qty, 10) || 0;
    if (qty <= 0 || qty > 999) return;
    var pid = cut(l.pid), col = cut(l.col), sz = cut(l.sz), name = cut(l.name);
    var line = pid && sz ? { pid: pid, col: col, sz: sz, qty: 0, label: pid + ' · Colour ' + col + ' · Size ' + sz }
             : name ? { name: name, qty: 0, label: name } : null;
    if (!line) return;
    var k = line.label.toUpperCase();
    if (!byKey[k]) { byKey[k] = line; out.push(line); }
    byKey[k].qty += qty;
  });
  return out;
}
function findTransfer(sh, id) {
  if (!sh || sh.getLastRow() < 2) return null;
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, TRANSFER_HEADERS.length).getValues();
  for (var i = data.length - 1; i >= 0; i--) {
    if (String(data[i][0]) === String(id)) {
      var items = [];
      try { items = JSON.parse(data[i][4] || '[]'); } catch (e) {}
      return { row: i + 2, id: String(data[i][0]), sent: cellDateText(data[i][1]), from: String(data[i][2]), to: String(data[i][3]),
               items: items, pcs: parseInt(data[i][5], 10) || 0, by: String(data[i][6]), status: String(data[i][7] || '') };
    }
  }
  return null;
}

function transferClaim(b, transferId, lines) {
  var from = transferShop(b);
  if (!from) return { success: false, error: 'Only the Burmelin and Nana logins can move stock between the shops.' };
  var id = String(transferId || '').trim();
  if (!/^[A-Za-z0-9-]{6,40}$/.test(id)) return { success: false, error: 'The move has no id.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = transferSheet(ss, true);
    var t = findTransfer(sh, id);
    var stamp = loyverseStamp();
    if (t) {
      if (t.from !== from) return { success: false, error: 'This move was sent by ' + t.from + '.' };
      if (/^Moved/.test(t.status)) return { success: false, already: true, status: t.status, error: 'Already moved (' + t.status + ').' };
      if (/^Moving/.test(t.status)) return { success: false, busy: true, status: t.status, error: 'Already being moved (' + t.status + '). If it stays like this, check ' + from + ' and ' + t.to + ' in Loyverse.' };
      // A failed move is tried again with the pieces saved the first time
      sh.getRange(t.row, 8).setValue('Moving ' + stamp);
      SpreadsheetApp.flush();
      return { success: true, transferId: id, from: from, to: t.to, lines: t.items };
    }
    var clean = transferLines(lines);
    if (!clean.length) return { success: false, error: 'Nothing to send.' };
    if (clean.length > TRANSFER_MAX_LINES) return { success: false, error: 'At most ' + TRANSFER_MAX_LINES + ' sizes in one move.' };
    var to = from === 'Nana' ? 'Burmelin' : 'Nana';
    var pcs = clean.reduce(function(s, l) { return s + l.qty; }, 0);
    var row = sh.getLastRow() + 1;
    sh.getRange(row, 1, 1, TRANSFER_HEADERS.length).setValues([[id, new Date(), from, to, JSON.stringify(clean), pcs, b.authStore, 'Moving ' + stamp]]);
    sh.getRange(row, 2).setNumberFormat(DATE_FMT);
    SpreadsheetApp.flush();
    return { success: true, transferId: id, from: from, to: to, lines: clean };
  } finally { lock.releaseLock(); }
}

// result: { ok: true, pcs: 12 } or { ok: false, error: '…' }
function transferResult(b, transferId, result) {
  var from = transferShop(b);
  if (!from) return { success: false, error: 'Only the Burmelin and Nana logins can move stock between the shops.' };
  result = result || {};
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var sh = transferSheet(SpreadsheetApp.getActiveSpreadsheet(), false);
    var t = findTransfer(sh, transferId);
    if (!t) return { success: false, error: 'Move not found: ' + transferId };
    if (t.from !== from) return { success: false, error: 'This move was sent by ' + t.from + '.' };
    if (!/^Moving/.test(t.status)) return { success: false, error: 'This move is not being made (' + (t.status || 'nothing') + ').' };
    var text = result.ok ? 'Moved ' + loyverseStamp() + ' · ' + (parseInt(result.pcs, 10) || 0) + ' pcs'
                         : 'Failed: ' + String(result.error || 'unknown error').slice(0, 300);
    sh.getRange(t.row, 8).setValue(text);
    SpreadsheetApp.flush();
    return { success: true, status: text };
  } finally { lock.releaseLock(); }
}

// The last 30 moves sent or received by this shop, newest first
function transferList(b) {
  var shop = transferShop(b);
  if (!shop) return { success: false, error: 'Please log out and log in again.', needLogin: true };
  var sh = transferSheet(SpreadsheetApp.getActiveSpreadsheet(), false);
  var out = [];
  if (sh && sh.getLastRow() >= 2) {
    var n = sh.getLastRow() - 1, start = Math.max(0, n - 400);
    var data = sh.getRange(2 + start, 1, n - start, TRANSFER_HEADERS.length).getValues();
    for (var i = data.length - 1; i >= 0 && out.length < 30; i--) {
      var r = data[i];
      if (String(r[2]) !== shop && String(r[3]) !== shop) continue;
      var items = [];
      try { items = JSON.parse(r[4] || '[]'); } catch (e) {}
      out.push({ id: String(r[0]), sent: cellDateText(r[1]), from: String(r[2]), to: String(r[3]), items: items,
                 pcs: parseInt(r[5], 10) || 0, by: String(r[6]), status: String(r[7] || '') });
    }
  }
  return { success: true, shop: shop, transfers: out };
}

// ─── SHOP RECOUNT (Burmelin / Nana, asked by the owner) ────────
// Since 20 Dec 2026 a shop recount happens only when the owner asks for one. The owner (Office →
// Stock) picks the sizes to count; the shop's staff see only those, under My Store → Recount, and
// type what is on the shelf. They don't see the Loyverse number (a blind count is a true count).
// The Vercel server notes what Loyverse showed at the moment the count was sent ("was"). The owner
// sees Loyverse / counted / difference and Approves (Loyverse changes by the difference, so a sale
// or delivery after the count is kept), asks for a count again, or closes it with no change.
// One row per recount in the "Shop Recounts" tab:
//   To count -> Counted -> Approving -> Approved   (or Failed, which the owner can approve again)
//   To count / Counted / Failed -> Closed (no change), or back to To count (count again)
var SRC_SHEET = 'Shop Recounts';
var SRC_HEADERS = ['Recount ID', 'Asked', 'Shop', 'Items', 'Owner note', 'Counted', 'Counted by', 'Status', 'Result'];
var SRC_MAX_LINES = 250;   // 13 colours x 12 sizes is about 160 (owner's list, 20 Dec 2026)
var SRC_SHOPS = ['Burmelin', 'Nana'];

function srcSheet(ss, create) {
  var sh = ss.getSheetByName(SRC_SHEET);
  if (!sh && create) {
    sh = ss.insertSheet(SRC_SHEET);
    sh.getRange(1, 1, 1, SRC_HEADERS.length).setValues([SRC_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
function srcLabel(l) { return l.name ? l.name : l.pid + ' · Colour ' + l.col + ' · Size ' + l.sz; }
// Lines the owner picked: { pid, col, sz } (sizes) or { name } (total-only item), each once
function srcLines(lines) {
  var cut = function(v) { return String(v == null ? '' : v).trim().slice(0, 60); };
  var seen = {}, out = [];
  (Array.isArray(lines) ? lines : []).forEach(function(l) {
    if (!l) return;
    var pid = cut(l.pid), col = cut(l.col), sz = cut(l.sz), name = cut(l.name);
    var line = pid && sz ? { pid: pid, col: col, sz: sz } : name ? { name: name } : null;
    if (!line) return;
    var k = srcLabel(line).toUpperCase();
    if (seen[k]) return;
    seen[k] = 1; out.push(line);
  });
  return out;
}
function srcRowObj(r, row) {
  var items = [];
  try { items = JSON.parse(r[3] || '[]'); } catch (e) {}
  return { row: row, id: String(r[0]), asked: cellDateText(r[1]), shop: String(r[2]), items: items, note: String(r[4] || ''),
           counted: cellDateText(r[5]), by: String(r[6] || ''), status: String(r[7] || ''), result: String(r[8] || '') };
}
function srcFind(sh, id) {
  if (!sh || sh.getLastRow() < 2) return null;
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, SRC_HEADERS.length).getValues();
  for (var i = data.length - 1; i >= 0; i--) if (String(data[i][0]) === String(id)) return srcRowObj(data[i], i + 2);
  return null;
}
function srcLock() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return null; }
  return lock;
}
var SRC_BUSY = { success: false, error: 'Server busy — please try again.' };
var SRC_OWNER = { success: false, error: 'Owner login required.', needLogin: true };

// The owner asks a shop to count some sizes. Sending the same id again (a retry) adds nothing.
function ownerRecountStart(b, recountId, shop, lines, note) {
  if (!b || !isOwner(b.auth)) return SRC_OWNER;
  var id = String(recountId || '').trim();
  if (!/^SR-[A-Za-z0-9-]{4,30}$/.test(id)) return { success: false, error: 'The recount has no id. Reload the page.' };
  if (SRC_SHOPS.indexOf(shop) === -1) return { success: false, error: 'Choose Burmelin or Nana.' };
  var clean = srcLines(lines);
  if (!clean.length) return { success: false, error: 'Choose at least one size to count.' };
  if (clean.length > SRC_MAX_LINES) return { success: false, error: 'At most ' + SRC_MAX_LINES + ' sizes in one recount.' };
  note = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  var lock = srcLock(); if (!lock) return SRC_BUSY;
  try {
    var sh = srcSheet(SpreadsheetApp.getActiveSpreadsheet(), true);
    if (srcFind(sh, id)) return { success: true, already: true, recountId: id };
    // A size may be in only one open recount per shop: approving two counts of the same size would
    // change Loyverse twice
    var open = {}, clash = [];
    if (sh.getLastRow() >= 2) {
      sh.getRange(2, 1, sh.getLastRow() - 1, SRC_HEADERS.length).getValues().forEach(function(row, i) {
        var o = srcRowObj(row, i + 2);
        if (o.shop !== shop || ['To count', 'Counted', 'Approving', 'Failed'].indexOf(o.status) === -1) return;
        o.items.forEach(function(l) { open[srcLabel(l).toUpperCase()] = 1; });
      });
    }
    clean.forEach(function(l) { if (open[srcLabel(l).toUpperCase()]) clash.push(srcLabel(l)); });
    if (clash.length) return { success: false, clash: clash, error: clash.length + ' size' + (clash.length === 1 ? ' is' : 's are') + ' already in an open recount for ' + shop + ' (' + clash.slice(0, 3).join(', ') + (clash.length > 3 ? ', …' : '') + '). Close that recount first, or remove them here.' };
    var row = sh.getLastRow() + 1;
    sh.getRange(row, 1, 1, SRC_HEADERS.length).setValues([[id, new Date(), shop, JSON.stringify(clean), note, '', '', 'To count', '']]);
    sh.getRange(row, 2).setNumberFormat(DATE_FMT);
    SpreadsheetApp.flush();
    return { success: true, recountId: id, lines: clean.length };
  } finally { lock.releaseLock(); }
}

// Office (owner or Board): the last 40 recounts. A shop: its recounts still to count or waiting
// for the owner, without the Loyverse numbers.
function recountList(b) {
  var office = isOfficeViewer(b), shop = office ? '' : transferShop(b);
  if (!office && !shop) return { success: false, error: 'Please log out and log in again.', needLogin: true };
  var sh = srcSheet(SpreadsheetApp.getActiveSpreadsheet(), false), out = [];
  if (sh && sh.getLastRow() >= 2) {
    var n = sh.getLastRow() - 1, start = Math.max(0, n - 400);
    var data = sh.getRange(2 + start, 1, n - start, SRC_HEADERS.length).getValues();
    for (var i = data.length - 1; i >= 0 && out.length < 40; i--) {
      var r = srcRowObj(data[i], start + i + 2);
      delete r.row;
      if (!office) {
        if (r.shop !== shop || (r.status !== 'To count' && r.status !== 'Counted')) continue;
        r.items = r.items.map(function(l) { var x = l.name ? { name: l.name } : { pid: l.pid, col: l.col, sz: l.sz }; if (l.now != null) x.now = l.now; return x; });
        r.result = '';
      }
      out.push(r);
    }
  }
  return { success: true, shop: shop, recounts: out };
}

// A shop sends its count (through the Vercel server, which adds "was" = Loyverse at that moment).
// lines: the recount's lines in the same order, each with { was, now }.
function recountSubmit(b, recountId, lines, countedBy) {
  var shop = transferShop(b);
  if (!shop) return { success: false, error: 'Only the Burmelin and Nana logins can send a count.' };
  countedBy = String(countedBy || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!countedBy) return { success: false, error: 'Choose who counted.' };
  var lock = srcLock(); if (!lock) return SRC_BUSY;
  try {
    var sh = srcSheet(SpreadsheetApp.getActiveSpreadsheet(), false);
    var r = srcFind(sh, recountId);
    if (!r || r.shop !== shop) return { success: false, error: 'This recount is not for ' + shop + '.' };
    if (r.status === 'Counted' || r.status === 'Approving' || r.status === 'Approved') return { success: true, already: true, status: r.status };
    if (r.status !== 'To count') return { success: false, error: 'The owner has closed this recount.' };
    lines = Array.isArray(lines) ? lines : [];
    if (lines.length !== r.items.length) return { success: false, error: 'The list changed. Close the app and open it again.' };
    var bad = '';
    var merged = r.items.map(function(l, i) {
      var x = lines[i] || {}, now = Number(x.now), was = Number(x.was);
      if (srcLabel(x).toUpperCase() !== srcLabel(l).toUpperCase()) bad = 'The list changed. Close the app and open it again.';
      else if (!(now >= 0 && now <= 9999 && Math.floor(now) === now)) bad = 'Type a whole number (0 or more) for every size.';
      else if (!(Math.floor(was) === was)) bad = 'Could not read Loyverse. Please try again.';
      var out = l.name ? { name: l.name } : { pid: l.pid, col: l.col, sz: l.sz };
      out.was = was; out.now = now;
      if (x.missing) out.missing = true;
      return out;
    });
    if (bad) return { success: false, error: bad };
    sh.getRange(r.row, 4).setValue(JSON.stringify(merged));
    writeStamp(sh.getRange(r.row, 6), new Date());
    sh.getRange(r.row, 7).setValue(countedBy + ' (' + b.authStore + ' login)');
    sh.getRange(r.row, 8).setValue('Counted');
    SpreadsheetApp.flush();
    return { success: true, status: 'Counted' };
  } finally { lock.releaseLock(); }
}

// Approve, step 1: the owner claims the recount so it can't be applied twice.
function ownerRecountClaim(b, recountId) {
  if (!b || !isOwner(b.auth)) return SRC_OWNER;
  var lock = srcLock(); if (!lock) return SRC_BUSY;
  try {
    var sh = srcSheet(SpreadsheetApp.getActiveSpreadsheet(), false);
    var r = srcFind(sh, recountId);
    if (!r) return { success: false, error: 'Recount not found: ' + recountId };
    if (r.status === 'Approved') return { success: false, already: true, status: r.status, result: r.result, error: 'Already approved (' + r.result + ').' };
    if (r.status === 'Approving') return { success: false, busy: true, status: r.status, error: 'Already being approved (' + r.result + '). If it stays like this, check ' + r.shop + ' in Loyverse.' };
    if (r.status !== 'Counted' && r.status !== 'Failed') return { success: false, error: 'This recount can\'t be approved (' + r.status + ').' };
    sh.getRange(r.row, 8).setValue('Approving');
    sh.getRange(r.row, 9).setValue('Approving ' + loyverseStamp());
    SpreadsheetApp.flush();
    return { success: true, recountId: r.id, shop: r.shop, lines: r.items };
  } finally { lock.releaseLock(); }
}
// Approve, step 2: how it went. result: { ok: true, up, down, sizes } or { ok: false, error }
function ownerRecountResult(b, recountId, result) {
  if (!b || !isOwner(b.auth)) return SRC_OWNER;
  result = result || {};
  var lock = srcLock(); if (!lock) return SRC_BUSY;
  try {
    var sh = srcSheet(SpreadsheetApp.getActiveSpreadsheet(), false);
    var r = srcFind(sh, recountId);
    if (!r) return { success: false, error: 'Recount not found: ' + recountId };
    if (r.status !== 'Approving') return { success: false, error: 'This recount is not being approved (' + r.status + ').' };
    var status = result.ok ? 'Approved' : 'Failed';
    var text = result.ok
      ? 'Approved ' + loyverseStamp() + ' · ' + (parseInt(result.sizes, 10) || 0) + ' sizes changed · +' + (parseInt(result.up, 10) || 0) + ' / −' + (parseInt(result.down, 10) || 0) + ' pcs'
      : 'Failed: ' + String(result.error || 'unknown error').slice(0, 300);
    sh.getRange(r.row, 8).setValue(status);
    sh.getRange(r.row, 9).setValue(text);
    SpreadsheetApp.flush();
    return { success: true, status: status, result: text };
  } finally { lock.releaseLock(); }
}
// The owner closes a recount with no change, or (again = true) asks the shop to count it again.
function ownerRecountClose(b, recountId, again) {
  if (!b || !isOwner(b.auth)) return SRC_OWNER;
  var lock = srcLock(); if (!lock) return SRC_BUSY;
  try {
    var sh = srcSheet(SpreadsheetApp.getActiveSpreadsheet(), false);
    var r = srcFind(sh, recountId);
    if (!r) return { success: false, error: 'Recount not found: ' + recountId };
    if (['To count', 'Counted', 'Failed'].indexOf(r.status) === -1) return { success: false, error: 'This recount is ' + r.status + ' and can\'t be changed.' };
    if (again) {
      var fresh = r.items.map(function(l) { return l.name ? { name: l.name } : { pid: l.pid, col: l.col, sz: l.sz }; });
      sh.getRange(r.row, 4).setValue(JSON.stringify(fresh));
      sh.getRange(r.row, 6, 1, 4).setValues([['', '', 'To count', 'Count again asked ' + loyverseStamp() + (r.counted ? ' (last count ' + r.counted + ' by ' + r.by + ')' : '')]]);
    } else {
      sh.getRange(r.row, 8, 1, 2).setValues([['Closed', 'Closed with no change ' + loyverseStamp()]]);
    }
    SpreadsheetApp.flush();
    return { success: true, status: again ? 'To count' : 'Closed' };
  } finally { lock.releaseLock(); }
}

// The owner added a delivery's missing sizes to Loyverse by hand: note it on the order, so the
// "Needs you" list stops showing it. Owner only (not the Board). The text before stays as it was.
function ownerByHandDone(b, orderId) {
  if (!b || !isOwner(b.auth)) return { success: false, error: 'Owner login required.', needLogin: true };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var order = findOrder(orderId);
    if (!order) return { success: false, error: 'Order not found: ' + orderId };
    var lv = order.loyverse;
    if (/added by hand/.test(lv)) return { success: true, already: true, loyverse: lv };
    if (!/add by hand:/.test(lv)) return { success: false, error: 'This order has nothing to add by hand.' };
    lv = lv + ' · added by hand ' + loyverseStamp();
    updateOrderRow(orderId, { loyverse: lv });
    SpreadsheetApp.flush();
    return { success: true, loyverse: lv };
  } finally { lock.releaseLock(); }
}

// ─── "NEEDS YOU" LIST FOR THE OWNER (Finance Home) ────────────
// Things in the Stock sheet that went wrong half-way and that nobody would notice otherwise
// (audit 12 Dec 2026, problems 8 and 10). Read-only; the owner login only. Finance's server
// asks for it and adds what only the Finance sheet knows (sales whose money is missing).
//   deliveries: Burmelin / Nana orders whose pieces did not reach Loyverse: Failed, or still
//               "To add" / "Adding" 15 minutes after Done; and deliveries that had sizes Loyverse
//               doesn't know (to add by hand), until the owner taps "I added them" (ownerByHandDone).
//               Until 19 Dec this was for 3 days only, and FD9042 (23 Nov) was never seen.
//   transfers:  shop-to-shop moves that Failed or are still "Moving" after 15 minutes
//   sales:      every Palladium sale of the last 14 days (id, when, pieces, items), so Finance
//               can check each one has its money in the drawer
var NEEDS_STUCK_MS = 15 * 60 * 1000;
var NEEDS_SALE_DAYS = 14;
function needsTime(v) {
  if (v instanceof Date) return v.getTime();
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(v || ''));
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)).getTime();
  var t = Date.parse(String(v || ''));
  return isFinite(t) ? t : 0;
}
function ownerNeedsYou(b, nowMs) {
  if (!isOfficeViewer(b)) return { success: false, error: 'Owner login required.', needLogin: true };   // read only: Board too
  var now = nowMs || Date.now();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var out = { success: true, deliveries: [], transfers: [], sales: [] };

  var orders = ss.getSheetByName(ORDERS_TAB_NAME);
  if (orders && orders.getLastRow() >= 2) {
    var n = orders.getLastRow() - 1, start = Math.max(0, n - 500);
    var rows = orders.getRange(2 + start, 1, n - start, 14).getValues();
    rows.forEach(function(r) {
      var lv = String(r[13] || ''), done = needsTime(r[10]), shop = String(r[12] || r[2] || '');
      var age = done ? now - done : Infinity;
      var item = { orderId: String(r[0]), shop: shop, done: done ? new Date(done).toISOString() : '', pcs: parseInt(r[7], 10) || 0, status: lv };
      if (/^Failed/.test(lv)) item.problem = 'failed';
      else if ((lv === 'To add' || /^Adding/.test(lv)) && age > NEEDS_STUCK_MS) item.problem = 'stuck';
      else if (/^(Added|Nothing added)/.test(lv) && /add by hand:/.test(lv) && !/added by hand/.test(lv)) item.problem = 'byhand';
      if (item.problem) out.deliveries.push(item);
    });
  }

  var moves = transferSheet(ss, false);
  if (moves && moves.getLastRow() >= 2) {
    var tn = moves.getLastRow() - 1, ts = Math.max(0, tn - 400);
    moves.getRange(2 + ts, 1, tn - ts, TRANSFER_HEADERS.length).getValues().forEach(function(r) {
      var st = String(r[7] || ''), sent = needsTime(r[1]);
      var problem = /^Failed/.test(st) ? 'failed' : (/^Moving/.test(st) && now - sent > NEEDS_STUCK_MS) ? 'stuck' : '';
      if (problem) out.transfers.push({ id: String(r[0]), from: String(r[2]), to: String(r[3]), sent: sent ? new Date(sent).toISOString() : '', pcs: parseInt(r[5], 10) || 0, status: st, problem: problem });
    });
  }

  var log = ss.getSheetByName(SALES_LOG_SHEET);
  if (log && log.getLastRow() >= 2) {
    var ln = log.getLastRow() - 1, ls = Math.max(0, ln - 1500);
    var byId = {}, list = [];
    log.getRange(2 + ls, 1, ln - ls, SALES_LOG_HEADERS.length).getValues().forEach(function(r) {
      if (String(r[1]) !== 'Palladium') return;
      var id = String(r[8] || '').replace(/#\d+$/, '');
      if (!/^PS[a-z0-9]+$/.test(id)) return;
      var at = needsTime(r[0]);
      if (!at || now - at > NEEDS_SALE_DAYS * DAY_MS) return;
      if (!byId[id]) { byId[id] = { ref: id, when: new Date(at).toISOString(), pcs: 0, items: [] }; list.push(byId[id]); }
      byId[id].pcs += parseInt(r[6], 10) || 0;
      byId[id].items.push(String(r[3]) + ' ' + String(r[4]) + '/' + String(r[5]) + ' ×' + (parseInt(r[6], 10) || 0));
    });
    out.sales = list;
  }
  return out;
}

// ─── INTERNAL: SAVE SENT ORDER ────────────────────────────────
// Records the final employee-confirmed items to a "Sent Orders" sheet.
// This reflects what was actually sent from the warehouse, not the original request.
function saveSentOrder(ss, order, doneAt) {
  var SENT_SHEET = 'Sent Orders';
  var sheet = ss.getSheetByName(SENT_SHEET);

  if (!sheet) {
    sheet = ss.insertSheet(SENT_SHEET);
    var headers = [['Order ID','Date Sent','Customer Name','Customer Phone','Notes','Product','Color','Size','Qty']];
    sheet.getRange(1, 1, 1, 9).setValues(headers);
    sheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, 9, 120);
  }

  var items = order.items || [];
  if (!items.length) return;
  var rows = items.map(function(item) {
    return [order.orderId, doneAt, order.customerName || '', order.customerPhone || '', order.notes || '',
            item.product, item.color, item.size, item.qty];
  });
  // Write all rows in one call, with alternate row shading
  var start = sheet.getLastRow() + 1;
  var range = sheet.getRange(start, 1, rows.length, 9);
  range.setValues(rows);
  sheet.getRange(start, 2, rows.length, 1).setNumberFormat(DATE_FMT);
  range.setBackgrounds(rows.map(function(r, i) {
    var bg = (start + i) % 2 === 0 ? '#f8fafc' : '#ffffff';
    return [bg, bg, bg, bg, bg, bg, bg, bg, bg];
  }));
}

// ─── INTERNAL: FIND ORDER ROW ─────────────────────────────────
function findOrder(orderId) {
  var ss    = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(ORDERS_TAB_NAME);
  if (!sheet || sheet.getLastRow() < 2) return null;

  var numCols = sheet.getLastColumn();
  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, numCols).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][0]) === String(orderId)) {
      return {
        rowIndex     : i + 2,
        orderId      : data[i][0],
        date         : cellDateText(data[i][1]),
        customerName : data[i][2],
        customerEmail: data[i][3],
        customerPhone: data[i][4],
        notes        : data[i][5],
        items        : JSON.parse(data[i][6] || '[]'),
        totalQty     : data[i][7],
        status       : data[i][8],
        invoiceSent  : data[i][9],
        orderType    : data[i][11] || 'customer',
        shopName     : data[i][12] || '',
        completed    : data[i][10],
        loyverse     : String(data[i][13] || '')
      };
    }
  }
  return null;
}

// ─── INTERNAL: UPDATE ORDER ROW ───────────────────────────────
function updateOrderRow(orderId, updates) {
  var ss    = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(ORDERS_TAB_NAME);
  if (!sheet) return;

  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 11).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][0]) === String(orderId)) {
      var r = i + 2; // actual sheet row

      if (updates.status) {
        sheet.getRange(r, 9).setValue(updates.status);
        // Color-code status
        var bg = updates.status === 'Completed' ? '#dcfce7'
               : updates.status === 'Invoiced'  ? '#dbeafe'
               : '#fef9c3';
        sheet.getRange(r, 9).setBackground(bg);
      }
      if (updates.invoiceSent !== undefined) writeStamp(sheet.getRange(r, 10), updates.invoiceSent);
      if (updates.completed   !== undefined) writeStamp(sheet.getRange(r, 11), updates.completed);
      if (updates.loyverse    !== undefined) {
        if (sheet.getRange(1, 14).getValue() !== 'Loyverse') sheet.getRange(1, 14).setValue('Loyverse').setFontWeight('bold');
        sheet.getRange(r, 14).setValue(updates.loyverse);
      }
      return;
    }
  }
}



// Stock sheets: first row whose column B says "Product ID" is the header
function sheetDataStart(data) {
  for (var h = 0; h < data.length; h++) {
    if (String(data[h][1]).trim().toLowerCase() === 'product id') return h + 1;
  }
  return 1;
}

// Deduct an order from Palladium's stock tab in one pass (changes recorded as in addItemsToStore).
// All or nothing: if any size would go below 0 (the order, added up, asks for more pieces than
// the sheet shows), nothing is written and { short: [...] } lists those sizes (audit problem 9,
// 12 Dec 2026; before, the count was silently set to 0). Sizes not in the sheet are only warned.
function deductItemsFromWholesale(ss, items, lines, changes) {
  var warnings = [];
  var sheet = getPalladiumSheet(ss);
  var data = sheet ? sheet.getDataRange().getValues() : [];
  var rowOf = {};
  for (var r = sheetDataStart(data); r < data.length; r++) {
    var k = String(data[r][1]).trim() + '|' + String(data[r][3]).trim() + '|' + String(data[r][4]).trim();
    if (rowOf[k] === undefined) rowOf[k] = r;
  }
  // First check: the same size may be on the order more than once, so add it up
  var need = {}, order = [];
  lines.forEach(function(l) {
    var k = l.pid + '|' + l.col + '|' + l.sz;
    if (rowOf[k] === undefined) {
      warnings.push(l.label + ': not found in ' + INVENTORY_SHEET_NAME + ' — Palladium stock not changed');
      return;
    }
    if (!need[k]) { need[k] = { label: l.label, qty: 0 }; order.push(k); }
    need[k].qty += l.qty;
  });
  var short = [];
  order.forEach(function(k) {
    var have = parseInt(data[rowOf[k]][5]) || 0;
    if (need[k].qty > have) short.push(need[k].label + ': order has ' + need[k].qty + ', Palladium has ' + have);
  });
  if (short.length) return { short: short, warnings: [] };

  var changed = {};
  lines.forEach(function(l) {
    var row = rowOf[l.pid + '|' + l.col + '|' + l.sz];
    if (row === undefined) return;
    var have = parseInt(data[row][5]) || 0;
    data[row][5] = have - l.qty;
    changed[row] = true;
    if (changes) changes.push({ store: 'Palladium', pid: l.pid, col: l.col, sz: l.sz, before: have, after: data[row][5] });
  });
  Object.keys(changed).forEach(function(row) { sheet.getRange(Number(row) + 1, 6).setValue(data[row][5]); });
  return { short: [], warnings: warnings };
}

// ─── INTERNAL: NOTIFY OWNER OF NEW ORDER ──────────────────────
function notifyOwner(orderData, orderId, dateStr) {
  var ownerEmail = Session.getActiveUser().getEmail();
  if (!ownerEmail) return;

  var itemLines = (orderData.items || []).map(function(i) {
    return '  • ' + i.product + '  |  ' + i.color + '  |  Size ' + i.size + '  |  Qty: ' + i.qty;
  }).join('\n');

  GmailApp.sendEmail(
    ownerEmail,
    '🛒 New Order: ' + orderId + ' from ' + orderData.customerName,
    'New order received!\n\n'
    + 'Order ID : ' + orderId + '\n'
    + 'Date     : ' + dateStr + '\n'
    + 'Customer : ' + orderData.customerName + '\n'
    + 'Email    : ' + orderData.customerEmail + '\n'
    + 'Phone    : ' + (orderData.customerPhone || 'N/A') + '\n\n'
    + 'Items:\n' + itemLines + '\n\n'
    + (orderData.notes ? 'Notes: ' + orderData.notes + '\n\n' : '')
    + 'Open your Employee Dashboard to manage this order.',
    { name: BUSINESS_NAME + ' – Order System' }
  );
}

// ─── STOCK CODES ─────────────────────────────────────────────
// Spaces are ignored, so "BZ003D BROWNL" and "BZ003DBROWNL" are the same code.
function normCode(s) { return String(s || '').replace(/\s+/g, '').toUpperCase(); }

// ─── SALES LOG ────────────────────────────────────────────────
// Palladium's direct sales are logged here (older shop sales from before 18 Nov 2026 too); the saleId makes a repeated request (retry / double tap) a no-op
var SALES_LOG_SHEET = 'Sales Log';
var SALES_LOG_HEADERS = ['Date/Time', 'Store', 'Code', 'Product ID', 'Color', 'Size', 'Qty', 'Stock After', 'Sale ID'];

function getSalesLogSheet(ss) {
  var sheet = ss.getSheetByName(SALES_LOG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(SALES_LOG_SHEET);
    sheet.appendRow(SALES_LOG_HEADERS);
    sheet.getRange(1, 1, 1, SALES_LOG_HEADERS.length).setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function findLoggedSale(log, saleId) {
  var last = log.getLastRow();
  if (last < 2) return null;
  var from = Math.max(2, last - 999);
  var rows = log.getRange(from, 1, last - from + 1, SALES_LOG_HEADERS.length).getValues();
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][8]) === String(saleId)) return { newQty: rows[i][7] };
  }
  return null;
}

// Today's sales for one store (newest first), in the script's time zone
function getSalesToday(storeName) {
  try {
    var ss  = SpreadsheetApp.getActiveSpreadsheet();
    var log = ss.getSheetByName(SALES_LOG_SHEET);
    if (!log || log.getLastRow() < 2) return { success: true, sales: [] };
    var tz    = Session.getScriptTimeZone();
    var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    var last  = log.getLastRow();
    var from  = Math.max(2, last - 1999);
    var rows  = log.getRange(from, 1, last - from + 1, SALES_LOG_HEADERS.length).getValues();
    var sales = [];
    for (var i = rows.length - 1; i >= 0; i--) {
      var d = rows[i][0];
      if (!(d instanceof Date) || String(rows[i][1]) !== storeName) continue;
      if (Utilities.formatDate(d, tz, 'yyyy-MM-dd') !== today) continue;
      sales.push({
        time: Utilities.formatDate(d, tz, 'HH:mm'),
        code: String(rows[i][2]), productId: String(rows[i][3]), color: String(rows[i][4]),
        size: String(rows[i][5]), qty: parseInt(rows[i][6]) || 0, stockAfter: rows[i][7],
        saleId: String(rows[i][8]).split('#')[0]
      });
    }
    return { success: true, sales: sales };
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

// ─── VERIFY RETAIL STORE LOGIN ────────────────────────────────
// withData: also return the store's stock + Palladium's inventory, so login needs one request
function verifyRetailStore(storeName, password, withData) {
  if (RETAIL_STORES.indexOf(storeName) === -1) return { success: false, error: 'Unknown store.' };
  if (!isStorePass(storeName, password)) {
    var reset = applyResetPassword(storeName, password);
    if (reset && reset.error) return { success: false, error: reset.error, showError: true };
    if (!reset) {
      if (!RETAIL_PASSWORDS[storeName]) return { success: false, error: 'Password not set up for ' + storeName + ' (Script properties).' };
      return { success: false, error: 'Wrong password.' };
    }
  }
  if (!withData) return { success: true };
  var bundle = getStoreBundle(storeName);
  bundle.success = true;
  return bundle;
}

// Store stock + Palladium inventory/groups in one request
function getStoreBundle(storeName) {
  if (RETAIL_STORES.indexOf(storeName) === -1) return { success: false, error: 'Unknown store: ' + storeName };
  var inv = getInventory();
  return {
    success: true,
    stores: {},   // shop stock comes from Loyverse (Vercel /api/shop-stock), not from the old tabs
    inventory: inv.success ? inv.inventory : null,
    groups: inv.success ? inv.groups : [],
    onTheWay: ordersOnTheWay(SHARED_STOCK[storeName] || [storeName])
  };
}

// Bicasso 1 and Bicasso 2 are one shop since 18 Nov 2026: the Loyverse store "Burmelin" (two POS,
// one stock). Their logins map to the group below; new orders are saved as shop "Burmelin" and
// older orders may still say Bicasso 1 or Bicasso 2.
var SHARED_SHOP = 'Burmelin';
var SHARED_STOCK = { 'Bicasso 1': ['Burmelin', 'Bicasso 1', 'Bicasso 2'], 'Bicasso 2': ['Burmelin', 'Bicasso 1', 'Bicasso 2'] };

// Pieces these shops ordered from Palladium that are not marked Done yet, as
// { 'product|colour|size': qty }, so Restock doesn't order the same pieces twice.
function ordersOnTheWay(shops) {
  var out = {};
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ORDERS_TAB_NAME);
    if (!sheet || sheet.getLastRow() < 2) return out;
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.max(13, sheet.getLastColumn())).getValues();
    data.forEach(function(row) {
      if (!row[0] || String(row[8] || 'Pending') === 'Completed') return;
      if (String(row[11] || '') !== 'store' || shops.indexOf(String(row[12] || '')) === -1) return;
      var items = [];
      try { items = JSON.parse(row[6] || '[]'); } catch (e) { return; }
      items.forEach(function(it) {
        var pid = String(it.lp || it.product || '').trim();
        var col = String(it.lc || String(it.color || '').replace(/^Color\s*/i, '')).trim();
        var sz  = String(it.ls || it.size || '').trim();
        var q   = parseInt(it.qty) || 0;
        if (!pid || !q) return;
        var k = pid + '|' + col + '|' + sz;
        out[k] = (out[k] || 0) + q;
      });
    });
  } catch (err) { /* Restock still works, just without "on the way" */ }
  return out;
}

// ─── GET ALL RETAIL STOCK (public read, no password needed) ───
function getAllRetailStock() {
  return getRetailStock(null);
}

// ─── GET RETAIL STOCK (one store or all stores) ───────────────
function getRetailStock(storeName) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (storeName && RETAIL_STORES.indexOf(storeName) === -1 && storeName !== 'Palladium') return { success: false, error: 'Unknown store: ' + storeName };
    // Since 18 Nov 2026 shop stock is in Loyverse: only Palladium's tab is read here. The shops
    // come back empty, so nothing reads (or creates) the old Bicasso 1 / 2 / Nana Stock tabs.
    var storeNames = (!storeName || storeName === 'Palladium') ? ['Palladium'] : [];
    var storesData = {};
    RETAIL_STORES.forEach(function(name) { if (!storeName || storeName === name) storesData[name] = {}; });
    var groups = null; // Palladium's categories, same shape as getInventory().groups

    storeNames.forEach(function(name) {
      var sheet = getPalladiumSheet(ss);
      var inventory = {};

      if (sheet && sheet.getLastRow() > 1) {
        var data = sheet.getDataRange().getValues();
        var startRow = 1;
        for (var h = 0; h < data.length; h++) {
          if (String(data[h][1]).trim().toLowerCase() === 'product id') { startRow = h + 1; break; }
        }
        for (var r = startRow; r < data.length; r++) {
          var row      = data[r];
          var pid      = String(row[1]).trim();
          var color    = String(row[3]).trim();
          var size     = String(row[4]).trim();
          var stock    = parseInt(row[5]) || 0;
          if (!pid || !color || !size) continue;
          var colorKey = 'Color ' + color;
          if (!inventory[pid]) {
            inventory[pid] = {};
            if (name === 'Palladium') {
              var cat = String(row[2]).trim();
              groups = groups || [];
              var g = groups.filter(function(x) { return x.label === cat; })[0];
              if (!g) { g = { label: cat, products: [] }; groups.push(g); }
              g.products.push(pid);
            }
          }
          if (!inventory[pid][colorKey]) inventory[pid][colorKey] = {};
          if (inventory[pid][colorKey][size] === undefined) inventory[pid][colorKey][size] = stock;
        }
      }
      storesData[name] = inventory;
    });

    return groups ? { success: true, stores: storesData, groups: groups } : { success: true, stores: storesData };
  } catch(err) {
    return { success: false, error: err.toString() };
  }
}

// ─── GENERATE MASTER SHEET ────────────────────────────────────────────────────
// Sizes in natural order: numbers ascending, then S < M < L < XL …, then anything else
function sortSizesGs(a, b) {
  var na = parseFloat(a), nb = parseFloat(b);
  if (!isNaN(na) && !isNaN(nb)) return na - nb;
  var order = ['XS','S','M','L','XL','XXL','2XL','3XL','XXXL','4XL','5XL'];
  var ia = order.indexOf(String(a).toUpperCase()), ib = order.indexOf(String(b).toUpperCase());
  if (ia > -1 && ib > -1) return ia - ib;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

// Collects a whole sheet in memory and writes it in four calls (values, colors, fonts, bold)
function sheetWriter(width) {
  var w = { vals: [], bgs: [], fcs: [], fws: [] };
  w.row = function(values, bg, fc, bold) {
    var v = [], b = [], f = [], fw = [];
    for (var i = 0; i < width; i++) {
      var inRow = i < values.length;
      v.push(inRow ? values[i] : '');
      b.push(inRow && bg ? bg : '#ffffff');
      f.push(fc || '#000000');
      fw.push(inRow && bold ? 'bold' : 'normal');
    }
    w.vals.push(v); w.bgs.push(b); w.fcs.push(f); w.fws.push(fw);
    return w.vals.length - 1;
  };
  w.cell = function(r, c, bg, fc, bold) {
    if (bg) w.bgs[r][c] = bg;
    if (fc) w.fcs[r][c] = fc;
    if (bold) w.fws[r][c] = 'bold';
  };
  w.write = function(sheet) {
    if (!w.vals.length) return;
    var rg = sheet.getRange(1, 1, w.vals.length, width);
    rg.setValues(w.vals); rg.setBackgrounds(w.bgs); rg.setFontColors(w.fcs); rg.setFontWeights(w.fws);
  };
  return w;
}

// Pivot layout: one section per product code, sizes as columns, colors as rows,
// quantities = all stores combined (Palladium + Burmelin + Nana; the shops from Loyverse, sent by the app).
// Also writes "Order Plan": per color/size, how many to order to reach the targets.
function generateMasterSheet(password, targets, retail) {
  if (!isEmployee(password)) return { success: false, error: 'Wrong password.' };
  targets = targets || {};
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    var wsSheet = getPalladiumSheet(ss);
    if (!wsSheet) return { success: false, error: 'Palladium stock tab not found.' };
    var wData = wsSheet.getDataRange().getValues();

    var palMap = {}, productOrder = [], colorOrder = {}, sizeOrder = {}, categoryMap = {};
    for (var r = sheetDataStart(wData); r < wData.length; r++) {
      var row = wData[r];
      var pid = String(row[1]).trim(), cat = String(row[2]).trim();
      var cn = String(row[3]).trim(), sz = String(row[4]).trim(), qty = parseInt(row[5]) || 0;
      if (!pid || !cn || !sz) continue;
      if (!palMap[pid]) { palMap[pid] = {}; productOrder.push(pid); colorOrder[pid] = []; sizeOrder[pid] = []; categoryMap[pid] = cat; }
      if (!palMap[pid][cn]) { palMap[pid][cn] = {}; colorOrder[pid].push(cn); }
      if (sizeOrder[pid].indexOf(sz) === -1) sizeOrder[pid].push(sz);
      if (palMap[pid][cn][sz] === undefined) palMap[pid][cn][sz] = qty;
    }
    var width = 2;
    productOrder.forEach(function(p) { sizeOrder[p].sort(sortSizesGs); width = Math.max(width, sizeOrder[p].length + 2); });

    // Shop stock (Burmelin + Nana) comes from Loyverse, sent by the app as { 'pid||colour||size': qty }.
    // The old shop tabs are not read any more.
    var retailMap = {};
    Object.keys(retail || {}).forEach(function(k) { retailMap[k] = parseInt(retail[k]) || 0; });
    function totalAt(pid, cn, sz) {
      var pal = (palMap[pid][cn] && palMap[pid][cn][sz] !== undefined) ? (parseInt(palMap[pid][cn][sz]) || 0) : 0;
      return pal + (retailMap[pid + '||' + cn + '||' + sz] || 0);
    }
    function header(pid) {
      var h = [pid + (categoryMap[pid] ? '  ' + categoryMap[pid] : '')];
      sizeOrder[pid].forEach(function(sz) { h.push(sz); });
      h.push('Total');
      return h;
    }

    // ── Master ──
    var m = sheetWriter(width);
    productOrder.forEach(function(pid) {
      var sizes = sizeOrder[pid], numCols = sizes.length + 2;
      m.row(header(pid), '#1a5c2f', '#f5d020', true);
      var colTotals = sizes.map(function() { return 0; }), grand = 0;
      colorOrder[pid].forEach(function(cn, ci) {
        var line = ['Color ' + cn], rowTotal = 0;
        sizes.forEach(function(sz, si) { var v = totalAt(pid, cn, sz); line.push(v); rowTotal += v; colTotals[si] += v; });
        line.push(rowTotal); grand += rowTotal;
        var ri = m.row(line, ci % 2 === 0 ? '#fff9db' : '#ffffff', '#000000', false);
        m.cell(ri, 0, null, null, true);
        m.cell(ri, numCols - 1, '#e0e7ff', '#3730a3', true);
      });
      var ti = m.row(['Total'].concat(colTotals, [grand]), '#e0e7ff', '#3730a3', true);
      m.cell(ti, numCols - 1, '#1a1a2e', '#c7d2fe', true);
      m.row([], null, null, false);
    });

    // ── Order Plan ──
    var p = sheetWriter(width);
    productOrder.forEach(function(pid) {
      var pidTargets = targets[pid] || {};
      var sizes = sizeOrder[pid], numCols = sizes.length + 2;
      p.row(header(pid), '#1a5c2f', '#f5d020', true);
      p.row(['🎯 Target'].concat(sizes.map(function(sz) { return pidTargets[sz] || 0; }), ['']), '#fef3c7', '#92400e', true);
      var colTotals = sizes.map(function() { return 0; }), grand = 0;
      colorOrder[pid].forEach(function(cn, ci) {
        var line = ['Color ' + cn], rowTotal = 0;
        sizes.forEach(function(sz, si) {
          var toOrder = Math.max(0, (parseInt(pidTargets[sz]) || 0) - totalAt(pid, cn, sz));
          line.push(toOrder); rowTotal += toOrder; colTotals[si] += toOrder;
        });
        line.push(rowTotal); grand += rowTotal;
        var ri = p.row(line, ci % 2 === 0 ? '#fff9db' : '#ffffff', '#000000', false);
        p.cell(ri, 0, null, null, true);
        sizes.forEach(function(sz, si) { if (line[si + 1] > 0) p.cell(ri, si + 1, '#fee2e2', '#b91c1c', true); });
        if (rowTotal > 0) p.cell(ri, numCols - 1, '#fca5a5', '#7f1d1d', true);
      });
      var ti = p.row(['Total to Order'].concat(colTotals, [grand]), '#1a1a2e', '#ffffff', true);
      if (grand > 0) p.cell(ti, numCols - 1, '#dc2626', '#ffffff', true);
      p.row([], null, null, false);
    });

    var master = ss.getSheetByName('Master') || ss.insertSheet('Master');
    master.clear();
    m.write(master);
    master.autoResizeColumns(1, width);
    var plan = ss.getSheetByName('Order Plan') || ss.insertSheet('Order Plan');
    plan.clear();
    p.write(plan);
    plan.autoResizeColumns(1, width);

    var dateStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm');
    return { success: true, products: productOrder.length, updated: dateStr };

  } catch(e) { return { success: false, error: e.toString() }; }
}

// ─── STOCK HISTORY ────────────────────────────────────────────
// One row per change to any stock number: what changed, before → after, why, and who.
var HISTORY_SHEET   = 'Stock History';
var HISTORY_HEADERS = ['Date/Time', 'Store', 'Product ID', 'Color', 'Size', 'Change', 'Before', 'After', 'Action', 'Reference', 'By'];
var STOCK_TABS      = [];   // the old shop tabs (Bicasso 1 / 2 / Nana Stock) are an archive since 18 Nov 2026: edits there are not logged

function getHistorySheet(ss) {
  var sh = ss.getSheetByName(HISTORY_SHEET);
  if (!sh) {
    sh = ss.insertSheet(HISTORY_SHEET);
    sh.getRange(1, 1, 1, HISTORY_HEADERS.length).setValues([HISTORY_HEADERS])
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
  return sh;
}

// changes: [{store,pid,col,sz,before,after}] — unchanged quantities are skipped
function logHistory(ss, changes, action, ref, by) {
  var now = new Date();
  var rows = (changes || []).filter(function(c) { return c.force || c.before !== c.after; }).map(function(c) {
    return [now, c.store, c.pid, c.col, c.sz, c.after - c.before, c.before, c.after, c.action || action, c.ref || ref || '', by || ''];
  });
  if (!rows.length) return;
  try {
    var sh = getHistorySheet(ss);
    var start = sh.getLastRow() + 1;
    sh.getRange(start, 1, rows.length, HISTORY_HEADERS.length).setValues(rows);
    sh.getRange(start, 1, rows.length, 1).setNumberFormat(DATE_FMT);
  } catch (e) { /* history must never block a sale or transfer */ }
}

// Who made a change, from the password used
function whoIs(password, store) { return isEmployee(password) ? 'Palladium' : (store || ''); }

// Recent changes for one store (and optionally one product), newest first.
// A store may only read its own history; Palladium may read any.
function getStockHistory(b, store, productId) {
  if (!isEmployee(b.auth) && !isOwner(b.auth) && b.authStore !== store) return { success: false, error: 'You can only see your own store\'s history.' };
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName(HISTORY_SHEET);
    if (!sh || sh.getLastRow() < 2) return { success: true, rows: [] };
    var last = sh.getLastRow(), from = Math.max(2, last - 4999);
    var data = sh.getRange(from, 1, last - from + 1, HISTORY_HEADERS.length).getValues();
    var pid = normCode(productId), out = [];
    for (var i = data.length - 1; i >= 0 && out.length < 60; i--) {
      var d = data[i];
      if (String(d[1]) !== store) continue;
      if (pid && normCode(d[2]) !== pid) continue;
      out.push({ when: d[0] instanceof Date ? d[0].toISOString() : String(d[0]), color: String(d[3]), size: String(d[4]), change: Number(d[5]) || 0,
                 before: d[6], after: d[7], action: String(d[8]), ref: String(d[9]), by: String(d[10]) });
    }
    return { success: true, rows: out };
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

// Hand edits in the Google Sheet are logged too (simple trigger: runs on every edit by a person).
// Only the Stock column (F) of the four stock tabs counts. A pasted block has no old values,
// so those rows show only the new number.
function onEdit(e) {
  try {
    var sh = e.range.getSheet(), name = sh.getName().trim();
    var store = (name === INVENTORY_SHEET_NAME || OLD_INVENTORY_SHEET_NAMES.indexOf(name) > -1) ? 'Palladium'
              : (STOCK_TABS.indexOf(name) > -1 ? name.replace(/ Stock$/, '') : null);
    if (!store || e.range.getColumn() > 6 || e.range.getLastColumn() < 6) return;
    var single = e.range.getNumRows() === 1 && e.range.getNumColumns() === 1;
    var rows = sh.getRange(e.range.getRow(), 1, e.range.getNumRows(), 6).getValues();
    var by = '';
    try { by = Session.getActiveUser().getEmail(); } catch (x) {}
    var now = new Date(), out = [];
    rows.forEach(function(row) {
      if (!String(row[1]).trim()) return;
      var after = parseInt(row[5]) || 0;
      var before = single ? (parseInt(e.oldValue) || 0) : '';
      if (single && before === after) return;
      out.push([now, store, String(row[1]).trim(), String(row[3]).trim(), String(row[4]).trim(),
                single ? after - before : '', before, after, single ? 'Sheet edit' : 'Sheet edit (pasted)', '', by || 'Google Sheet']);
    });
    if (!out.length) return;
    var hs = getHistorySheet(e.source), start = hs.getLastRow() + 1;
    hs.getRange(start, 1, out.length, HISTORY_HEADERS.length).setValues(out);
    hs.getRange(start, 1, out.length, 1).setNumberFormat(DATE_FMT);
  } catch (err) { /* never interrupt typing in the sheet */ }
}

// Palladium's direct sale (relatives / walk-in customers), from its Cash tab: takes the pieces
// off Palladium Stock, and logs them in the Sales Log and Stock History. The money is saved to
// the Finance sheet separately by /api/drawer. All lines are checked before anything changes;
// a repeated saleId (a retry) changes nothing. items: [{ pid, col, sz, qty }]
function palladiumSell(b, items, saleId) {
  if (!b || !isEmployee(b.auth)) return { success: false, error: 'Please log out and log in again as Palladium.', needLogin: true };
  if (!saleId) return { success: false, error: 'Missing sale ID.' };
  items = (items || []).map(function(it) {
    return { pid: String(it.pid || '').trim(), col: String(it.col || '').trim(), sz: String(it.sz || '').trim(), qty: parseInt(it.qty) || 0 };
  }).filter(function(it) { return it.pid; });
  if (!items.length || items.length > 20) return { success: false, error: 'Pick the item.' };
  for (var i = 0; i < items.length; i++) if (items[i].qty <= 0) return { success: false, error: 'Quantity must be at least 1.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var log = getSalesLogSheet(ss);
    if (findLoggedSale(log, saleId + '#1')) return { success: true, alreadyDone: true };
    var sheet = getPalladiumSheet(ss);
    if (!sheet) return { success: false, error: 'Palladium stock tab not found.' };
    var data = sheet.getDataRange().getValues();
    var rowOf = {};
    for (var r = sheetDataStart(data); r < data.length; r++) {
      var k = String(data[r][1]).trim() + '|' + String(data[r][3]).trim() + '|' + String(data[r][4]).trim();
      if (rowOf[k] === undefined) rowOf[k] = r;
    }
    var left = {};
    for (var j = 0; j < items.length; j++) {
      var key = items[j].pid + '|' + items[j].col + '|' + items[j].sz;
      if (rowOf[key] === undefined) return { success: false, error: items[j].pid + ' colour ' + items[j].col + ' size ' + items[j].sz + ' is not in Palladium Stock.' };
      if (left[key] === undefined) left[key] = parseInt(data[rowOf[key]][5]) || 0;
      left[key] -= items[j].qty;
      if (left[key] < 0) return { success: false, error: items[j].pid + ' colour ' + items[j].col + ' size ' + items[j].sz + ': only ' + (parseInt(data[rowOf[key]][5]) || 0) + ' in stock.' };
    }
    var now = new Date(), stock = {}, logRows = [];
    items.forEach(function(it, n) {
      var key = it.pid + '|' + it.col + '|' + it.sz, row = rowOf[key];
      if (stock[key] === undefined) stock[key] = parseInt(data[row][5]) || 0;
      stock[key] -= it.qty;
      logRows.push([now, 'Palladium', String(data[row][0] || (it.pid + it.col + it.sz)), it.pid, it.col, it.sz, it.qty, stock[key], saleId + '#' + (n + 1)]);
    });
    Object.keys(stock).forEach(function(key) { sheet.getRange(rowOf[key] + 1, 6).setValue(stock[key]); });
    log.getRange(log.getLastRow() + 1, 1, logRows.length, SALES_LOG_HEADERS.length).setValues(logRows);
    logHistory(ss, Object.keys(stock).map(function(key) {
      var row = rowOf[key];
      return { store: 'Palladium', pid: String(data[row][1]).trim(), col: String(data[row][3]).trim(), sz: String(data[row][4]).trim(),
               before: parseInt(data[row][5]) || 0, after: stock[key] };
    }), 'Sale', saleId, 'Palladium');
    SpreadsheetApp.flush();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.toString() };
  } finally {
    lock.releaseLock();
  }
}

// ─── WEBSITE ORDERS → PALLADIUM STOCK ─────────────────────────
// Website (burmelin.com) orders are packed and sent from Palladium. The Finance import
// (Vercel api/_stripe.js) writes each paid order's items into the Finance sheet tab
// "Website Orders" with Stock = "To take off". Every hour (and right after Finance Refresh)
// this takes those pieces off Palladium Stock, logs them in Sales Log / Stock History as
// store "Palladium", and writes back "Taken off <time> · <code> <colour> <size>".
//
// The website names colours ("Olive Green 59#", "Navy Stripe"); Palladium uses a code and a
// colour number. The Stock sheet tab "Website Items" says which is which:
//   Website item | Website colour | Code | Colour
//   Long Sleeve Linen Shirt |            | T9027 |        <- colour blank: the number in the
//   Striped Linen Shirt     | Navy Stripe| T8028 | 2         website colour is used (59# -> 59)
// A line that can't be matched, or has too few pieces, says why and is tried again next hour.
var WEBSITE_ITEMS_TAB = 'Website Items';
var WEBSITE_ITEMS_HEADERS = ['Website item', 'Website colour', 'Code', 'Colour'];
var WEBSITE_ORDERS_TAB = 'Website Orders';      // in the Finance sheet
var WEBSITE_TODO = 'To take off';
var WEBSITE_HANDLER = 'websiteStockOffHourly';

function websiteItemsSheet(ss) {
  var sh = ss.getSheetByName(WEBSITE_ITEMS_TAB);
  if (!sh) {
    sh = ss.insertSheet(WEBSITE_ITEMS_TAB);
    sh.getRange(1, 1, 1, WEBSITE_ITEMS_HEADERS.length).setValues([WEBSITE_ITEMS_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// rows = "Website Items" rows (no header); hasRow(pid, col, sz) says if Palladium Stock has it.
// Returns { pid, col } or { error } in plain words.
function websiteMatch(rows, item, colour, size, hasRow) {
  var low = function(v) { return String(v || '').replace(/\s+/g, ' ').trim().toLowerCase(); };
  var it = low(item), co = low(colour), code = '', col = '', anyCode = '';
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (low(r[0]) !== it || !String(r[2] || '').trim()) continue;
    if (co && low(r[1]) === co && String(r[3] || '').trim()) { code = String(r[2]).trim(); col = String(r[3]).trim(); break; }
    if (!low(r[1]) && !code) code = String(r[2]).trim();
    if (!anyCode) anyCode = String(r[2]).trim();
  }
  if (!code) code = anyCode;   // the item is known by another colour's line
  if (!code) return { error: 'Needs code: no Palladium code for "' + item + '" in the Stock sheet tab Website Items' };
  if (!col) {
    var m = String(colour || '').match(/(\d+)\s*#?\s*$/);
    if (!m) return { error: 'Needs colour: which ' + code + ' colour number is "' + colour + '"? Add it in the Stock sheet tab Website Items' };
    col = m[1];
    // Palladium writes some colours with "#" (F1165 12#): use whichever it has
    if (!hasRow(code, col, size) && hasRow(code, col + '#', size)) col = col + '#';
  }
  return { pid: code, col: col };
}

function websiteStockOff() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var fin = SpreadsheetApp.openById(financeSheetFile().getId());
    var tab = fin.getSheetByName(WEBSITE_ORDERS_TAB);
    if (!tab || tab.getLastRow() < 2) return { success: true, done: 0, left: 0 };
    var lines = tab.getRange(2, 1, tab.getLastRow() - 1, 9).getValues();
    var todo = [];
    lines.forEach(function(r, i) {
      var st = String(r[8] || '').trim();
      if (st && !/^Taken off/i.test(st) && String(r[2] || '').trim()) todo.push(i);
    });
    if (!todo.length) return { success: true, done: 0, left: 0 };

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = getPalladiumSheet(ss);
    if (!sheet) return { success: false, error: 'Palladium stock tab not found.' };
    var data = sheet.getDataRange().getValues();
    var rowOf = {};
    for (var r = sheetDataStart(data); r < data.length; r++) {
      var k = String(data[r][1]).trim() + '|' + String(data[r][3]).trim() + '|' + String(data[r][4]).trim();
      if (rowOf[k] === undefined) rowOf[k] = r;
    }
    var hasRow = function(pid, col, sz) { return rowOf[pid + '|' + col + '|' + sz] !== undefined; };
    var items = websiteItemsSheet(ss);
    var map = items.getLastRow() >= 2 ? items.getRange(2, 1, items.getLastRow() - 1, 4).getValues() : [];
    var log = getSalesLogSheet(ss);

    // each line's number within its order, so a retry finds its own Sales Log line
    var nth = {}, seq = lines.map(function(r) { var id = String(r[2]); nth[id] = (nth[id] || 0) + 1; return nth[id]; });
    var now = new Date(), stamp = Utilities.formatDate(now, 'Asia/Bangkok', 'd MMM HH:mm');
    var stock = {}, logRows = [], changes = [], done = 0, left = 0;
    todo.forEach(function(i) {
      var L = lines[i], sz = String(L[5] || '').trim(), qty = parseInt(L[6], 10) || 1;
      var saleId = 'WEB-' + String(L[2]).trim() + '#' + seq[i];
      if (findLoggedSale(log, saleId)) { L[8] = 'Taken off (already) · ' + saleId; return; }
      var m = websiteMatch(map, L[3], L[4], sz, hasRow);
      if (m.error) { L[8] = m.error; left++; return; }
      var key = m.pid + '|' + m.col + '|' + sz, row = rowOf[key];
      if (row === undefined) { L[8] = 'Not in Palladium Stock: ' + m.pid + ' colour ' + m.col + ' size ' + sz; left++; return; }
      if (stock[key] === undefined) stock[key] = { before: parseInt(data[row][5], 10) || 0 };
      var have = stock[key].after !== undefined ? stock[key].after : stock[key].before;
      if (have < qty) { L[8] = 'Not enough stock: only ' + have + ' of ' + m.pid + ' colour ' + m.col + ' size ' + sz + ' at Palladium'; left++; return; }
      stock[key].after = have - qty;
      logRows.push([now, 'Palladium', String(data[row][0] || (m.pid + m.col + sz)), m.pid, m.col, sz, qty, stock[key].after, saleId]);
      L[8] = 'Taken off ' + stamp + ' · ' + m.pid + ' ' + m.col + ' ' + sz;
      done++;
    });
    Object.keys(stock).forEach(function(key) {
      if (stock[key].after === undefined) return;
      var row = rowOf[key];
      sheet.getRange(row + 1, 6).setValue(stock[key].after);
      changes.push({ store: 'Palladium', pid: String(data[row][1]).trim(), col: String(data[row][3]).trim(), sz: String(data[row][4]).trim(),
                     before: stock[key].before, after: stock[key].after });
    });
    if (logRows.length) log.getRange(log.getLastRow() + 1, 1, logRows.length, SALES_LOG_HEADERS.length).setValues(logRows);
    if (changes.length) logHistory(ss, changes, 'Website sale', 'Website', 'Website');
    tab.getRange(2, 9, lines.length, 1).setValues(lines.map(function(L) { return [L[8]]; }));
    SpreadsheetApp.flush();
    return { success: true, done: done, left: left };
  } catch (e) {
    return { success: false, error: e.toString() };
  } finally {
    lock.releaseLock();
  }
}
function websiteStockOffHourly() { var r = websiteStockOff(); if (!r.success) console.error('Website stock: ' + r.error); }

// Called on app requests: at most once a day, makes sure the hourly website stock trigger exists.
function ensureWebsiteStockTrigger() {
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (PASSWORD_PROPS.WEBSITE_CHECKED === today) return;
  try {
    PropertiesService.getScriptProperties().setProperty('WEBSITE_CHECKED', today);
    PASSWORD_PROPS.WEBSITE_CHECKED = today;
    websiteItemsSheet(SpreadsheetApp.getActiveSpreadsheet());
    var has = ScriptApp.getProjectTriggers().some(function(t) { return t.getHandlerFunction() === WEBSITE_HANDLER; });
    if (!has) ScriptApp.newTrigger(WEBSITE_HANDLER).timeBased().everyHours(1).create();
  } catch (e) { console.error('Website stock trigger check failed: ' + e); }
}

// ─── PALLADIUM RECOUNT ────────────────────────────────────────
// Since 21 Nov 2026 nobody types in the Palladium Stock tab: a recount (or any fix to a number)
// is done in the app, item by item, checked on a review screen, then saved here. Every changed
// size is written to Stock History: when, who counted, old -> new, the reason and a note.
var RECOUNT_REASONS = ['Recount', 'New delivery', 'Damaged', 'Found', 'Fix a mistake'];
var RECOUNT_MAX_LINES = 300;

function canRecount(b) { return !!b && (isEmployee(b.auth) || isOwner(b.auth)); }

// Names for "Who counted?": staff who work at Palladium
function palladiumCounters(b) {
  if (!canRecount(b)) return { success: false, error: 'Please log out and log in again as Palladium.', needLogin: true };
  var names = readStaffRows(SpreadsheetApp.getActiveSpreadsheet())
    .filter(function(s) { return s.places.indexOf('Palladium') > -1; })
    .map(function(s) { return s.name; });
  return { success: true, names: names };
}

// lines: [{ pid, col, sz, was, now }] — `was` is the number the phone showed. If the sheet no longer
// has that number (an order was sent meanwhile), nothing is saved and the fresh numbers come back.
// A repeated recountId (a retry after a dropped connection) changes nothing.
function palladiumRecount(b, lines, reason, note, countedBy, recountId) {
  if (!canRecount(b)) return { success: false, error: 'Please log out and log in again as Palladium.', needLogin: true };
  recountId = String(recountId || '').trim();
  if (!/^RC-[A-Za-z0-9]{4,20}$/.test(recountId)) return { success: false, error: 'Missing recount ID. Close the app and open it again.' };
  if (RECOUNT_REASONS.indexOf(reason) === -1) return { success: false, error: 'Choose a reason.' };
  note = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  countedBy = String(countedBy || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!countedBy) return { success: false, error: 'Choose who counted.' };
  var bad = null;
  lines = (lines || []).map(function(l) {
    var now = Number(l.now), was = Number(l.was);
    if (!(now >= 0 && now <= 9999 && Math.floor(now) === now) || !(Math.floor(was) === was)) bad = l;
    return { pid: String(l.pid || '').trim(), col: String(l.col || '').trim(), sz: String(l.sz || '').trim(), was: was, now: now };
  }).filter(function(l) { return l.pid && l.col && l.sz; });
  if (bad) return { success: false, error: 'Numbers must be whole pieces from 0 to 9999.' };
  if (!lines.length) return { success: false, error: 'Nothing changed.' };
  if (lines.length > RECOUNT_MAX_LINES) return { success: false, error: 'Too many lines at once (' + RECOUNT_MAX_LINES + ' max). Save in two parts.' };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (recountSaved(ss, recountId)) return { success: true, alreadyDone: true };
    var sheet = getPalladiumSheet(ss);
    if (!sheet) return { success: false, error: 'Palladium stock tab not found.' };
    var data = sheet.getDataRange().getValues();
    var rowOf = {};
    for (var r = sheetDataStart(data); r < data.length; r++) {
      var k = String(data[r][1]).trim() + '|' + String(data[r][3]).trim() + '|' + String(data[r][4]).trim();
      if (rowOf[k] === undefined) rowOf[k] = r;
    }
    var seen = {}, moved = [];
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i], key = l.pid + '|' + l.col + '|' + l.sz;
      if (seen[key]) return { success: false, error: l.pid + ' colour ' + l.col + ' size ' + l.sz + ' is listed twice.' };
      seen[key] = 1;
      if (rowOf[key] === undefined) return { success: false, error: l.pid + ' colour ' + l.col + ' size ' + l.sz + ' is not in Palladium Stock.' };
      var have = parseInt(data[rowOf[key]][5]) || 0;
      if (have !== l.was) moved.push({ pid: l.pid, col: l.col, sz: l.sz, was: l.was, now: have });
    }
    if (moved.length) {
      return { success: false, changedMeanwhile: moved,
               error: 'Stock changed while you were counting (an order or sale). Nothing was saved. The new numbers are shown — check them and save again.' };
    }
    var changes = [];
    lines.forEach(function(l) {
      var row = rowOf[l.pid + '|' + l.col + '|' + l.sz];
      if (l.now === l.was) return;
      sheet.getRange(row + 1, 6).setValue(l.now);
      changes.push({ store: 'Palladium', pid: l.pid, col: l.col, sz: l.sz, before: l.was, after: l.now });
    });
    var login = isEmployee(b.auth) ? 'Palladium' : 'Office';
    logHistory(ss, changes, 'Recount: ' + reason, recountId + (note ? ' · ' + note : ''), countedBy + ' (' + login + ' login)');
    SpreadsheetApp.flush();
    return { success: true, saved: changes.length };
  } catch (e) {
    return { success: false, error: e.toString() };
  } finally {
    lock.releaseLock();
  }
}

// ─── PALLADIUM: ADD A NEW ITEM, COLOUR OR SIZE ───────────────
// (8 Dec 2026) Nobody types in the Palladium Stock tab, so a product that is not there yet (or a
// new colour or size of one that is) is added from the app. New rows go at the bottom of the tab:
// ID (code+colour+size) | Product ID | Category | Color | Size | Stock. A size that is already in
// the tab is refused (change it with Recount). Every new size is logged in Stock History.
var ADD_MAX_LINES = 300;
var ADD_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;
var ADD_PART_RE = /^[A-Za-z0-9][A-Za-z0-9 #.\/-]{0,19}$/;

// lines: [{ col, sz, qty }]. name is used only for a code that is new to the tab (its category).
function palladiumAddItem(b, pid, name, lines, note, countedBy, addId) {
  if (!canRecount(b)) return { success: false, error: 'Please log out and log in again as Palladium.', needLogin: true };
  addId = String(addId || '').trim();
  if (!/^AD-[A-Za-z0-9]{4,20}$/.test(addId)) return { success: false, error: 'Missing ID. Close the app and open it again.' };
  pid = String(pid || '').replace(/\s+/g, '').toUpperCase();
  if (!ADD_CODE_RE.test(pid)) return { success: false, error: 'The code must be 2–20 letters or numbers (for example T9027C).' };
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  note = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  countedBy = String(countedBy || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!countedBy) return { success: false, error: 'Choose who counted.' };
  var bad = null, seen = {}, twice = null;
  lines = (lines || []).map(function(l) {
    var col = String(l.col == null ? '' : l.col).replace(/\s+/g, ' ').trim();
    var sz = String(l.sz == null ? '' : l.sz).replace(/\s+/g, ' ').trim().toUpperCase();
    var qty = Number(l.qty);
    if (!ADD_PART_RE.test(col) || !ADD_PART_RE.test(sz) || !(qty >= 0 && qty <= 9999 && Math.floor(qty) === qty)) bad = l;
    var k = col.toLowerCase() + '|' + sz;
    if (seen[k]) twice = col + ' size ' + sz;
    seen[k] = 1;
    return { col: col, sz: sz, qty: qty };
  });
  if (bad) return { success: false, error: 'Colours and sizes: up to 20 letters or numbers. Pieces: whole numbers from 0 to 9999.' };
  if (twice) return { success: false, error: twice + ' is listed twice.' };
  if (!lines.length) return { success: false, error: 'Add at least one colour and one size.' };
  if (lines.length > ADD_MAX_LINES) return { success: false, error: 'Too many sizes at once (' + ADD_MAX_LINES + ' max). Save in two parts.' };

  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (recountSaved(ss, addId)) return { success: true, alreadyDone: true };
    var sheet = getPalladiumSheet(ss);
    if (!sheet) return { success: false, error: 'Palladium stock tab not found.' };
    var data = sheet.getDataRange().getValues();
    var have = {}, category = '', sheetPid = '', lastUsed = sheetDataStart(data);   // header row
    for (var r = sheetDataStart(data); r < data.length; r++) {
      var rp = String(data[r][1]).trim();
      if (rp || String(data[r][0]).trim()) lastUsed = r + 1;
      if (rp.toUpperCase() !== pid) continue;
      if (!sheetPid) sheetPid = rp;
      if (!category) category = String(data[r][2]).trim();
      have[String(data[r][3]).trim().toLowerCase() + '|' + String(data[r][4]).trim().toUpperCase()] = 1;
    }
    var isNew = !category && !Object.keys(have).length;
    if (isNew && !name) return { success: false, error: 'Type the product name for the new code ' + pid + '.' };
    if (!category) category = name;
    var already = lines.filter(function(l) { return have[l.col.toLowerCase() + '|' + l.sz]; });
    if (already.length) {
      return { success: false, already: already.map(function(l) { return { col: l.col, sz: l.sz }; }),
               error: pid + ' already has ' + already.map(function(l) { return l.col + ' size ' + l.sz; }).join(', ')
                    + ' in Palladium Stock. Take those out here and change them with ✏️ Recount.' };
    }
    if (sheetPid) pid = sheetPid;   // spelled as the tab already has it
    var rows = lines.map(function(l) { return [pid + l.col.replace(/\s+/g, '') + l.sz, pid, category, l.col, l.sz, l.qty]; });
    var range = sheet.getRange(lastUsed + 1, 1, rows.length, 6);
    range.setNumberFormat('@');                                    // keep "01" or "048" as typed
    sheet.getRange(lastUsed + 1, 6, rows.length, 1).setNumberFormat('0');
    range.setValues(rows);
    var login = isEmployee(b.auth) ? 'Palladium' : 'Office';
    logHistory(ss, lines.map(function(l) {
      return { store: 'Palladium', pid: pid, col: l.col, sz: l.sz, before: 0, after: l.qty, force: true };   // 0 pcs too
    }), isNew ? 'New item' : 'New colour/size', addId + (note ? ' · ' + note : ''), countedBy + ' (' + login + ' login)');
    SpreadsheetApp.flush();
    return { success: true, pid: pid, category: category, added: rows.length, pcs: lines.reduce(function(t, l) { return t + l.qty; }, 0), isNew: isNew };
  } catch (e) {
    return { success: false, error: e.toString() };
  } finally {
    lock.releaseLock();
  }
}

// Was this recount already written to Stock History? (looks at the newest 3,000 rows)
function recountSaved(ss, recountId) {
  var sh = ss.getSheetByName(HISTORY_SHEET);
  if (!sh || sh.getLastRow() < 2) return false;
  var last = sh.getLastRow(), from = Math.max(2, last - 2999);
  var refs = sh.getRange(from, 10, last - from + 1, 1).getValues();
  for (var i = refs.length - 1; i >= 0; i--) {
    var ref = String(refs[i][0]);
    if (ref === recountId || ref.indexOf(recountId + ' · ') === 0) return true;
  }
  return false;
}

// ─── SALES REPORT ─────────────────────────────────────────────
// Palladium only: every sale line of the last `days` days, for the app to total up
function getSalesReport(b, days) {
  if (!isEmployee(b.auth)) return { success: false, error: 'Only Palladium can see the sales report.' };
  try {
    days = Math.min(Math.max(parseInt(days) || 7, 1), 92);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var log = ss.getSheetByName(SALES_LOG_SHEET);
    if (!log || log.getLastRow() < 2) return { success: true, lines: [], days: days };
    var tz = Session.getScriptTimeZone();
    var since = new Date(); since.setDate(since.getDate() - (days - 1));
    var sinceKey = Utilities.formatDate(since, tz, 'yyyy-MM-dd');
    var last = log.getLastRow(), from = Math.max(2, last - 9999);
    var rows = log.getRange(from, 1, last - from + 1, SALES_LOG_HEADERS.length).getValues();
    var lines = [];
    rows.forEach(function(r) {
      if (!(r[0] instanceof Date)) return;
      var day = Utilities.formatDate(r[0], tz, 'yyyy-MM-dd');
      if (day < sinceKey) return;
      lines.push([day, String(r[1]), String(r[3]), String(r[4]), String(r[5]), parseInt(r[6]) || 0]);
    });
    return { success: true, lines: lines, days: days, since: sinceKey };
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

// ─── DAILY BACKUP ─────────────────────────────────────────────
// Every night a copy of this stock sheet AND the finance sheet goes into the Drive folder
// "Burmelin Backups"; the newest 30 copies of each are kept. The nightly trigger installs
// itself (checked once a day from a normal app request), so nobody has to run anything.
// setupDailyBackup() can still be run by hand from the Apps Script editor.
var BACKUP_FOLDER = 'Burmelin Backups';
var BACKUP_KEEP   = 30;
// The Finance sheet's address is not kept in this public code (audit, 12 Dec 2026): it is the
// Script Property FINANCE_SHEET_ID. Until that is set, the backup finds the sheet by its name.
var FINANCE_SHEET_NAME = 'Burmelin_Finance_NewX';
function financeSheetFile() {
  var id = String(PropertiesService.getScriptProperties().getProperty('FINANCE_SHEET_ID') || '').trim();
  if (id) return DriveApp.getFileById(id);
  var it = DriveApp.getFilesByName(FINANCE_SHEET_NAME);
  if (!it.hasNext()) throw new Error('No Script Property FINANCE_SHEET_ID, and no file named ' + FINANCE_SHEET_NAME);
  var file = it.next();
  PropertiesService.getScriptProperties().setProperty('FINANCE_SHEET_ID', file.getId());   // found once, kept
  return file;
}

function backupOne(file, folder, stamp) {
  var base = file.getName() + ' — backup ';
  file.makeCopy(base + stamp, folder);
  var files = [], f = folder.getFiles();
  while (f.hasNext()) { var x = f.next(); if (x.getName().indexOf(base) === 0) files.push(x); }
  files.sort(function(a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUP_KEEP).forEach(function(old) { old.setTrashed(true); }); // stays in Drive's trash for 30 days
}

function dailyBackup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var it = DriveApp.getFoldersByName(BACKUP_FOLDER);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  backupOne(DriveApp.getFileById(ss.getId()), folder, stamp);
  try { backupOne(financeSheetFile(), folder, stamp); }
  catch (e) { console.error('Finance sheet backup failed: ' + e); }
}

function setupDailyBackup() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(23).create();
  dailyBackup();
}

// Called on app requests: at most once a day, makes sure the nightly backup trigger exists
// (and makes a first backup when it had to create it). Never gets in the way of the request.
function ensureBackupTrigger() {
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (PASSWORD_PROPS.BACKUP_CHECKED === today) return;
  try {
    PropertiesService.getScriptProperties().setProperty('BACKUP_CHECKED', today);
    PASSWORD_PROPS.BACKUP_CHECKED = today;
    var has = ScriptApp.getProjectTriggers().some(function(t) { return t.getHandlerFunction() === 'dailyBackup'; });
    if (!has) {
      ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(23).create();
      dailyBackup();
    }
  } catch (e) { console.error('Backup trigger check failed: ' + e); }
}

// ─── DAILY STATEMENT EMAIL (7 AM) ─────────────────────────────
// Every morning between 7 and 8 AM (Bangkok) yesterday's daily statement (the same page as
// Finance → Reports → Statement) is emailed to everyone listed in the "Daily Email" tab of
// this stock sheet, column A, one address per row, with the statement as a PDF attached (easy
// to forward to the WeChat group). The owner adds or removes people in that tab; nothing
// else to change. Addresses are kept in the sheet, not in this public code.
// The numbers come from finance/statement.js, which the deploy copies here as Statement.gs.
// The 6 AM Loyverse import (Vercel) runs first, so yesterday's sales are in.
// The trigger installs itself on the first app request (like the nightly backup).
// sendStatementEmailNow() can be run from the Apps Script editor to send one at once.
var EMAIL_TAB       = 'Daily Email';
var EMAIL_HOUR      = 7;
var EMAIL_HANDLER   = 'dailyStatementEmail';
var EMAIL_HEAD      = ['Send to (one email per row)', 'Last sent'];

function emailTab(ss) {
  ss = ss || SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(EMAIL_TAB);
  if (!sh) {
    sh = ss.insertSheet(EMAIL_TAB);
    sh.getRange(1, 1, 1, 2).setValues([EMAIL_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
// The addresses in column A (row 2 down) that look like email addresses
function statementRecipients(sh) {
  var n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, 1).getValues()
    .map(function(r) { return String(r[0] || '').trim(); })
    .filter(function(a) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(a); });
}

function isDateValue(v) { return Object.prototype.toString.call(v) === '[object Date]'; }

// Master Entry and Lists of the Finance sheet, in the shape finance/statement.js expects
// (the same as /api/transactions and /api/dashboard give the Finance page)
function financeForStatement() {
  var fin = SpreadsheetApp.openById(financeSheetFile().getId());
  var tz = Session.getScriptTimeZone();
  var num = function(v) {
    var n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(/[^0-9.-]/g, ''));
    return isFinite(n) ? n : 0;
  };
  var me = fin.getSheetByName('Master Entry');
  var last = me.getLastRow();
  var rows = last >= 2 ? me.getRange(2, 1, last - 1, 12).getValues() : [];
  var tx = [];
  rows.forEach(function(r, i) {
    if (r[0] === '' || r[0] == null) return;
    var date = isDateValue(r[0]) ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd') : String(r[0]);
    tx.push({
      row: i + 2, date: date, shop: String(r[1] || ''), customer: String(r[2] || ''),
      category: String(r[3] || ''), type: String(r[4] || ''),
      cashIn: num(r[5]), bankIn: num(r[6]), cashOut: num(r[7]), bankOut: num(r[8]), creditAmount: num(r[9]),
      notes: String(r[11] || '').replace(/\s*\[-?[\d.]+\|-?[\d.]+\|-?[\d.]+\]\s*$/, ''),   // the import's amount stamp
    });
  });
  var lists = { shops: [], customers: [], categories: [] };
  var ls = fin.getSheetByName('Lists');
  if (ls) {
    ls.getRange('A2:F30').getValues().forEach(function(r) {
      if (r[0] !== '') lists.categories.push({ name: String(r[0]), type: String(r[1] || '') });
      if (r[3] !== '') lists.shops.push(String(r[3]));
      if (r[4] !== '') lists.customers.push(String(r[4]));
    });
  }
  return { fin: fin, tx: tx, lists: lists };
}

// Did the 6 AM Loyverse import succeed today? (newest OK line of the Sync Log, written by Vercel)
function importRanToday(fin, today) {
  try {
    var sh = fin.getSheetByName('Sync Log');
    if (!sh || sh.getLastRow() < 2) return false;
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    for (var i = vals.length - 1; i >= 0; i--) {
      if (vals[i][1] !== 'OK') continue;
      var when = isDateValue(vals[i][0]) ? vals[i][0] : new Date(String(vals[i][0]));
      if (isNaN(when)) continue;
      return Statement.bkkDate(when) === today;
    }
  } catch (e) { console.error('Sync Log check: ' + e); }
  return false;
}

// Short CSS for the email and its PDF (the statement part of finance/styles.css)
var STATEMENT_CSS = [
  'body{margin:0;padding:12px;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111}',
  '.stmt{font-size:12px;line-height:1.35;max-width:760px}',
  '.st-head{border-bottom:2px solid #111;padding-bottom:6px;margin-bottom:8px}',
  '.st-brand{font-size:10px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;color:#555}',
  'h2{font-size:19px;margin:1px 0}.st-period{font-size:13px;font-weight:600}',
  '.st-made{font-size:10px;color:#666;margin-top:4px}',
  'h3{font-size:13px;margin:16px 0 6px;padding-bottom:3px;border-bottom:1px solid #111;text-transform:uppercase;letter-spacing:.05em}',
  'h3 span{font-weight:400;text-transform:none;letter-spacing:0;color:#666;font-size:11px}',
  'table{width:100%;border-collapse:collapse}',
  'th,td{padding:4px 5px;text-align:left;vertical-align:top;border-bottom:1px solid #e3e3e3}',
  'th{font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#555;border-bottom:1px solid #999}',
  '.num{text-align:right;white-space:nowrap}.nowrap{white-space:nowrap}',
  '.tot{font-weight:700;background:#f5f5f5}',
  'tr.strong td{font-weight:800}tr.rule td{border-top:1.5px solid #111}tr.muted td{color:#666}',
  'tr.sect td{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:#0054A5;padding-top:9px;border-bottom:none}',
  'tfoot td{font-weight:800;border-top:1.5px solid #111;border-bottom:none}',
  '.st-kpis div{display:inline-block;vertical-align:top;width:45%;border:1px solid #ddd;border-radius:8px;padding:7px 9px;margin:12px 8px 0 0}',
  '.st-kpis span{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#555;font-weight:700}',
  '.st-kpis b{display:block;font-size:17px}.st-kpis small{color:#666;font-size:10px}',
  '.note{color:#666;font-size:11px}.st-none{color:#666}.st-cats{font-size:11px;color:#444;margin-top:6px}',
  '.st-foot{margin-top:16px;font-size:10px;color:#666;border-top:1px solid #ddd;padding-top:6px}',
  '.st-warn{border:1px solid #c77700;background:#fff6e5;padding:8px 10px;border-radius:6px;margin-bottom:10px;font-size:12px}',
].join('\n');

// Builds yesterday's statement and emails it. force: send even if it was already sent today.
function sendStatementEmail(force) {
  var sh = emailTab();
  var to = statementRecipients(sh);
  if (!to.length) return { success: false, error: 'No email addresses in the "' + EMAIL_TAB + '" tab' };
  var props = PropertiesService.getScriptProperties();
  var today = Statement.bkkDate(new Date());
  var day = Statement.dayBefore(today);
  if (!force && props.getProperty('STATEMENT_SENT') === day) return { success: true, skipped: 'already sent', day: day };

  var data = financeForStatement();
  var s = Statement.build(data.tx, data.lists, day, day);
  s.madeAt = new Date();
  var warn = importRanToday(data.fin, today) ? '' :
    '<p class="st-warn"><b>Note:</b> the 6 AM Loyverse import has not finished today, so some of ' +
    Statement.longDate(day) + "'s sales may be missing. Open Finance and tap Refresh for the full numbers.</p>";
  var page = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + STATEMENT_CSS + '</style></head><body>' +
             warn + '<article class="stmt">' + Statement.html(s) + '</article></body></html>';
  var name = 'Burmelin-statement-' + day;
  var pdf = Utilities.newBlob(page, 'text/html', name + '.html').getAs('application/pdf').setName(name + '.pdf');
  var subject = BUSINESS_NAME + ' Daily Statement — ' + Statement.longDate(day, true);
  var plain = subject + '\n\nSales ฿' + Math.round(s.sales.total).toLocaleString('en-US') +
              ' · Closing cash + bank ฿' + Math.round(s.close.total).toLocaleString('en-US') +
              '\nThe full statement is attached as a PDF.';
  GmailApp.sendEmail(to.join(','), subject, plain, { htmlBody: page, attachments: [pdf], name: BUSINESS_NAME + ' Office' });

  props.setProperty('STATEMENT_SENT', day);
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'd MMM yyyy HH:mm');
  sh.getRange(2, 2).setValue(Statement.longDate(day) + ' sent ' + stamp + ' to ' + to.length);
  return { success: true, day: day, sentTo: to.length };
}

// The 7 AM trigger. A failure is written in the tab and emailed to the script's owner.
function dailyStatementEmail() {
  try { sendStatementEmail(false); }
  catch (e) {
    console.error('Daily statement email failed: ' + e);
    try {
      emailTab().getRange(2, 2).setValue('FAILED ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'd MMM HH:mm') + ': ' + e);
      var me = Session.getEffectiveUser().getEmail();
      if (me) GmailApp.sendEmail(me, BUSINESS_NAME + ' daily statement was NOT sent', 'The 7 AM statement email failed: ' + e +
        '\n\nOpen Finance → Reports → Statement and share it by hand today.');
    } catch (e2) { console.error(e2); }
  }
}

// Run from the Apps Script editor to send yesterday's statement now (even if already sent)
function sendStatementEmailNow() { return sendStatementEmail(true); }

// Called on app requests: at most once a day, makes sure the 7 AM trigger and the tab exist.
function ensureStatementEmailTrigger() {
  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (PASSWORD_PROPS.EMAIL_CHECKED === today) return;
  try {
    PropertiesService.getScriptProperties().setProperty('EMAIL_CHECKED', today);
    PASSWORD_PROPS.EMAIL_CHECKED = today;
    emailTab();
    var has = ScriptApp.getProjectTriggers().some(function(t) { return t.getHandlerFunction() === EMAIL_HANDLER; });
    if (!has) ScriptApp.newTrigger(EMAIL_HANDLER).timeBased().everyDays(1).atHour(EMAIL_HOUR).create();
  } catch (e) { console.error('Statement email trigger check failed: ' + e); }
}

// ─── OWNER LOGIN ──────────────────────────────────────────────
// Opens the owner's Leave screen. Set the first password (or change it) from the Logins tab, row "Owner".
function verifyOwner(password) {
  if (!isOwner(password)) {
    var reset = applyResetPassword('Owner', password);
    if (reset && reset.error) return { success: false, error: reset.error, showError: true };
    if (!reset) {
      if (!OWNER_PASS) return { success: false, error: 'No Office password yet. Type one in the Logins tab, row "Owner", then log in with it.', showError: true };
      return { success: false, error: 'Wrong password.' };
    }
  }
  return { success: true };
}

// The Board's login (/board/ page): look only. Same rules as the Office login above.
function verifyBoard(password) {
  if (!isBoard(password)) {
    var reset = applyResetPassword('Board', password);
    if (reset && reset.error) return { success: false, error: reset.error, showError: true };
    if (!reset) {
      if (!BOARD_PASS) return { success: false, error: 'No Board password yet. The Office types one in the Logins tab, row "Board".', showError: true };
      if (!boardPass()) return { success: false, error: 'The Board password is the same as another login. The Office must type a different one in the Logins tab.', showError: true };
      return { success: false, error: 'Wrong password.' };
    }
  }
  return { success: true };
}

// ─── LEAVE REQUESTS ───────────────────────────────────────────
// Staff (on a logged-in shop phone) choose their name, enter their PIN, and request a day off or
// sick leave. The owner approves or declines on the Leave screen. Staff and their rules live in
// the "Staff" tab, edited in the sheet: Name, Works at, Day off rule (flexible / fixed),
// Days off per month, Fixed day off, and New PIN. A PIN typed in New PIN is turned into the
// Password hash/salt the first time it's used, and the cell is cleared.
var STAFF_SHEET    = 'Staff';
var LEAVE_SHEET    = 'Leave';
// "Half day" (column K) is empty for a full day, or First half / Second half of the shop day
// (Morning / Afternoon are read the same). Older rows have no column K and count as full days.
var LEAVE_HEADERS  = ['Request ID', 'Requested', 'Employee ID', 'Name', 'Type', 'Date', 'Reason', 'Status', 'Decided', 'Owner note', 'Half day'];
var LEAVE_TYPES    = { dayoff: 'Day off', sick: 'Sick leave' };
var LEAVE_HALVES   = { morning: 'First half', afternoon: 'Second half' };
var HALF_OF_CELL   = { 'first half': 'morning', 'morning': 'morning', 'second half': 'afternoon', 'afternoon': 'afternoon' };
// Each shop's opening and closing time (24-hour 'HH:MM'; midnight closing is '24:00'). A half
// day is the first or second half of the person's own shop day, split at the middle (to the
// nearest 15 minutes). Empty = not known: the app then shows only "First half" / "Second half".
var SHOP_HOURS = {
  'Bicasso 1':    { opens: '10:00', closes: '21:30' },
  'Bicasso 2':    { opens: '10:00', closes: '21:30' },
  'Bicasso Nana': { opens: '13:00', closes: '24:00' }
};
function minutesOf(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim()); return m ? +m[1] * 60 + +m[2] : null; }
function clockText(min) {
  var h = Math.floor(min / 60) % 24, m = min % 60;
  return ((h + 11) % 12 + 1) + ':' + ('0' + m).slice(-2) + (h < 12 ? ' AM' : ' PM');
}
// { morning: '9:00 AM – 1:30 PM', afternoon: '1:30 PM – 6:00 PM' } for a staff member's shop, or blanks
function halfTimesFor(s) {
  var shop = s && s.places.filter(function(p) { return SHOP_HOURS[p]; })[0];
  var h = shop && SHOP_HOURS[shop], open = h && minutesOf(h.opens), close = h && minutesOf(h.closes);
  if (open == null || close == null || close <= open) return { morning: '', afternoon: '' };
  var mid = open + Math.round((close - open) / 30) * 15;   // the middle, to the nearest 15 minutes
  return { morning: clockText(open) + ' – ' + clockText(mid), afternoon: clockText(mid) + ' – ' + clockText(close) };
}
// Adds the hours to each half-day request (the hours of that person's shop)
function withHalfTimes(requests, staff) {
  return requests.map(function(r) {
    if (r.half) r.time = halfTimesFor(staff.filter(function(s) { return s.id === r.staffId; })[0])[r.half] || '';
    return r;
  });
}
var WORK_PLACES    = ['Bicasso 1', 'Bicasso 2', 'Bicasso Nana', 'Palladium'];
var WEEKDAYS       = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
var LEAVE_NOTICE_DAYS = 3;     // a full day off must be asked at least this many days ahead (a half day can be today)
var SICK_MAX_DAYS     = 7;     // one sick-leave request covers at most this many days
var DAYOFF_MAX_DAYS   = 14;    // one day-off request covers at most this many days in a row
var PIN_MIN           = 4;
var PIN_TRIES         = 5;     // wrong PINs in a row before a 10-minute pause

function hashPin(salt, pin) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + pin)
    .map(function(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function todayKey() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function addDaysKey(key, n) { var d = new Date(key + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function weekdayOf(key) { return WEEKDAYS[new Date(key + 'T12:00:00Z').getUTCDay()]; }
function prettyMonth(m) { return ['January','February','March','April','May','June','July','August','September','October','November','December'][parseInt(m.slice(5, 7), 10) - 1]; }
function prettyDay(key) {
  var d = new Date(key + 'T12:00:00Z');
  return WEEKDAYS[d.getUTCDay()].slice(0, 3) + ' ' + d.getUTCDate() + ' ' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()];
}
function dateKeyOf(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '').trim());
  return m ? m[0] : '';
}

// Staff rows, found by column name so the tab can have extra columns. Fills in missing IDs.
function readStaffRows(ss, sh) {
  sh = sh || ss.getSheetByName(STAFF_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var data = sh.getDataRange().getValues();
  var head = data[0].map(function(h) { return String(h).trim().toLowerCase(); });
  var col = function(name) { return head.indexOf(name); };
  var c = { id: col('id'), name: col('name'), places: col('works at'), rule: col('day off rule'), perMonth: col('days off per month'),
            fixed: col('fixed day off'), hash: col('password hash'), salt: col('password salt'), newPin: col('new pin') };
  if (c.name < 0) return [];
  var out = [];
  for (var r = 1; r < data.length; r++) {
    var row = data[r], name = String(row[c.name] || '').trim().replace(/\s+/g, ' ');
    if (!name) continue;
    var id = c.id > -1 ? String(row[c.id] || '').trim() : '';
    if (!id && c.id > -1) {                              // a row added by hand in the sheet
      id = 'E' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
      sh.getRange(r + 1, c.id + 1).setValue(id);
    }
    var cell = function(k) { return c[k] > -1 ? row[c[k]] : ''; };
    var rule = String(cell('rule')).trim().toLowerCase() === 'fixed' ? 'fixed' : 'flexible';
    var perMonth = parseInt(cell('perMonth')); if (isNaN(perMonth)) perMonth = 2;
    var fixedDay = String(cell('fixed')).trim(); fixedDay = fixedDay.charAt(0).toUpperCase() + fixedDay.slice(1).toLowerCase();
    out.push({ row: r + 1, id: id || ('row' + (r + 1)), name: name,
               places: String(cell('places')).split(',').map(function(s) { return s.trim(); })
                         .map(function(p) { return /^nana$/i.test(p) ? 'Bicasso Nana' : /^(warehouse)$/i.test(p) ? 'Palladium' : p; })
                         .filter(function(p) { return WORK_PLACES.indexOf(p) > -1; }),
               dayOffRule: rule, daysOffPerMonth: rule === 'flexible' ? perMonth : 0,
               fixedDayOff: rule === 'fixed' ? fixedDay : '',
               hash: String(cell('hash') || ''), salt: String(cell('salt') || ''), newPin: String(cell('newPin') || ''),
               cols: c });
  }
  return out;
}
function staffOut(s) {
  return { id: s.id, name: s.name, places: s.places, dayOffRule: s.dayOffRule, daysOffPerMonth: s.daysOffPerMonth, fixedDayOff: s.fixedDayOff };
}

function leaveSheet(ss) {
  var sh = ss.getSheetByName(LEAVE_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LEAVE_SHEET);
    sh.getRange(1, 1, 1, LEAVE_HEADERS.length).setValues([LEAVE_HEADERS])
      .setFontWeight('bold').setBackground('#0054A5').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
  // Sheets made before half days: add the "Half day" column
  var n = LEAVE_HEADERS.length;
  if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
  if (!String(sh.getRange(1, n).getValue()).trim()) {
    sh.getRange(1, n).setValue(LEAVE_HEADERS[n - 1]).setFontWeight('bold').setBackground('#0054A5').setFontColor('#ffffff');
  }
  return sh;
}
// How much of a day one leave row takes: 1, or 0.5 for a half day
function leaveAmount(l) { return l.half ? 0.5 : 1; }
function readLeave(ss) {
  var sh = ss.getSheetByName(LEAVE_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var cols = Math.min(LEAVE_HEADERS.length, sh.getMaxColumns());
  return sh.getRange(2, 1, sh.getLastRow() - 1, cols).getValues().map(function(r, i) {
    var half = String(r[10] || '').trim().toLowerCase();
    return { row: i + 2, id: String(r[0]), requested: r[1] instanceof Date ? cellDateText(r[1]) : String(r[1] || ''),
             staffId: String(r[2]), name: String(r[3]), type: String(r[4]) === 'Sick leave' ? 'sick' : 'dayoff',
             date: dateKeyOf(r[5]), reason: String(r[6] || ''), status: String(r[7] || 'Pending'),
             decided: r[8] instanceof Date ? cellDateText(r[8]) : String(r[8] || ''), note: String(r[9] || ''),
             half: HALF_OF_CELL[half] || '' };
  }).filter(function(l) { return l.id && l.date; });
}
function isActiveLeave(l) { return l.status === 'Pending' || l.status === 'Approved'; }

// One entry per request (a request can cover several days in a row)
function groupLeave(rows) {
  var by = {}, order = [];
  rows.forEach(function(l) {
    if (!by[l.id]) { by[l.id] = { id: l.id, staffId: l.staffId, name: l.name, type: l.type, dates: [], reason: l.reason,
                                  status: l.status, requested: l.requested, decided: l.decided, note: l.note,
                                  half: l.half, days: 0 }; order.push(l.id); }
    by[l.id].dates.push(l.date);
    by[l.id].days += leaveAmount(l);
  });
  return order.map(function(id) { by[id].dates.sort(); return by[id]; });
}

// Who's covering each shop on a day. Returns a sentence describing the gap, or null.
// extraOff: an employee id to treat as off as well (the request being checked).
// A half day off only takes the person away for that half, so each half of the day is checked
// on its own (two people off in different halves still leave the shop covered).
// extraHalf: the half the request being checked is for ('' or missing = the whole day).
function coverageGap(date, staff, leave, extraOff, extraHalf) {
  var first = coverageGapAt(date, staff, leave, extraOff, extraHalf, 'morning');
  var second = coverageGapAt(date, staff, leave, extraOff, extraHalf, 'afternoon');
  if (first && second) return first === second ? first : first + ' (first half), and ' + second + ' (second half)';
  if (first) return first + ' (first half of the day)';
  if (second) return second + ' (second half of the day)';
  return null;
}
function coverageGapAt(date, staff, leave, extraOff, extraHalf, half) {
  var covers = function(h) { return !h || h === half; };
  var off = function(s) {
    return (s.dayOffRule === 'fixed' && s.fixedDayOff === weekdayOf(date)) || (s.id === extraOff && covers(extraHalf))
      || leave.some(function(l) { return l.staffId === s.id && l.date === date && isActiveLeave(l) && covers(l.half); });
  };
  var has = function(s, p) { return s.places.indexOf(p) > -1; };
  var bicasso = staff.filter(function(s) { return (has(s, 'Bicasso 1') || has(s, 'Bicasso 2')) && !has(s, 'Palladium'); });
  if (bicasso.length >= 2 && bicasso.filter(function(s) { return !off(s); }).length < 2) {
    return 'only ' + bicasso.filter(function(s) { return !off(s); }).length + ' Bicasso staff would be working on ' + prettyDay(date) + ', and Bicasso 1 and Bicasso 2 need one each';
  }
  var nana = staff.filter(function(s) { return has(s, 'Bicasso Nana') && !has(s, 'Palladium'); });
  var cover = staff.filter(function(s) { return has(s, 'Bicasso Nana') && has(s, 'Palladium'); });
  var warehouse = staff.filter(function(s) { return has(s, 'Palladium'); });
  if (nana.length && nana.every(off)) {
    // One warehouse employee goes to Nana and another stays at the warehouse
    if (!cover.some(function(s) { return !off(s); })) {
      return 'Nana would have nobody on ' + prettyDay(date) + (cover.length ? ': no warehouse employee who covers Nana is free' : ': no warehouse employee is set up to cover Nana');
    }
    if (warehouse.filter(function(s) { return !off(s); }).length < 2) {
      return 'Nana would have nobody on ' + prettyDay(date) + ': covering Nana would leave the warehouse empty';
    }
  }
  return null;
}

// A staff member's pass on this phone: "v1s.<base64 {s: id, t, f}>.<signature>", where f is
// a fingerprint of their PIN, so a new PIN signs old phones out. Lasts 30 days, renewed in use.
function staffFingerprint(s) { return tokenSign('staff|' + s.hash).slice(0, 16); }
function issueStaffToken(s) {
  var head = 'v1s.' + Utilities.base64EncodeWebSafe(JSON.stringify({ s: s.id, t: Date.now(), f: staffFingerprint(s) }));
  return head + '.' + tokenSign(head);
}
function readStaffToken(token, staff) {
  var parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1s' || tokenSign(parts[0] + '.' + parts[1]) !== parts[2]) return null;
  var p;
  try { p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[1])).getDataAsString()); } catch (e) { return null; }
  if (!p || !(p.t > 0) || Date.now() - p.t > TOKEN_DAYS * DAY_MS) return null;
  var s = staff.filter(function(x) { return x.id === p.s; })[0];
  if (!s || !s.hash || staffFingerprint(s) !== p.f) return null;
  return { staff: s, t: p.t };
}
// Each shop login only serves the people who work there ("Works at" includes that shop).
// Warehouse (Palladium) staff don't take leave: they cover Nana, so they're never listed.
// Staff of the logged-in shop; the Burmelin login covers the staff of Bicasso 1 and Bicasso 2
function worksAt(s, b) {
  if (s.places.indexOf('Palladium') > -1) return false;
  return (SHARED_STOCK[b.authStore] || [b.authStore]).some(function(shop) { return s.places.indexOf(shop) > -1; });
}
function loginLabel(b) { return SHARED_STOCK[b.authStore] ? SHARED_SHOP : b.authStore; }

// The staff member behind b.staffToken, or an error reply
function leaveWho(b, ss, staff) {
  if (!isLoggedIn(b)) return { error: { success: false, error: 'Please log out and log in again.', needLogin: true } };
  var who = readStaffToken(b.staffToken, staff || readStaffRows(ss));
  if (!who) return { error: { success: false, error: 'Please choose your name and enter your PIN again.', needStaff: true } };
  if (!worksAt(who.staff, b)) return { error: { success: false, error: 'This phone is logged in to ' + loginLabel(b) + '. Choose your name from its staff list.', needStaff: true } };
  return who;
}

// Names for the "Who are you?" list: the staff of the shop this phone is logged in to
function leaveStaffList(b) {
  if (!isLoggedIn(b)) return { success: false, error: 'Please log out and log in again.', needLogin: true };
  var staff = readStaffRows(SpreadsheetApp.getActiveSpreadsheet()).filter(function(s) { return worksAt(s, b); });
  return { success: true, shop: loginLabel(b), staff: staff.map(function(s) { return { id: s.id, name: s.name, hasPin: !!(s.hash || s.newPin) }; }) };
}

function leaveSignIn(b, staffId, pin) {
  if (!isLoggedIn(b)) return { success: false, error: 'Please log out and log in again.', needLogin: true };
  pin = String(pin == null ? '' : pin);
  var cache = CacheService.getScriptCache(), failKey = 'leavepin:' + staffId;
  var fails = parseInt(cache.get(failKey)) || 0;
  if (fails >= PIN_TRIES) return { success: false, error: 'Too many wrong PINs. Wait 10 minutes, or ask the office.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  var s;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(STAFF_SHEET);
    s = readStaffRows(ss, sh).filter(function(x) { return x.id === staffId; })[0];
    if (!s) return { success: false, error: 'Name not found. Ask the office to check the Staff tab.' };
    if (!worksAt(s, b)) return { success: false, error: s.name + ' is not on the ' + loginLabel(b) + ' staff list. Ask the office to check "Works at" in the Staff tab.' };
    var ok = false;
    if (s.newPin && pin === s.newPin) {                    // first use of a PIN typed in the sheet
      if (pin.length < PIN_MIN) return { success: false, error: 'The PIN in the sheet needs at least ' + PIN_MIN + ' characters. Ask the office.' };
      if (s.cols.hash < 0 || s.cols.salt < 0) return { success: false, error: 'The Staff tab needs "Password hash" and "Password salt" columns.' };
      s.salt = Utilities.getUuid(); s.hash = hashPin(s.salt, pin);
      sh.getRange(s.row, s.cols.hash + 1).setValue(s.hash);
      sh.getRange(s.row, s.cols.salt + 1).setValue(s.salt);
      sh.getRange(s.row, s.cols.newPin + 1).clearContent();
      SpreadsheetApp.flush();
      ok = true;
    } else if (s.hash && s.salt && hashPin(s.salt, pin) === s.hash) {
      ok = true;
    }
    if (!ok) {
      cache.put(failKey, String(fails + 1), 600);
      return { success: false, error: s.hash || s.newPin ? 'Wrong PIN.' : 'You have no PIN yet. Ask the office to type one in the Staff tab.' };
    }
  } finally { lock.releaseLock(); }
  cache.remove(failKey);
  var token = issueStaffToken(s);
  var mine = leaveMine({ auth: b.auth, authStore: b.authStore, staffToken: token });
  mine.staffToken = token;
  return mine;
}

function leaveMine(b) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), staff = readStaffRows(ss);
  var who = leaveWho(b, ss, staff);
  if (who.error) return who.error;
  var s = who.staff, today = todayKey(), from = addDaysKey(today, -90);
  var rows = readLeave(ss).filter(function(l) { return l.staffId === s.id; });
  var mine = withHalfTimes(groupLeave(rows.filter(function(l) { return l.date >= from; })).reverse(), staff);
  var used = {};
  rows.forEach(function(l) { if (l.type === 'dayoff' && isActiveLeave(l)) used[l.date.slice(0, 7)] = (used[l.date.slice(0, 7)] || 0) + leaveAmount(l); });
  var out = { success: true, me: staffOut(s), requests: mine, daysOffUsed: used, today: today, earliestDayOff: addDaysKey(today, LEAVE_NOTICE_DAYS),
              halfTimes: halfTimesFor(s) };
  if (Date.now() - who.t > DAY_MS) out.staffToken = issueStaffToken(s);
  return out;
}

// type: 'dayoff' | 'sick'; dates: ['yyyy-MM-dd', …] (days in a row); half: '' | 'morning' | 'afternoon'
function leaveRequest(b, type, dates, reason, half) {
  if (!LEAVE_TYPES[type]) return { success: false, error: 'Choose day off or sick leave.' };
  half = String(half || '').toLowerCase();
  if (half && !LEAVE_HALVES[half]) return { success: false, error: 'Choose the first or second half of the day.' };
  dates = (dates || []).map(String).filter(function(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); })
    .filter(function(d, i, a) { return a.indexOf(d) === i; }).sort();
  reason = String(reason || '').trim().slice(0, 300);
  if (!dates.length) return { success: false, error: 'Choose the date.' };
  if (half && dates.length > 1) return { success: false, error: 'A half day is for one date only.' };
  if (type === 'dayoff' && dates.length > DAYOFF_MAX_DAYS) return { success: false, error: 'One day-off request can cover up to ' + DAYOFF_MAX_DAYS + ' days.' };
  var amount = half ? 0.5 : 1, what = LEAVE_TYPES[type] + (half ? ' (' + LEAVE_HALVES[half].toLowerCase() + ')' : '');
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  var s, id, warning = null;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), staff = readStaffRows(ss);
    var who = leaveWho(b, ss, staff);
    if (who.error) return who.error;
    s = who.staff;
    if (half && halfTimesFor(s)[half]) what = LEAVE_TYPES[type] + ' (' + LEAVE_HALVES[half].toLowerCase() + ', ' + halfTimesFor(s)[half] + ')';
    var today = todayKey(), leave = readLeave(ss);
    if (type === 'dayoff') {
      if (s.dayOffRule === 'fixed') return { success: false, error: 'Your day off is every ' + s.fixedDayOff + '. You can only request sick leave here.' };
      var earliest = half ? today : addDaysKey(today, LEAVE_NOTICE_DAYS);
      for (var i = 0; i < dates.length; i++) {
        if (dates[i] < earliest) return { success: false, error: half ? 'A half day can be today at the earliest.' : 'A day off must be asked at least ' + LEAVE_NOTICE_DAYS + ' days ahead. The earliest you can choose is ' + prettyDay(earliest) + '.' };
      }
    } else {
      if (dates[0] < today) return { success: false, error: 'Sick leave can start today at the earliest.' };
      if (dates.length > SICK_MAX_DAYS) return { success: false, error: 'One sick-leave request can cover up to ' + SICK_MAX_DAYS + ' days.' };
      // Someone off sick over their usual day off: just leave that day out
      if (s.dayOffRule === 'fixed') dates = dates.filter(function(d) { return weekdayOf(d) !== s.fixedDayOff; });
      if (!dates.length) return { success: false, error: 'That is already your day off.' };
    }
    for (var j = 0; j < dates.length; j++) {
      var d = dates[j];
      if (s.dayOffRule === 'fixed' && s.fixedDayOff === weekdayOf(d)) return { success: false, error: prettyDay(d) + ' is already your day off.' };
      if (leave.some(function(l) { return l.staffId === s.id && l.date === d && isActiveLeave(l); })) {
        return { success: false, error: 'You already have leave on ' + prettyDay(d) + '.' };
      }
    }
    if (type === 'dayoff') {
      var perMonth = {};
      dates.forEach(function(d) { perMonth[d.slice(0, 7)] = (perMonth[d.slice(0, 7)] || 0) + amount; });
      for (var month in perMonth) {
        var used = leave.filter(function(l) { return l.staffId === s.id && l.type === 'dayoff' && isActiveLeave(l) && l.date.slice(0, 7) === month; })
          .reduce(function(t, l) { return t + leaveAmount(l); }, 0);
        if (used + perMonth[month] > s.daysOffPerMonth) {
          return { success: false, error: 'You can take ' + s.daysOffPerMonth + ' days off a month, and you already have ' + used + ' in ' + prettyMonth(month) + '.' };
        }
      }
      // Staff choose the day only if the shops stay covered; check one day at a time, together
      var planned = leave.slice();
      for (var k = 0; k < dates.length; k++) {
        var gap = coverageGap(dates[k], staff, planned, s.id, half);
        if (gap) return { success: false, error: (dates.length > 1 ? prettyDay(dates[k]) + ' is taken: ' : 'That day is taken: ') + gap + '. Choose other days.' };
        planned.push({ staffId: s.id, date: dates[k], status: 'Pending', half: half });
      }
    } else {
      for (var m = 0; m < dates.length && !warning; m++) warning = coverageGap(dates[m], staff, leave, s.id, half);
    }
    var sh = leaveSheet(ss), now = new Date(), start = sh.getLastRow() + 1;
    id = 'L' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyMMdd') + '-' + Utilities.getUuid().slice(0, 4).toUpperCase();
    var rows = dates.map(function(d) { return [id, now, s.id, s.name, LEAVE_TYPES[type], d, reason, 'Pending', '', '', half ? LEAVE_HALVES[half] : '']; });
    sh.getRange(start, 6, rows.length, 1).setNumberFormat('@');
    sh.getRange(start, 1, rows.length, LEAVE_HEADERS.length).setValues(rows);
    sh.getRange(start, 2, rows.length, 1).setNumberFormat(DATE_FMT);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  // Tell the owner (after the lock, so email never holds up other requests)
  try {
    var to = Session.getEffectiveUser().getEmail();
    var when = dates.length > 2 ? prettyDay(dates[0]) + ' to ' + prettyDay(dates[dates.length - 1]) + ' (' + dates.length + ' days)' : dates.map(prettyDay).join(', ');
    if (to) GmailApp.sendEmail(to, 'Leave request: ' + s.name + ', ' + what + ', ' + when,
      s.name + ' asked for ' + what.toLowerCase() + ' on ' + when + '.\n'
      + (reason ? 'Reason: ' + reason + '\n' : '') + (warning ? '\nNote: ' + warning + '.\n' : '')
      + '\nApprove or decline it in the app: on the login screen choose Office, then tap Staff & Leave. https://stockorder-form.vercel.app',
      { name: BUSINESS_NAME + ' – Leave' });
  } catch (e) {}
  var out = leaveMine(b);
  out.sent = id;
  return out;
}

function leaveCancel(b, requestId) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), who = leaveWho(b, ss);
    if (who.error) return who.error;
    var rows = readLeave(ss).filter(function(l) { return l.id === String(requestId) && l.staffId === who.staff.id; });
    if (!rows.length) return { success: false, error: 'Request not found.' };
    if (rows[0].status !== 'Pending') return { success: false, error: 'Only a request still waiting can be cancelled. Ask the office.' };
    var sh = ss.getSheetByName(LEAVE_SHEET);
    rows.forEach(function(l) { sh.getRange(l.row, 8).setValue('Cancelled'); });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return leaveMine(b);
}

// Owner: every request from the last 60 days onwards, waiting ones first, with any coverage gap
function ownerLeave(b) {   // read only: the Board may see it too
  if (!isOfficeViewer(b)) return { success: false, error: 'Owner only.' };
  var ss = SpreadsheetApp.getActiveSpreadsheet(), staff = readStaffRows(ss), leave = readLeave(ss);
  var from = addDaysKey(todayKey(), -60);
  var requests = withHalfTimes(groupLeave(leave.filter(function(l) { return l.date >= from; })), staff).map(function(r) {
    if (r.status === 'Pending' || r.status === 'Approved') {
      for (var i = 0; i < r.dates.length && !r.warning; i++) r.warning = coverageGap(r.dates[i], staff, leave, null);
    }
    return r;
  });
  requests.sort(function(a, b) {
    var pa = a.status === 'Pending' ? 0 : 1, pb = b.status === 'Pending' ? 0 : 1;
    return pa !== pb ? pa - pb : (a.dates[0] < b.dates[0] ? (pa ? 1 : -1) : (pa ? -1 : 1));
  });
  return { success: true, today: todayKey(), requests: requests, staff: staff.map(ownerStaffOut),
           places: WORK_PLACES, weekdays: WEEKDAYS,
           pending: requests.filter(function(r) { return r.status === 'Pending'; }).length };
}

function ownerDecideLeave(b, requestId, decision, note) {
  if (!isOwner(b.auth)) return { success: false, error: 'Owner only.' };
  if (decision !== 'approve' && decision !== 'decline') return { success: false, error: 'Choose approve or decline.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var rows = readLeave(ss).filter(function(l) { return l.id === String(requestId); });
    if (!rows.length) return { success: false, error: 'Request not found.' };
    if (rows[0].status !== 'Pending') return { success: false, error: 'This request was already ' + rows[0].status.toLowerCase() + '.' };
    var sh = ss.getSheetByName(LEAVE_SHEET), now = new Date();
    rows.forEach(function(l) {
      sh.getRange(l.row, 8, 1, 3).setValues([[decision === 'approve' ? 'Approved' : 'Declined', now, String(note || '').trim().slice(0, 300)]]);
      sh.getRange(l.row, 9).setNumberFormat(DATE_FMT);
    });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return ownerLeave(b);
}

// Owner writes leave for an employee (no PIN): saved already approved, with "Entered by owner"
// in the Owner note. The owner may record past days (up to OWNER_LEAVE_BACK_DAYS back) and skip the
// 3-day notice; going over the monthly allowance or leaving a shop short is allowed but warned.
var OWNER_LEAVE_BACK_DAYS = 31;
var OWNER_LEAVE_MAX_DAYS  = 31;
var OWNER_ENTERED_NOTE    = 'Entered by owner';
// Checks shared by writing and changing leave. leave = the Leave rows to check against (when
// changing a request, its own rows are left out). Returns { error } or { s, dates, amount, warnings }.
function ownerLeaveCheck(staff, leave, staffId, type, dates, half, earliest) {
  if (!LEAVE_TYPES[type]) return { error: 'Choose day off or sick leave.' };
  half = String(half || '').toLowerCase();
  if (half && !LEAVE_HALVES[half]) return { error: 'Choose the first or second half of the day.' };
  dates = (dates || []).map(String).filter(function(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); })
    .filter(function(d, i, a) { return a.indexOf(d) === i; }).sort();
  if (!dates.length) return { error: 'Choose the date.' };
  if (half && dates.length > 1) return { error: 'A half day is for one date only.' };
  if (dates.length > OWNER_LEAVE_MAX_DAYS) return { error: 'Up to ' + OWNER_LEAVE_MAX_DAYS + ' days at a time.' };
  var amount = half ? 0.5 : 1, warnings = [];
  var s = staff.filter(function(x) { return x.id === String(staffId); })[0];
  if (!s) return { error: 'Choose who the leave is for.' };
  if (dates[0] < earliest) return { error: 'The earliest date you can enter is ' + prettyDay(earliest) + '.' };
  // A day that is already their weekly day off is left out
  if (s.dayOffRule === 'fixed') dates = dates.filter(function(d) { return weekdayOf(d) !== s.fixedDayOff; });
  if (!dates.length) return { error: 'That is already ' + s.name + '\'s day off.' };
  for (var j = 0; j < dates.length; j++) {
    var d = dates[j];
    if (leave.some(function(l) { return l.staffId === s.id && l.date === d && isActiveLeave(l); })) {
      return { error: s.name + ' already has leave on ' + prettyDay(d) + '.' };
    }
  }
  if (type === 'dayoff' && s.dayOffRule !== 'fixed') {
    var perMonth = {};
    dates.forEach(function(d) { perMonth[d.slice(0, 7)] = (perMonth[d.slice(0, 7)] || 0) + amount; });
    for (var month in perMonth) {
      var used = leave.filter(function(l) { return l.staffId === s.id && l.type === 'dayoff' && isActiveLeave(l) && l.date.slice(0, 7) === month; })
        .reduce(function(t, l) { return t + leaveAmount(l); }, 0);
      if (used + perMonth[month] > s.daysOffPerMonth) {
        warnings.push(s.name + ' now has ' + (used + perMonth[month]) + ' days off in ' + prettyMonth(month) + ' (allowance ' + s.daysOffPerMonth + ')');
      }
    }
  }
  var planned = leave.slice(), gap = null;
  for (var k = 0; k < dates.length; k++) {
    gap = gap || coverageGap(dates[k], staff, planned, s.id, half);
    planned.push({ staffId: s.id, date: dates[k], status: 'Approved', half: half });
  }
  if (gap) warnings.push(gap);
  return { s: s, dates: dates, half: half, amount: amount, warnings: warnings };
}
// Appends one request's rows (one per date) to the Leave tab
function writeLeaveRows(sh, rows) {
  var start = sh.getLastRow() + 1;
  sh.getRange(start, 6, rows.length, 1).setNumberFormat('@');
  sh.getRange(start, 1, rows.length, LEAVE_HEADERS.length).setValues(rows);
  sh.getRange(start, 2, rows.length, 1).setNumberFormat(DATE_FMT);
  sh.getRange(start, 9, rows.length, 1).setNumberFormat(DATE_FMT);
}

function ownerAddLeave(b, staffId, type, dates, reason, half) {
  if (!isOwner(b.auth)) return { success: false, error: 'Owner only.' };
  reason = String(reason || '').trim().slice(0, 300);
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  var c, id;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), staff = readStaffRows(ss);
    c = ownerLeaveCheck(staff, readLeave(ss), staffId, type, dates, half, addDaysKey(todayKey(), -OWNER_LEAVE_BACK_DAYS));
    if (c.error) return { success: false, error: c.error };
    var sh = leaveSheet(ss), now = new Date();
    id = 'L' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyMMdd') + '-' + Utilities.getUuid().slice(0, 4).toUpperCase();
    writeLeaveRows(sh, c.dates.map(function(d) { return [id, now, c.s.id, c.s.name, LEAVE_TYPES[type], d, reason, 'Approved', now, OWNER_ENTERED_NOTE, c.half ? LEAVE_HALVES[c.half] : '']; }));
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  var out = ownerLeave(b);
  out.added = id;
  out.addedDays = c.dates.length * c.amount;
  if (c.warnings.length) out.warning = c.warnings.join('. ');
  return out;
}

// Owner changes saved leave: who, type, dates, half day or reason. The request keeps its ID, the
// time it was asked, and its status (still waiting or approved); "Changed by owner" goes in the note.
// Its old rows are taken out of the Leave tab and the new ones added at the bottom.
var OWNER_CHANGED_NOTE = 'Changed by owner';
var OWNER_REMOVED_NOTE = 'Removed by owner';
function ownerEditLeave(b, requestId, staffId, type, dates, reason, half) {
  if (!isOwner(b.auth)) return { success: false, error: 'Owner only.' };
  reason = String(reason || '').trim().slice(0, 300);
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  var c;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), staff = readStaffRows(ss), leave = readLeave(ss);
    var old = leave.filter(function(l) { return l.id === String(requestId); });
    if (!old.length) return { success: false, error: 'This leave was not found. It may have been changed already: pull down to refresh.' };
    if (!isActiveLeave(old[0])) return { success: false, error: 'This leave was ' + old[0].status.toLowerCase() + ', so it can\'t be changed.' };
    var others = leave.filter(function(l) { return l.id !== String(requestId); });
    // Past days: a month back, or as far back as this leave already went
    var earliest = addDaysKey(todayKey(), -OWNER_LEAVE_BACK_DAYS), firstOld = old.map(function(l) { return l.date; }).sort()[0];
    c = ownerLeaveCheck(staff, others, staffId, type, dates, half, firstOld < earliest ? firstOld : earliest);
    if (c.error) return { success: false, error: c.error };
    var sh = leaveSheet(ss), raw = sh.getRange(old[0].row, 1, 1, LEAVE_HEADERS.length).getValues()[0];
    var status = old[0].status, decided = status === 'Approved' ? (raw[8] || new Date()) : '';
    var note = old[0].note.indexOf(OWNER_CHANGED_NOTE) > -1 ? old[0].note : (old[0].note ? old[0].note + ' · ' : '') + OWNER_CHANGED_NOTE;
    // Bottom rows first, so the row numbers above don't move
    old.map(function(l) { return l.row; }).sort(function(x, y) { return y - x; }).forEach(function(r) { sh.deleteRow(r); });
    writeLeaveRows(sh, c.dates.map(function(d) { return [old[0].id, raw[1], c.s.id, c.s.name, LEAVE_TYPES[type], d, reason, status, decided, note, c.half ? LEAVE_HALVES[c.half] : '']; }));
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  var out = ownerLeave(b);
  out.changed = String(requestId);
  if (c.warnings.length) out.warning = c.warnings.join('. ');
  return out;
}

// Owner takes back leave entered by mistake: it stays in the sheet as Cancelled, "Removed by owner"
function ownerRemoveLeave(b, requestId) {
  if (!isOwner(b.auth)) return { success: false, error: 'Owner only.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var rows = readLeave(ss).filter(function(l) { return l.id === String(requestId); });
    if (!rows.length) return { success: false, error: 'This leave was not found.' };
    if (!isActiveLeave(rows[0])) return { success: false, error: 'This leave was already ' + rows[0].status.toLowerCase() + '.' };
    var sh = ss.getSheetByName(LEAVE_SHEET), now = new Date();
    rows.forEach(function(l) {
      sh.getRange(l.row, 8, 1, 3).setValues([['Cancelled', now, (l.note ? l.note + ' · ' : '') + OWNER_REMOVED_NOTE]]);
      sh.getRange(l.row, 9).setNumberFormat(DATE_FMT);
    });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  var out = ownerLeave(b);
  out.removed = String(requestId);
  return out;
}

// ─── OWNER: STAFF SETTINGS ────────────────────────────────────
// The Owner screen's Staff tab edits the same Staff tab the leave requests read. PINs set here
// are stored only as a salted hash, like the ones typed in New PIN.
var STAFF_HEADERS = ['ID', 'Name', 'Works at', 'Day off rule', 'Days off per month', 'Fixed day off', 'Password hash', 'Password salt', 'Updated', 'New PIN'];

function ownerStaffOut(s) {
  var o = staffOut(s);
  o.hasPin = !!(s.hash || s.newPin);
  o.halfTimes = halfTimesFor(s);
  return o;
}
// The Staff tab with every column this code writes (missing ones are added at the end)
function staffSheetForWriting(ss) {
  var sh = ss.getSheetByName(STAFF_SHEET);
  if (!sh) {
    sh = ss.insertSheet(STAFF_SHEET);
    sh.getRange(1, 1, 1, STAFF_HEADERS.length).setValues([STAFF_HEADERS])
      .setFontWeight('bold').setBackground('#0054A5').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    return sh;
  }
  var lastCol = Math.max(sh.getLastColumn ? sh.getLastColumn() : 0, 1);
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function(h) { return String(h).trim().toLowerCase(); });
  STAFF_HEADERS.forEach(function(h) {
    if (head.indexOf(h.toLowerCase()) < 0) {
      head.push(h.toLowerCase());
      sh.getRange(1, head.length).setValue(h).setFontWeight('bold').setBackground('#0054A5').setFontColor('#ffffff');
    }
  });
  return sh;
}

// s: {id?, name, places[], dayOffRule, daysOffPerMonth, fixedDayOff, pin?}
function ownerSaveStaff(b, s) {
  if (!isOwner(b.auth)) return { success: false, error: 'Owner only.' };
  s = s || {};
  var name = String(s.name || '').trim().replace(/\s+/g, ' ');
  var places = (s.places || []).filter(function(p) { return WORK_PLACES.indexOf(p) > -1; });
  var rule = s.dayOffRule === 'fixed' ? 'fixed' : 'flexible';
  var perMonth = parseInt(s.daysOffPerMonth); if (isNaN(perMonth)) perMonth = 2;
  var fixedDay = String(s.fixedDayOff || '');
  var pin = s.pin == null ? '' : String(s.pin);
  if (!name) return { success: false, error: 'Enter a name.' };
  if (name.length > 40) return { success: false, error: 'That name is too long.' };
  if (!places.length) return { success: false, error: 'Choose at least one place this person works.' };
  if (rule === 'flexible' && (perMonth < 0 || perMonth > 15)) return { success: false, error: 'Days off per month must be between 0 and 15.' };
  if (rule === 'fixed' && WEEKDAYS.indexOf(fixedDay) === -1) return { success: false, error: 'Choose the day off.' };
  if (pin && pin.length < PIN_MIN) return { success: false, error: 'The PIN needs at least ' + PIN_MIN + ' characters.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = staffSheetForWriting(ss);
    var staff = readStaffRows(ss, sh);
    var me = s.id ? staff.filter(function(x) { return x.id === s.id; })[0] : null;
    if (s.id && !me) return { success: false, error: 'That employee no longer exists. Reload the Staff list.' };
    if (staff.some(function(x) { return x !== me && x.name.toLowerCase() === name.toLowerCase(); })) {
      return { success: false, error: 'There is already someone called ' + name + '.' };
    }
    if (!me && !pin) return { success: false, error: 'Set a PIN for the new employee.' };
    var lastCol = sh.getLastColumn(), row = me ? me.row : sh.getLastRow() + 1;
    var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function(h) { return String(h).trim().toLowerCase(); });
    var values = me ? sh.getRange(row, 1, 1, lastCol).getValues()[0] : head.map(function() { return ''; });
    var put = function(h, v) { var i = head.indexOf(h); if (i > -1) values[i] = v; };
    put('id', me ? me.id : 'E' + Utilities.getUuid().replace(/-/g, '').slice(0, 10));
    put('name', name);
    put('works at', places.join(', '));
    put('day off rule', rule);
    put('days off per month', rule === 'flexible' ? perMonth : '');
    put('fixed day off', rule === 'fixed' ? fixedDay : '');
    if (pin) {
      var salt = Utilities.getUuid();
      put('password hash', hashPin(salt, pin));
      put('password salt', salt);
      put('new pin', '');
    }
    put('updated', new Date());
    sh.getRange(row, 1, 1, lastCol).setValues([values]);
    var updatedCol = head.indexOf('updated');
    if (updatedCol > -1) sh.getRange(row, updatedCol + 1).setNumberFormat(DATE_FMT);
    SpreadsheetApp.flush();
    return { success: true, staff: readStaffRows(ss, sh).map(ownerStaffOut) };
  } catch (e) {
    return { success: false, error: e.toString() };
  } finally { lock.releaseLock(); }
}

function ownerDeleteStaff(b, id) {
  if (!isOwner(b.auth)) return { success: false, error: 'Owner only.' };
  var lock = LockService.getScriptLock();
  try { lock.waitLock(25000); } catch (e) { return { success: false, error: 'Server busy — please try again.' }; }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(STAFF_SHEET);
    var me = readStaffRows(ss, sh).filter(function(x) { return x.id === String(id); })[0];
    if (!me) return { success: false, error: 'Employee not found.' };
    sh.deleteRow(me.row);
    SpreadsheetApp.flush();
    return { success: true, staff: readStaffRows(ss, sh).map(ownerStaffOut) };
  } finally { lock.releaseLock(); }
}
