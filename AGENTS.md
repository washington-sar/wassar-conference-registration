# WASSAR Conference Registration — Agent & Maintainer Notes

Operational notes for anyone (human or AI agent) working on this repo. User-facing overview is in [README.md](README.md).

> **This repository is public.** Never commit secrets (Stripe keys, OAuth tokens, `~/.clasprc.json` contents). Secrets live in Apps Script **Script Properties**, never in the repo and never on the sheet's Config tab (every Config row is copied into the public page source).

## What This Is
A Google Apps Script web app replacing the old Google Form-based registration for the Washington SAR annual conference. Built for the `washingtonsar.org` Google Workspace.

## Component Inventory
Everything the system depends on. If the current maintainer can't continue, a successor needs access to each of these. Most are already shared through the organization's accounts.

| Component | Where it lives | What it does | If it breaks / lapses | Who has access |
|-----------|----------------|--------------|-----------------------|----------------|
| Google Sheet "WSSAR Conference Registration" | washingtonsar.org Google Drive | All config (Config, Meals, Pricing…) and all data (Registrations, Guests, Payments) | Site can't load or save | _fill in_ |
| Apps Script project | Bound to the Sheet (Extensions → Apps Script) | The web app itself; also sends confirmation/OTP emails | Site down | _fill in_ |
| registration@washingtonsar.org | Google Workspace account | Owns and deploys the script; emails are sent from it | Deploys and emails fail | _fill in_ |
| GCP project `509283132994` | console.cloud.google.com | OAuth consent screen (lets non-Workspace users open the site); hosts the webhook relay | Outside users blocked; card payments stop auto-marking paid | _fill in_ |
| GCP billing account | Linked to the GCP project | Keeps the Cloud Function running (~$0/mo) | **Webhooks fail silently** (happened Nov–Dec 2026) | _fill in_ |
| Cloud Function `stripeWebhookProxy` | GCP project above; source in `cloud-function/` | Relays Stripe webhooks to Apps Script | Card payments stop auto-marking paid (can still record by hand) | (same as GCP) |
| Stripe account (the one *without* "[Donorbox]") | dashboard.stripe.com | Card payments, receipts, webhooks; keys stored in Script Properties | Card payments fail; check/Zelle still work | _fill in_ |
| GitHub repo + Pages | github.com/washington-sar | Source code; temporary iframe wrapper (`docs/`) | Code history only; site still runs from Apps Script | washington-sar org admins |
| Cloudflare DNS for wassarccc.org | Cloudflare | CNAME for the temporary `registration.wassarccc.org` | Temporary URL stops resolving | _fill in_ |
| Final host page on washingtonsar.org | TBD (webmaster) | Embeds the iframe for the public | Public link breaks; direct Apps Script URL still works | webmaster |
| clasp CLI login | Maintainer's computer (`~/.clasprc.json`) | Pushing code changes from git | Only needed for code changes; sheet edits don't need it | each maintainer logs in themselves |

**Routine maintenance needs only the Sheet** (edit tabs → Registration Admin → Update Website from Sheet; record check/Zelle payments via Record Payment). Code changes need the repo + clasp. The others only matter when something breaks or a renewal or billing issue comes up.

## Repository
- **GitHub**: https://github.com/washington-sar/wassar-conference-registration (public — required for free GitHub Pages; see [Iframe wrapper](#iframe-wrapper--custom-domain))
- **Local clone**: `~/git/wassar-conference-registration`
- **Source files**: `src/` (`.js` and `.html` — the Apps Script editor shows `.gs`, but clasp uses `.js`)

## Google Apps Script Project
- **Script ID**: `1s60il3Bss9w6E-dz3Ynv5fHcup_M2lSSLpMiZ1MOQzYbP-VWvI9hGj5p`
- **Deployment ID**: `AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x`
- **User-facing URL** (use this in iframes and links):
  `https://script.google.com/a/washingtonsar.org/macros/s/AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x/exec`
- **Plain URL** (fine for server-to-server, e.g. the webhook relay):
  `https://script.google.com/macros/s/AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x/exec`
- **Bound to**: "WSSAR Conference Registration" Google Sheet in the washingtonsar.org workspace
- **Owner / deploys as**: registration@washingtonsar.org (`executeAs: USER_DEPLOYING`, `access: ANYONE_ANONYMOUS`)
- **GCP project**: `509283132994` (wassar-conference-registration). Required for external (non-Workspace) access; OAuth consent screen is External + Published. Also hosts the webhook relay — see [Google Cloud](#google-cloud-project--billing).

## Deploy Workflow
```bash
cd ~/git/wassar-conference-registration/src
npx clasp push --force
npx clasp deploy -i AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x -d "vN - description"
```
- `.clasp.json` is in `src/` (not repo root) and is gitignored. Always use `--force` on push.
- Always pass `-i <DEPLOYMENT_ID>`; without it clasp creates a *new* deployment with a new URL, breaking the iframe and webhook relay.
- After deploying, confirm the version in **Deploy → Manage deployments** in the Apps Script editor.
- Tag the version in the commit message, e.g. `... (v65)`.

### clasp login
`npx clasp login --no-localhost` prints a Google URL. After you authorize, Google redirects to `http://localhost:8888/?code=...`, which fails to load on this machine. Copy the `code=` value from the address bar and exchange it manually:
```bash
curl -s -X POST https://oauth2.googleapis.com/token \
  -d "code=THE_CODE" \
  -d "client_id=<clasp's client_id>" \
  -d "client_secret=<clasp's client_secret>" \
  -d "redirect_uri=http://localhost:8888" \
  -d "grant_type=authorization_code"
```
Then put the returned tokens into `~/.clasprc.json`.

About these values:
- `client_id` / `client_secret` identify the **clasp app itself**, not you. They are the same for every clasp user and ship inside the npm package. Copy them from `~/.clasprc.json` or `node_modules/@google/clasp`. They don't change per login and aren't yours to rotate.
- The `code` is single-use and expires within minutes.
- The returned **refresh token** in `~/.clasprc.json` *is* a real, long-lived credential for registration@washingtonsar.org. It lives only in your home directory, never in the repo. To revoke it: Google Account → Security → Third-party apps with account access → remove clasp.

## Source Files
| File | Purpose |
|------|---------|
| `src/Code.js` | HTTP routing (doGet/doPost), registration CRUD, OTP, email sending |
| `src/Config.js` | Sheet readers (getAllConfig, getMealOptions, getPricing, getFields, etc.) |
| `src/Stripe.js` | Stripe Checkout Sessions API, webhook handler (verifies against Stripe API), fee calculation |
| `src/RegenerateFormData.js` | **Run `regenerateFormData()` after any sheet changes.** Compiles sheet data into Script Properties for fast page loads. |
| `src/Admin.js` | Spreadsheet menu "Registration Admin": "Record Payment" sidebar for manual payments; "Update Website from Sheet" runs `regenerateFormData()` |
| `src/Bootstrap.js` | ⚠️ ONE-TIME setup. Creates all sheet tabs with sample data. **Will overwrite existing data.** |
| `src/Index.html` | The registration form (email-first flow). Conference logo is embedded as base64 JPEG (no external image dependency). |
| `src/Status.html` | Status lookup page (direct URL access, `?page=status`) |
| `src/Confirm.html` | Post-Stripe-payment "Payment Received" page (`?page=confirm`) |
| `cloud-function/index.js` | `stripeWebhookProxy` — GCP Cloud Function relaying Stripe webhooks to Apps Script |
| `docs/index.html`, `docs/CNAME` | GitHub Pages iframe wrapper for the temporary custom domain |

## Iframe Wrapper & Custom Domain
**Current (temporary):** `https://registration.wassarccc.org`
- GitHub Pages serves `docs/index.html` from `master`. It's just a full-viewport `<iframe>` pointing at the user-facing (`/a/washingtonsar.org/`) Apps Script URL, with `allow="payment"`.
- DNS: Cloudflare CNAME `registration` → `washington-sar.github.io`, **DNS only (grey cloud)** — Cloudflare proxying interferes with GitHub Pages' HTTPS certificate.
- This exists only for convenience until the conference page is on the main washingtonsar.org site. **Final location is pending a response from the webmaster.** After it's embedded there, delete `docs/`, disable GitHub Pages, remove the CNAME record, and consider making the repo private again.

**How embedding works / lessons learned:**
- Every `doGet` response sets `XFrameOptionsMode.ALLOWALL`; without it Apps Script refuses to be framed. Any new page served from `doGet` must do the same.
- Apps Script itself renders inside a nested sandbox iframe (`googleusercontent.com`), so to navigate the whole page, scripts use `window.open(url, '_top')`, not `location.href`.
- **Stripe Checkout cannot be framed.** The "Pay with Card" button opens Checkout in a new tab (`target="_blank"`). Stripe's success/cancel URLs return to the Apps Script URL directly (`ScriptApp.getService().getUrl()`), not to the wrapper page. That's expected.
- **Multi-account Google login:** users signed into several Google accounts got an error page. Redirecting instead of using an iframe didn't help (tried and reverted). The fix is the `/a/washingtonsar.org/` URL form. Use it for every user-facing link and iframe.
- To embed on the main site (any host), the same snippet works:
  ```html
  <iframe src="https://script.google.com/a/washingtonsar.org/macros/s/AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x/exec"
          allow="payment" style="width:100%;height:100vh;border:none"></iframe>
  ```
  Expect a 2–4s cold start inside the frame on first load.

## Google Cloud Project & Billing
- Project `509283132994` (wassar-conference-registration) hosts the Cloud Function `stripeWebhookProxy` (source in `cloud-function/`; redeploy via the GCP console's Cloud Functions editor, as gcloud isn't installed locally).
- **Why the relay exists:** Apps Script answers POSTs with a 302 redirect, and Stripe treats any 3xx as a failed delivery. The function follows the 302 and always returns 200 to Stripe.
- **It needs an active billing account.** The project was set up on the 90-day free trial. When the trial ended, the billing account closed, the function stopped, and **webhooks failed silently** (Nov–Dec 2026, so card payments weren't auto-marked paid) until billing was upgraded to a paid account. Expected cost is ~$0 (Always Free tier). Keep a budget alert on the billing account.
- If card payments stop showing as "Paid", check in this order: GCP billing status → Cloud Function logs → Stripe Dashboard → Webhooks → recent deliveries.
- If the Apps Script deployment ID ever changes, update `APPS_SCRIPT_URL` in `cloud-function/index.js` and redeploy the function.

## Stripe Setup
- **Which account**: The Stripe login holds two accounts. Conference payments go to the one *without* the "[Donorbox]" prefix. Both `STRIPE_TEST_KEY` (sandbox) and `STRIPE_SECRET_KEY` (live) belong to it.
- **Test/live toggle**: `StripeTestMode` on the Config tab (`TRUE` → `STRIPE_TEST_KEY`, `FALSE` → `STRIPE_SECRET_KEY`).
- **Webhooks**: test and live endpoints both point at the Cloud Function, event `checkout.session.completed`.
- **Webhook verification**: Apps Script can't read the `Stripe-Signature` header, so signing secrets aren't used. `handleStripeWebhook` re-fetches the checkout session from the Stripe API and records a payment only if Stripe reports it paid. Forged events, and test-mode events while in live mode, are rejected.
- **Payment status** shows card brand + last4 (e.g. "Paid - Visa 4242") via expanded payment intent.
- **Itemized receipt**: Registration & Meals, Raffle Tickets, Donation (tax-deductible, EIN 91-1167420), CC Processing Fee.

## Key Gotchas
1. **Serialization**: `google.script.run` silently returns `null` for complex objects. `JSON.stringify()` on server, `JSON.parse()` on client.
2. **HTML sanitizer**: Apps Script strips JS comments (`/* */`) from `<script>` blocks. Use real variable assignments as injection placeholders.
3. **Template engine**: `createTemplateFromFile().evaluate()` is slow and can hang. Use `createHtmlOutputFromFile().getContent()` + string replace.
4. **Inlined form data**: config is injected into the HTML at serve time. Sheet edits don't appear until "Update Website from Sheet" / `regenerateFormData()` runs.
5. **"Unpaid" contains "paid"**: status checks must exclude "unpaid" when matching "paid".
6. **clasp auth expires** periodically. See [clasp login](#clasp-login).
7. **Silent failures**: Stripe and email errors are caught so registration still succeeds. Check the Apps Script Executions log when something "didn't happen".

## Architecture & Performance
- `regenerateFormData()` reads all config sheets once and stores JSON in Script Properties (`FORM_DATA`); `doGet` injects it directly into the HTML (no second round-trip).
- Cold start ~2–4s (Apps Script spin-up, unavoidable). After that the form renders instantly.
- `lookupRegistration()` reads the Registrations sheet per call (~1–2s); fine for ~70 registrations.

## Email OTP (implemented v63)
Protects personal/medical/payment details from anyone who merely knows a registrant's email.
- **No registration** → straight to new form.
- **Paid** → on screen only "you're registered, contact X"; full details + tax receipt are emailed.
- **Unpaid** → 6-digit code emailed (CacheService, 10-min TTL, 5 attempts), then view/edit. Verified session lasts 30 min.
- Functions: `checkRegistrationStatus`, `sendVerificationCode`, `verifyCode`, `isVerified` (gates `lookupRegistration`), `sendPaidConfirmationEmail`.

## Google Sheet Tabs
| Tab | Purpose |
|-----|---------|
| Config | Key/value pairs (public — no secrets) |
| Fields | Form field labels and descriptions (FieldID, Label, Description) |
| Chapters | Dropdown options for chapter selection |
| Affiliations | Checkbox options for compatriot affiliations |
| Meals | Event, Option, Price — row order = display order |
| Pricing | Item, Price, Description — "Donation" items become the donation dropdown |
| Registrations | One row per registrant (18 columns incl. MealSelections in col R) |
| Guests | One row per guest, linked by RegistrationID |
| Payments | Payment records (auto from Stripe webhook, manual via Admin sidebar) |

**Config keys**: `EventName`, `EventDates`, `RegistrationPrefix`, `RegistrationCutoff`, `StripeTestMode`, `PaymentEmail`, `CheckPayableTo`, `MailTo`, `ConferenceContact`, `PaymentContact`, `DonationNote`, `LodgingNote`, `ZelleQR`

**Script Properties**: `STRIPE_TEST_KEY`, `STRIPE_SECRET_KEY`, `FORM_DATA` (auto-generated)

## Annual Rollover Checklist
1. Update Config (event name, dates, `RegistrationCutoff`, contacts), Meals, Pricing, Fields, Chapters, Affiliations.
2. Clear or archive last year's Registrations / Guests / Payments rows.
3. Registration Admin → **Update Website from Sheet**.
4. Confirm `StripeTestMode` is what you intend; test end-to-end with a real card and refund.
5. Confirm GCP billing is active and the webhook delivers (Stripe Dashboard → Webhooks).
6. Swap the logo in `Index.html` if the conference logo changed; push and deploy with `-i`.

## Open TODOs
1. **Final hosting location** — waiting on webmaster. Then retire `docs/` + wassarccc.org (see above).
2. **Running total on Meals step** — currently only on Extras/Review.
3. **Optional: migrate hosting** (Firebase/Cloudflare/Vercel) to eliminate cold start; adds deployment complexity.
