/**
 * Stripe.gs — Stripe fee calculation and webhook handling.
 */

function calculateStripeFees(total) {
  var totalWithFees = (total + 0.30) / 0.971;
  var stripeAmount = Math.round(totalWithFees * 100);
  totalWithFees = stripeAmount / 100;
  return {
    totalWithFees: totalWithFees,
    fees: totalWithFees - total,
    stripeAmount: stripeAmount
  };
}

function createStripeUrl(stripeAmount, registrationId, email, formData) {
  try {
    var testMode = String(getConfigValue('StripeTestMode')).trim().toUpperCase();
    var propKey = (testMode === 'TRUE') ? 'STRIPE_TEST_KEY' : 'STRIPE_SECRET_KEY';
    var secretKey = PropertiesService.getScriptProperties().getProperty(propKey);
    if (!secretKey) return '';

  var config = getAllConfig();
  var successUrl = getSiteUrl() + '?page=confirm&email=' + encodeURIComponent(email);
  var cancelUrl = getSiteUrl() + '?email=' + encodeURIComponent(email);

  var payload = {
    'payment_method_types[]': 'card',
    'mode': 'payment',
    'client_reference_id': registrationId,
    'customer_email': email,
    'success_url': successUrl,
    'cancel_url': cancelUrl
  };

  // Build itemized line items
  var items = buildLineItems(formData);

  // Find donation amount for receipt metadata
  var donationAmount = 0;
  for (var d = 0; d < items.length; d++) {
    if (items[d].name.indexOf('Donation') === 0) donationAmount = items[d].amount / 100;
  }
  if (donationAmount > 0) {
    payload['payment_intent_data[metadata][tax_deductible_amount]'] = '$' + donationAmount.toFixed(2);
    payload['payment_intent_data[metadata][ein]'] = '91-1167420';
    payload['payment_intent_data[description]'] = 'WSSAR Conference Registration (includes $' + donationAmount.toFixed(2) + ' tax-deductible donation, EIN 91-1167420)';
  }

  // Add CC fee as final line item
  var subtotal = 0;
  for (var i = 0; i < items.length; i++) subtotal += items[i].amount;
  var feeAmount = stripeAmount - subtotal;
  if (feeAmount > 0) {
    items.push({ name: 'Credit Card Processing Fee', amount: feeAmount });
  }

  for (var idx = 0; idx < items.length; idx++) {
    var prefix = 'line_items[' + idx + ']';
    payload[prefix + '[price_data][currency]'] = 'usd';
    payload[prefix + '[price_data][unit_amount]'] = items[idx].amount.toString();
    payload[prefix + '[price_data][product_data][name]'] = items[idx].name;
    if (items[idx].description) {
      payload[prefix + '[price_data][product_data][description]'] = items[idx].description;
    }
    payload[prefix + '[quantity]'] = '1';
  }

  var response = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'post',
    headers: { 'Authorization': 'Basic ' + Utilities.base64Encode(secretKey + ':') },
    payload: payload,
    muteHttpExceptions: true
  });

  var session = JSON.parse(response.getContentText());
  return session.url || '';
  } catch (e) {
    Logger.log('Stripe error: ' + e.message);
    return '';
  }
}

/**
 * Dollars → integer cents. Stripe rejects a fractional unit_amount, and float
 * math makes one easily (19.99 * 100 = 1998.9999999999998); that failure was
 * swallowed and the registrant just got no card payment link.
 */
function toCents_(dollars) {
  return Math.round(Number(dollars) * 100);
}

function buildLineItems(formData) {
  var pricing = getPricing();
  var items = [];

  // Registration + Meals combined
  var regCount = Number(formData.registrationCount) || 1;
  var regPrice = pricing['Registration'] ? pricing['Registration'].price : 15;
  var regMealTotal = regCount * regPrice;
  if (formData.meals) {
    for (var event in formData.meals) {
      regMealTotal += Number(formData.meals[event].price) || 0;
    }
  }
  var guests = formData.guests || [];
  for (var i = 0; i < guests.length; i++) {
    if (guests[i].meals) {
      for (var gEvent in guests[i].meals) {
        regMealTotal += Number(guests[i].meals[gEvent].price) || 0;
      }
    }
  }
  if (regMealTotal > 0) {
    items.push({ name: 'Registration & Meals', amount: toCents_(regMealTotal) });
  }

  // Raffle tickets
  var raffleCount = Number(formData.raffleTickets) || 0;
  var rafflePrice = pricing['Raffle Tickets'] ? pricing['Raffle Tickets'].price : 25;
  var raffleTotal = raffleCount * rafflePrice;
  if (raffleTotal > 0) {
    items.push({ name: 'Raffle Tickets (' + raffleCount + ')', amount: toCents_(raffleTotal) });
  }

  // Donation
  if (formData.donation) {
    var donationAmount = 0;
    var donationPricing = pricing[formData.donation];
    if (donationPricing) {
      donationAmount = donationPricing.price;
    } else {
      donationAmount = Number(formData.donation) || 0;
    }
    if (donationAmount > 0) {
      var config = getAllConfig();
      var donationNote = config['DonationNote'] || 'Tax-deductible. EIN: 91-1167420';
      items.push({
        name: 'Donation — $' + donationAmount.toFixed(2) + ' tax-deductible',
        amount: toCents_(donationAmount),
        description: donationNote
      });
    }
  }

  return items;
}

/**
 * Stripe webhook handler. Called via doPost() when Stripe sends a
 * checkout.session.completed event (relayed through the Cloud Function proxy).
 *
 * Apps Script cannot read request headers, so the Stripe-Signature header can't be
 * checked here. Instead, the event body is treated as a hint only: the session is
 * re-fetched from the Stripe API with our secret key, and only a session that Stripe
 * itself reports as paid is recorded. Forged or test-mode events (when in live mode)
 * fail this lookup and are ignored.
 */
function handleStripeWebhook(postData) {
  try {
    var event = JSON.parse(postData);

    if (event.type !== 'checkout.session.completed') {
      return { status: 'ignored', type: event.type };
    }

    var sessionId = event.data && event.data.object && event.data.object.id;
    if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      return { status: 'error', message: 'Invalid session id' };
    }

    var testMode = String(getConfigValue('StripeTestMode')).trim().toUpperCase();
    var propKey = (testMode === 'TRUE') ? 'STRIPE_TEST_KEY' : 'STRIPE_SECRET_KEY';
    var secretKey = PropertiesService.getScriptProperties().getProperty(propKey);
    if (!secretKey) {
      return { status: 'error', message: 'Stripe key not configured' };
    }

    // Verify with Stripe: fetch the session (and its charge, for card details)
    var resp = UrlFetchApp.fetch('https://api.stripe.com/v1/checkout/sessions/' + sessionId +
        '?expand[]=payment_intent.latest_charge', {
      headers: { 'Authorization': 'Basic ' + Utilities.base64Encode(secretKey + ':') },
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      Logger.log('Webhook rejected: session ' + sessionId + ' not found (HTTP ' + resp.getResponseCode() + ')');
      return { status: 'rejected', message: 'Session not verified' };
    }
    var session = JSON.parse(resp.getContentText());
    if (session.payment_status !== 'paid') {
      return { status: 'ignored', message: 'Session not paid' };
    }

    var registrationId = session.client_reference_id;
    var amountPaid = session.amount_total / 100;
    var payerEmail = session.customer_details ? session.customer_details.email : '';

    if (!registrationId) {
      return { status: 'error', message: 'No client_reference_id' };
    }

    // Card brand + last4 from the verified charge
    var paymentLabel = 'Card';
    var pi = session.payment_intent;
    var charge = (pi && typeof pi === 'object' && pi.latest_charge && typeof pi.latest_charge === 'object') ? pi.latest_charge : null;
    if (charge && charge.payment_method_details && charge.payment_method_details.card) {
      var card = charge.payment_method_details.card;
      paymentLabel = (card.brand || 'Card').charAt(0).toUpperCase() + (card.brand || '').slice(1) + ' ' + card.last4;
    }

    var transactionId = (pi && typeof pi === 'object' ? pi.id : pi) || session.id;

    // Stripe can deliver the same event more than once (retries after a slow or
    // failed response, or more than one webhook endpoint configured). Record each
    // payment only once: lock, then skip if this transaction is already logged.
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      var paymentSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Payments');
      if (isTransactionRecorded(paymentSheet, [transactionId, session.id])) {
        Logger.log('Webhook duplicate ignored: ' + transactionId + ' (' + registrationId + ')');
        return { status: 'duplicate', registrationId: registrationId };
      }
      paymentSheet.appendRow([
        new Date(),
        registrationId,
        'Stripe',
        amountPaid,
        payerEmail,
        transactionId
      ]);
      SpreadsheetApp.flush();

      // Update registration status
      updatePaymentStatus(registrationId, 'Paid - ' + paymentLabel, amountPaid);
    } finally {
      lock.releaseLock();
    }

    return { status: 'ok', registrationId: registrationId };
  } catch (e) {
    return { status: 'error', message: e.message };
  }
}

/** True if any of the given IDs already appears in the Payments TransactionID column. */
function isTransactionRecorded(paymentSheet, ids) {
  var lastRow = paymentSheet.getLastRow();
  if (lastRow < 2) return false;
  var headers = paymentSheet.getRange(1, 1, 1, paymentSheet.getLastColumn()).getValues()[0];
  var col = headers.indexOf('TransactionID');
  if (col < 0) col = 5;
  var existing = paymentSheet.getRange(2, col + 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < existing.length; i++) {
    var v = String(existing[i][0]);
    if (v && ids.indexOf(v) >= 0) return true;
  }
  return false;
}

function updatePaymentStatus(registrationId, status, amount) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Registrations');
  var data = sheet.getDataRange().getValues();
  var headers = data[0];
  var regIdCol = headers.indexOf('RegistrationID');
  var statusCol = headers.indexOf('PaymentStatus');
  var paidAmtCol = headers.indexOf('AmountPaid');

  for (var i = 1; i < data.length; i++) {
    if (data[i][regIdCol] === registrationId) {
      sheet.getRange(i + 1, statusCol + 1).setValue(status);
      if (paidAmtCol >= 0 && amount) {
        sheet.getRange(i + 1, paidAmtCol + 1).setValue(amount);
      }
      return true;
    }
  }
  return false;
}

/**
 * Manual payment recording (for Zelle/check).
 * Called from the admin or status page.
 */
function recordManualPayment(registrationId, method, amount, notes) {
  var paymentSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Payments');
  paymentSheet.appendRow([
    new Date(),
    registrationId,
    method,
    amount,
    notes || '',
    ''
  ]);
  updatePaymentStatus(registrationId, 'Paid - ' + method, amount);
  return { status: 'ok' };
}
