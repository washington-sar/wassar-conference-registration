/**
 * Api.gs — HTTP entry points. The script serves JSON only; the registration form
 * itself is a static page on GitHub Pages (docs/index.html) that calls this API.
 *
 * Why: when Google serves the page, the browser sends its Google sign-in cookies
 * and some browsers (notably Edge signed into several Google accounts) get
 * "Sorry, unable to open the file at this time". The static page calls this API
 * with fetch(..., {credentials: 'omit'}), so Google never sees any account.
 *
 * Serving no HtmlService page publicly also means anonymous visitors have no
 * google.script.run access to the script's functions.
 *
 *   GET  ?action=formData                  → compiled sheet data for the form
 *   POST {action:'status', email}          → {exists, isPaid}; emails a code or the paid details
 *   POST {action:'verify', email, code}    → {status, token, registration}
 *   POST {action:'submit', data, token}    → {status, registrationId, totals, stripeUrl}
 *   POST <Stripe event JSON>               → Stripe webhook (via the Cloud Function relay)
 *
 * POST bodies are sent as text/plain JSON so browsers skip the CORS preflight,
 * which Apps Script can't answer.
 */

var DEFAULT_SITE_URL = 'https://registration.wassarccc.org/';
var SESSION_TTL_SECONDS = 1800;   // verified edit session: 30 min
var RESEND_GUARD_SECONDS = 60;    // don't email the same address more often than this

/** Public URL of the registration page (Config tab "SiteUrl", else the default). */
function getSiteUrl() {
  var url = '';
  try { url = String(getConfigValue('SiteUrl') || '').trim(); } catch (e) {}
  url = url || DEFAULT_SITE_URL;
  return url.charAt(url.length - 1) === '/' ? url : url + '/';
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  var action = e && e.parameter && e.parameter.action;
  if (action === 'formData') {
    try {
      return jsonOutput_(JSON.parse(getFormData()));
    } catch (err) {
      return jsonOutput_({ status: 'error', message: err.message });
    }
  }
  // Old links (bookmarks, earlier emails) land here.
  return ContentService.createTextOutput(
    'Conference registration has moved to ' + getSiteUrl());
}

function doPost(e) {
  var raw = (e && e.postData && e.postData.contents) || '';
  var req;
  try { req = JSON.parse(raw); } catch (err) { return jsonOutput_({ status: 'error', message: 'Bad request' }); }

  if (req && req.action) {
    try {
      return jsonOutput_(handleApi_(req));
    } catch (err) {
      Logger.log('API error (' + req.action + '): ' + err.message);
      return jsonOutput_({ status: 'error', message: 'Server error: ' + err.message });
    }
  }
  // Anything without an action is a Stripe event relayed by the Cloud Function.
  return jsonOutput_(handleStripeWebhook(raw));
}

function handleApi_(req) {
  switch (req.action) {
    case 'status': return apiStatus_(req.email);
    case 'verify': return apiVerify_(req.email, req.code);
    case 'submit': return apiSubmit_(req.data, req.token);
    default: return { status: 'error', message: 'Unknown action' };
  }
}

function normalizeEmail_(email) {
  email = String(email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return '';
  return email;
}

/** True the first time per RESEND_GUARD_SECONDS for this purpose + email. */
function claimSendSlot_(purpose, email) {
  var cache = CacheService.getScriptCache();
  var key = 'sent_' + purpose + '_' + email.toLowerCase();
  if (cache.get(key)) return false;
  cache.put(key, '1', RESEND_GUARD_SECONDS);
  return true;
}

function apiStatus_(email) {
  email = normalizeEmail_(email);
  if (!email) return { status: 'error', message: 'Please enter a valid email address.' };

  var result = JSON.parse(checkRegistrationStatus(email));
  if (result.error) return { status: 'error', message: result.error };
  if (!result.exists) return { status: 'ok', exists: false };

  if (result.isPaid) {
    if (claimSendSlot_('paid', email)) {
      try { sendPaidConfirmationEmail(email); } catch (err) { Logger.log('Paid email error: ' + err.message); }
    }
    return { status: 'ok', exists: true, isPaid: true };
  }

  // Unpaid: email a one-time code. A code sent moments ago stays valid, so a
  // repeat request inside the guard window just reuses it.
  if (claimSendSlot_('otp', email)) {
    try {
      sendVerificationCode(email);
    } catch (err) {
      Logger.log('OTP email error: ' + err.message);
      return { status: 'error', message: 'Could not send the verification email. Please try again later.' };
    }
  }
  return { status: 'ok', exists: true, isPaid: false };
}

function apiVerify_(email, code) {
  email = normalizeEmail_(email);
  if (!email) return { status: 'error', message: 'Please enter a valid email address.' };
  var r = JSON.parse(verifyCode(email, String(code || '')));
  if (r.status !== 'ok') return r;

  // The token, not the email address, authorizes viewing and editing.
  var token = Utilities.getUuid();
  CacheService.getScriptCache().put('session_' + token, email.toLowerCase(), SESSION_TTL_SECONDS);
  var regJson = lookupRegistration(email);
  return { status: 'ok', token: token, registration: regJson ? JSON.parse(regJson) : null };
}

function sessionEmail_(token) {
  if (!token || !/^[0-9a-f-]{36}$/i.test(String(token))) return '';
  return CacheService.getScriptCache().get('session_' + token) || '';
}

function apiSubmit_(data, token) {
  if (!data || typeof data !== 'object') return { status: 'error', message: 'Missing registration data.' };
  var email = normalizeEmail_(data.email);
  if (!email) return { status: 'error', message: 'Please enter a valid email address.' };
  if (!String(data.name || '').trim()) return { status: 'error', message: 'Please fill in your name.' };
  data.email = email;

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var row = findRegistrationRowByEmail(email);
    if (row > 0) {
      // Changing an existing registration needs a verified session for that email.
      if (sessionEmail_(token) !== email.toLowerCase()) {
        return { status: 'error', message: 'Your verification has expired. Please reload the page and verify your email again.' };
      }
      var status = JSON.parse(checkRegistrationStatus(email));
      if (status.isPaid) {
        var contact = getConfigValue('ConferenceContact') || 'the conference organizer';
        return { status: 'error', message: 'This registration is already paid. To make changes, contact ' + contact + '.' };
      }
    }
    return JSON.parse(submitRegistration(data));
  } finally {
    lock.releaseLock();
  }
}
