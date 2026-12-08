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

// Fallback only — the live address comes from the Config tab's "SiteUrl".
// Keep this in step with docs/CNAME: it is what Stripe redirects to if SiteUrl
// is ever blank or the Config read throws.
var DEFAULT_SITE_URL = 'https://registration.washingtonsar.org/';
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

var MAX_GUESTS = 20;
var MAX_RAFFLE_TICKETS = 1000;
var MAX_DONATION = 100000;

/**
 * Re-price every meal entry from the Meals tab and clamp the numeric fields.
 *
 * The browser posts {option, price} per event, and both calculateTotal() and
 * buildLineItems() read that price. Trusting it let a crafted POST register for
 * $0 — or less, since Number() happily returns a negative. Prices are
 * authoritative only on the Meals tab, so re-price here, at the trust boundary,
 * before anything downstream reads the data.
 *
 * Deliberately NOT done inside buildLineItems(): lookupRegistration() builds a
 * synthetic meals entry priced from the stored TotalDue column, which has no
 * matching Meals row and must keep its server-computed price.
 *
 * Returns '' when the data is clean, else a message to show the registrant.
 */
function sanitizeSubmission_(data) {
  // Price from the compiled copy the form was built from (FORM_DATA), not the
  // live Meals tab: if someone edits Meals without running "Update Website from
  // Sheet", the two disagree, and pricing from the live tab would reject every
  // choice the visitor can see, with no way for them to fix it by reloading.
  var mealOptions;
  try {
    mealOptions = JSON.parse(getFormData()).meals || {};
  } catch (e) {
    Logger.log('Meal price load failed: ' + e.message);
    return 'Could not load meal prices. Please try again in a moment.';
  }

  // Replace each entry's price with the sheet's figure for that (event, option).
  function reprice(meals) {
    for (var event in meals) {
      var entry = meals[event];
      if (!entry || typeof entry !== 'object') { delete meals[event]; continue; }
      var choice = String(entry.option || '').trim();
      if (!choice || choice === 'No Meal') { entry.option = 'No Meal'; entry.price = 0; continue; }
      var opts = mealOptions[event] || [];
      var found = null;
      for (var i = 0; i < opts.length; i++) {
        if (String(opts[i].option).trim() === choice) { found = opts[i]; break; }
      }
      // Fail closed: an unknown option means stale form data or a tampered
      // payload. Either way, don't silently price it at $0.
      if (!found) return choice + '" for "' + event;
      entry.option = String(found.option);
      entry.price = Number(found.price) || 0;
    }
    return '';
  }

  var stale = '';
  if (data.meals && typeof data.meals === 'object') stale = reprice(data.meals);
  else data.meals = {};

  if (!stale) {
    if (!Array.isArray(data.guests)) data.guests = [];
    if (data.guests.length > MAX_GUESTS) return 'Please contact the conference organizer to register more than ' + MAX_GUESTS + ' guests.';
    for (var g = 0; g < data.guests.length && !stale; g++) {
      var guest = data.guests[g];
      if (!guest || typeof guest !== 'object') { data.guests.splice(g--, 1); continue; }
      if (guest.meals && typeof guest.meals === 'object') stale = reprice(guest.meals);
      else guest.meals = {};
    }
  }
  if (stale) {
    return 'The meal choice "' + stale + '" is no longer offered. ' +
      'Please reload the page and choose again.';
  }

  // One registration fee per person: the registrant plus each guest. Derived
  // here, never taken from the browser, so it can't be understated.
  data.registrationCount = 1 + data.guests.length;

  // Counts and the free-form donation are multiplied by sheet prices or added
  // outright, so a negative value here would subtract from the total.

  var raffle = Math.floor(Number(data.raffleTickets));
  data.raffleTickets = (raffle >= 0 && raffle <= MAX_RAFFLE_TICKETS) ? raffle : 0;

  // A donation is either a named Pricing tier (priced from the Pricing tab) or a
  // free-form dollar amount. Check the tier list first: anything else is coerced
  // to a clamped positive number, so "-50.00" can't subtract from the total.
  var donation = String(data.donation === null || data.donation === undefined ? '' : data.donation).trim();
  if (!donation) {
    data.donation = '';
  } else {
    var tiers = {};
    try { tiers = getPricing(); } catch (e) {}
    if (tiers[donation]) {
      data.donation = donation;
    } else {
      // Whole cents: Stripe amounts are integer cents (see toCents_ in Stripe.js).
      var amount = Math.round(Number(donation) * 100) / 100;
      data.donation = (isFinite(amount) && amount > 0) ? Math.min(amount, MAX_DONATION) : '';
    }
  }

  return '';
}

function apiSubmit_(data, token) {
  if (!data || typeof data !== 'object') return { status: 'error', message: 'Missing registration data.' };
  var email = normalizeEmail_(data.email);
  if (!email) return { status: 'error', message: 'Please enter a valid email address.' };
  if (!String(data.name || '').trim()) return { status: 'error', message: 'Please fill in your name.' };
  data.email = email;

  var priceError = sanitizeSubmission_(data);
  if (priceError) return { status: 'error', message: priceError };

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
