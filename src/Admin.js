/**
 * Admin.gs — Admin tools for managing payments.
 *
 * Adds a "Registration Admin" menu to the spreadsheet with "Record Payment" and
 * "Update Website from Sheet" options.
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Registration Admin')
    .addItem('Record Payment', 'showPaymentSidebar')
    .addSeparator()
    .addItem('Update Website from Sheet', 'refreshWebsiteData')
    .addToUi();
}

/**
 * Menu action: recompiles Config/Meals/Pricing/Fields/Chapters/Affiliations into the
 * cached form data the website serves. No code redeploy is needed for sheet edits.
 */
function refreshWebsiteData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  try {
    regenerateFormData();
    ss.toast('The registration website now reflects the current sheet data. Reload the site to see changes.',
      'Website updated', 8);
  } catch (e) {
    ss.toast('Update failed: ' + e.message, 'Website update error', 15);
    throw e;
  }
}

function showPaymentSidebar() {
  // The registration list is built into the page here, on the server. Loading it
  // with google.script.run from the sidebar hung on "Loading..." (that call fails
  // silently, e.g. when the browser is signed into several Google accounts).
  var regsJson = getUnpaidRegistrations().replace(/</g, '\\u003c');
  var html = HtmlService.createHtmlOutput(getPaymentSidebarHtml(regsJson))
    .setTitle('Record Payment')
    .setWidth(300);
  SpreadsheetApp.getUi().showSidebar(html);
}

function getUnpaidRegistrations() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Registrations');
  var data = sheet.getDataRange().getValues();
  var headers = data[0];
  var results = [];
  for (var i = 1; i < data.length; i++) {
    var status = String(data[i][headers.indexOf('PaymentStatus')] || '').toLowerCase();
    if (status.indexOf('paid') < 0 || status.indexOf('unpaid') >= 0) {
      results.push({
        id: data[i][0],
        name: data[i][4],
        email: data[i][2],
        total: data[i][headers.indexOf('TotalDue')] || 0
      });
    }
  }
  return JSON.stringify(results);
}

function getPaymentSidebarHtml(regsJson) {
  return '<!DOCTYPE html><html><head><style>' +
    'body{font-family:Arial,sans-serif;padding:12px;font-size:13px}' +
    'select,input{width:100%;padding:8px;margin:4px 0 12px;border:1px solid #ccc;border-radius:4px;font-size:13px;box-sizing:border-box}' +
    'label{font-weight:bold;display:block;margin-top:8px}' +
    'button{width:100%;padding:10px;background:#1a5490;color:#fff;border:none;border-radius:4px;font-size:14px;cursor:pointer;font-weight:bold}' +
    'button:disabled{opacity:0.5}' +
    '.success{background:#d4edda;color:#155724;padding:12px;border-radius:4px;margin-top:12px}' +
    '.error{background:#f8d7da;color:#721c24;padding:12px;border-radius:4px;margin-top:12px}' +
    '</style></head><body>' +
    '<h3 style="margin:0 0 12px;color:#1a5490">Record Payment</h3>' +
    '<label>Registration</label>' +
    '<select id="regId"><option value="">Loading...</option></select>' +
    '<div id="regInfo" style="font-size:12px;color:#666;margin-bottom:8px"></div>' +
    '<label>Payment Method</label>' +
    '<input id="method" placeholder="e.g., Check 1234, Zelle 5/13">' +
    '<label>Amount</label>' +
    '<input id="amount" type="number" step="0.01" min="0">' +
    '<label>Notes (optional)</label>' +
    '<input id="notes" placeholder="e.g., received 5/13">' +
    '<button id="btn" onclick="record()">Record Payment</button>' +
    '<div id="result"></div>' +
    '<script>' +
    'var regs=' + regsJson + ';' +
    '(function(){var sel=document.getElementById("regId");sel.innerHTML="";' +
    '  var first=document.createElement("option");first.value="";' +
    '  first.textContent=regs.length?"Select registration...":"No unpaid registrations";sel.appendChild(first);' +
    '  for(var i=0;i<regs.length;i++){var o=document.createElement("option");' +
    '    o.value=regs[i].id;o.setAttribute("data-total",regs[i].total);' +
    '    o.textContent=regs[i].id+" - "+regs[i].name;sel.appendChild(o);}' +
    '})();' +
    'document.getElementById("regId").onchange=function(){' +
    '  var opt=this.options[this.selectedIndex];' +
    '  var total=opt.getAttribute("data-total")||"";' +
    '  document.getElementById("amount").value=total;' +
    '  document.getElementById("regInfo").textContent=total?"Amount due: $"+Number(total).toFixed(2):"";' +
    '};' +
    'function record(){' +
    '  var id=document.getElementById("regId").value;' +
    '  var method=document.getElementById("method").value.trim();' +
    '  var amount=Number(document.getElementById("amount").value);' +
    '  var notes=document.getElementById("notes").value.trim();' +
    '  if(!id||!method||!amount){alert("Please fill in registration, method, and amount.");return;}' +
    '  document.getElementById("btn").disabled=true;' +
    '  google.script.run.withSuccessHandler(function(){' +
    '    document.getElementById("result").innerHTML="<div class=\\"success\\">✓ Payment recorded!</div>";' +
    '    document.getElementById("btn").disabled=false;' +
    '    document.getElementById("regId").querySelector("option[value=\\""+id+"\\"]").remove();' +
    '  }).withFailureHandler(function(e){' +
    '    var d=document.createElement("div");d.className="error";' +
    '    d.textContent="Error: "+(e&&e.message?e.message:e)+" (If you are signed into several Google accounts, try a window signed into only the account that owns this sheet.)";' +
    '    var r=document.getElementById("result");r.innerHTML="";r.appendChild(d);' +
    '    document.getElementById("btn").disabled=false;' +
    '  }).recordManualPayment(id,method,amount,notes);' +
    '}' +
    '</script></body></html>';
}
