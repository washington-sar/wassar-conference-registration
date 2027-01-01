# WASSAR Conference Registration — Agent & Maintainer Notes

Operational notes for anyone (human or AI agent) working on this repo. User-facing overview is in [README.md](README.md).

> **This repository is public.** Never commit secrets (Stripe keys, OAuth tokens, `~/.clasprc.json` contents). Secrets live in Apps Script **Script Properties**, never in the repo and never on the sheet's Config tab (every Config row is public through the `formData` API).

## What This Is
A conference registration system replacing the old Google Form-based registration for the Washington SAR annual conference. Built for the `washingtonsar.org` Google Workspace.

- **The form** is a static page on GitHub Pages (`docs/index.html`, served at https://registration.washingtonsar.org).
- **The server** is a Google Apps Script web app bound to the Google Sheet. It serves JSON only: form config, registration lookup/save, email codes, Stripe links and the Stripe webhook.
- **The data and settings** live in the Sheet.

The browser talks to Apps Script with `fetch(..., {credentials: 'omit'})`, so no Google sign-in cookies are ever sent. See [Why the form isn't served by Google](#why-the-form-isnt-served-by-google).

## Component Inventory
Everything the system depends on. If the current maintainer can't continue, a successor needs access to each of these. Most are already shared through the organization's accounts.

| Component | Where it lives | What it does | If it breaks / lapses | Who has access |
|-----------|----------------|--------------|-----------------------|----------------|
| Google Sheet "WSSAR Conference Registration" | washingtonsar.org Google Drive | All config (Config, Meals, Pricing…) and all data (Registrations, Guests, Payments) | Site can't load or save | _fill in_ |
| Apps Script project | Bound to the Sheet (Extensions → Apps Script) | The server/API; also sends confirmation/OTP emails | Form loads but can't load options or save | _fill in_ |
| registration@washingtonsar.org | Google Workspace account | Owns and deploys the script; emails are sent from it | Deploys and emails fail | _fill in_ |
| GCP project `509283132994` | console.cloud.google.com | OAuth consent screen (lets non-Workspace users open the site); hosts the webhook relay | Outside users blocked; card payments stop auto-marking paid | _fill in_ |
| GCP billing account | Linked to the GCP project | Keeps the Cloud Function running (~$0/mo) | **Webhooks fail silently** (happened Nov–Dec 2026) | _fill in_ |
| Cloud Function `stripeWebhookProxy` | GCP project above; source in `cloud-function/` | Relays Stripe webhooks to Apps Script | Card payments stop auto-marking paid (can still record by hand) | (same as GCP) |
| Stripe account (the one *without* "[Donorbox]") | dashboard.stripe.com | Card payments, receipts, webhooks; keys stored in Script Properties | Card payments fail; check/Zelle still work | _fill in_ |
| GitHub repo + Pages | github.com/washington-sar | Source code, and **hosts the registration form** (`docs/` on `master`) | **Site down** | washington-sar org admins |
| DNS for washingtonsar.org | Nameservers `ns1`/`ns2.wellwaterdesign.com` (managed by the webmaster, *not* Cloudflare) | CNAME `registration.washingtonsar.org` → `washington-sar.github.io` | Site URL stops resolving (`washington-sar.github.io/wassar-conference-registration/` still works) | webmaster |
| Link/embed on washingtonsar.org | TBD (webmaster) | Points the public at the form | Public link breaks | webmaster |
| clasp CLI login | Maintainer's computer (`~/.clasprc.json`) | Pushing code changes from git | Only needed for code changes; sheet edits don't need it | each maintainer logs in themselves |

**Routine maintenance needs only the Sheet** (edit tabs → Registration Admin → Update Website from Sheet; record check/Zelle payments via Record Payment). Code changes need the repo + clasp. The others only matter when something breaks or a renewal or billing issue comes up.

## Repository
- **GitHub**: https://github.com/washington-sar/wassar-conference-registration (public — required for free GitHub Pages; see [Website Hosting](#website-hosting))
- **Local clone**: `~/git/wassar-conference-registration`
- **Server source**: `src/` (`.js`; the Apps Script editor shows `.gs`, but clasp uses `.js`)
- **Form source**: `docs/index.html` (published by GitHub Pages on every push to `master`)

## Google Apps Script Project
- **Script ID**: `1s60il3Bss9w6E-dz3Ynv5fHcup_M2lSSLpMiZ1MOQzYbP-VWvI9hGj5p`
- **Deployment ID**: `AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x`
- **API URL** (used by `docs/index.html` as `API_URL` and by the webhook relay):
  `https://script.google.com/macros/s/AKfycbyRu1YlnDGku8YpPGjllc8QuXtZtt7tnnYqgePLvZIb_wPJQeH7TK-TU2OwHUFp4U2x/exec`
  Opening it in a browser just shows "registration has moved to …". It is not a page for people.
- **Currently deployed**: `@72`. Check with `npx clasp list-deployments`; only `@HEAD` (always present) and the deployment above should exist.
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
- Always pass `-i <DEPLOYMENT_ID>`; without it clasp creates a *new* deployment with a new URL, which the form and webhook relay don't know about.
- `clasp push` alone changes only HEAD: the Sheet's Registration Admin menu runs it at once, and the public API doesn't change until `clasp deploy`.
- Changes to `docs/index.html` go live when pushed to GitHub `master` (Pages rebuilds in about a minute).
- **Testing server changes before going live:** `npx clasp deploy -d "test"` (no `-i`) creates a separate test deployment. Serve the form locally (`cd docs && python3 -m http.server 8000 --bind 127.0.0.1`) and open `http://localhost:8000/?api=<test deployment exec URL>`. (`--bind 127.0.0.1` keeps the dev server off the local network; `http.server` otherwise listens on every interface.) The `api=` override works only on localhost. The test deployment writes to the same Sheet and Stripe mode, so delete test rows afterwards, then delete the deployment: `npx clasp delete-deployment <id>` (`npx clasp list-deployments` to find it). **Don't leave it running** — it is an anonymous public endpoint writing to the live Sheet, and it keeps serving whatever code it was cut from even after the real deployment moves on.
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
Then write the returned tokens to `~/.clasprc.json`. **clasp 3 changed this file's shape** — tokens now live under a `tokens.default` key, and a v1-style flat file is ignored:
```json
{
  "tokens": {
    "default": {
      "type": "authorized_user",
      "client_id": "<clasp's client_id>",
      "client_secret": "<clasp's client_secret>",
      "access_token": "<access_token>",
      "refresh_token": "<refresh_token>",
      "token_type": "Bearer",
      "scope": "<scope from the response>",
      "expiry_date": 1234567890000
    }
  }
}
```
`expiry_date` is epoch **milliseconds** (now + `expires_in` × 1000). Create the file mode `0600`. Verify with `npx clasp show-authorized-user`, which should print `registration@washingtonsar.org`.

About these values:
- `client_id` / `client_secret` identify the **clasp app itself**, not you. They are the same for every clasp user and ship inside the npm package — `DEFAULT_CLASP_OAUTH_CLIENT_ID` / `DEFAULT_CLASP_OAUTH_CLIENT_SECRET` in `node_modules/@google/clasp/build/src/auth/oauth_client.js`. They don't change per login and aren't yours to rotate.
- The `code` is single-use and expires within minutes, so have the `curl` ready before you authorize.
- Run `npm ci` first if `node_modules/` is absent — `npx clasp` fails outright without it.
- `src/.clasp.json` is gitignored, so a fresh clone has none. Recreate it with the Script ID above and `"rootDir": "."`.
- The returned **refresh token** in `~/.clasprc.json` *is* a real, long-lived credential for registration@washingtonsar.org. It lives only in your home directory, never in the repo. To revoke it: Google Account → Security → Third-party apps with account access → remove clasp.

## Source Files
| File | Purpose |
|------|---------|
| `docs/index.html` | **The registration form** (email-first flow, multi-step form, payment options, post-Stripe "Payment Received" view via `?page=confirm`). Self-contained static page — no iframe, no framework; calls the API with `fetch`. Conference logo embedded as base64 JPEG. |
| `docs/CNAME` | Custom domain for GitHub Pages — `registration.washingtonsar.org` |
| `src/Api.js` | `doGet`/`doPost`: JSON API for the form (`formData`, `status`, `verify`, `submit`) and Stripe webhook routing. `getSiteUrl()`. |
| `src/Code.js` | Registration CRUD, OTP codes, confirmation emails |
| `src/Config.js` | Sheet readers (getAllConfig, getMealOptions, getPricing, getFields, etc.) |
| `src/Stripe.js` | Stripe Checkout Sessions API, webhook handler (verifies against Stripe API, ignores duplicate deliveries), fee calculation |
| `src/RegenerateFormData.js` | **Run `regenerateFormData()` after any sheet changes.** Compiles sheet data into Script Properties for fast page loads. |
| `src/Admin.js` | Spreadsheet menu "Registration Admin": "Record Payment" sidebar for manual payments; "Update Website from Sheet" runs `regenerateFormData()` |
| `src/Bootstrap.js` | ⚠️ ONE-TIME setup. Creates all sheet tabs with sample data. **Will overwrite existing data.** |
| `cloud-function/index.js` | `stripeWebhookProxy`: GCP Cloud Function relaying Stripe webhooks to Apps Script |

## Website Hosting
**Current:** `https://registration.washingtonsar.org` serves `docs/index.html` from GitHub Pages (`master` branch, `/docs` folder). Live since 7 Dec 2026.
- DNS: CNAME `registration` → `washington-sar.github.io` in the washingtonsar.org zone, which the webmaster manages on `ns1`/`ns2.wellwaterdesign.com`. The domain is **not** on Cloudflare, so there is no proxy/grey-cloud setting to worry about.
- The page's address is also set in the Sheet's Config tab as `SiteUrl`. Stripe sends users back to it after paying (`?page=confirm`) or cancelling (`?email=`). **If the site moves, update `SiteUrl`** and run "Update Website from Sheet". No code change is needed. `Api.js` has a `DEFAULT_SITE_URL` fallback used only when `SiteUrl` is blank — keep it in step with reality.
- **Moving the form again takes exactly two changes:** `docs/CNAME` (push to `master`) and Config `SiteUrl` (+ macro). Do them together; a mismatch sends Stripe payers to a host that no longer serves the page.
- `registration.wassarccc.org` was a stand-in used only to test the CNAME before the washingtonsar.org record existed. It is retired and now 404s. GitHub Pages serves **one** custom domain per repo, so the two could never run in parallel.
- The repo must stay public for free GitHub Pages. It contains no secrets.
- **Enforce HTTPS**: GitHub clears the "Enforce HTTPS" setting every time the Pages custom domain changes, and does *not* restore it once the new certificate is issued — the site silently keeps answering plain `http://`. After any domain change, re-enable it (Settings → Pages → Enforce HTTPS, or `gh api -X PUT repos/washington-sar/wassar-conference-registration/pages -F https_enforced=true`) and confirm `curl -I http://<host>/` returns `301` to `https://`. Certificate issue plus propagation takes a few minutes, during which the Pages API may report `status: building` and edge nodes answer inconsistently; that settles on its own.

### Why the form isn't served by Google
Until v67 the form was an Apps Script HtmlService page shown in an iframe. When a browser loads a page from `script.google.com`, it sends its Google sign-in cookies, and Google tries to pick an account. With several accounts signed in, some browsers got "Sorry, unable to open the file at this time". This happened consistently in **Edge**, even with the `/a/washingtonsar.org/` URL form, which Google now redirects to the plain URL anyway. Redirects, iframes and `authuser=` didn't help. Moving the page off Google and calling the API with `credentials: 'omit'` removes Google sign-in from the picture entirely: every visitor is anonymous, like a private window.

This also means **no public page has `google.script.run`**. Any HtmlService page served by `doGet` would let anyone call the script's public functions (e.g. `recordManualPayment`) from the browser console. Don't add HtmlService pages to `doGet`. The Admin sidebar is fine, because only Sheet editors can open it.

**API notes:**
- The form sends POST bodies as `text/plain` JSON. That keeps the browser from sending a CORS preflight, which Apps Script can't answer.
- Apps Script replies through a 302 to `script.googleusercontent.com`. `fetch` follows it, and the replies allow any origin.
- Expect a 2–4s cold start on the first API call. The email step shows immediately and form data loads in the background.

## Google Cloud Project & Billing
- Project `509283132994` (wassar-conference-registration) hosts the Cloud Function `stripeWebhookProxy` (source in `cloud-function/`; redeploy via the GCP console's Cloud Functions editor, as gcloud isn't installed locally).
- **Why the relay exists:** Apps Script answers POSTs with a 302 redirect, and Stripe treats any 3xx as a failed delivery. The function follows the 302 and always returns 200 to Stripe.
- **It needs an active billing account.** The project was set up on the 90-day free trial. When the trial ended, the billing account closed, the function stopped, and **webhooks failed silently** (Nov–Dec 2026, so card payments weren't auto-marked paid) until billing was upgraded to a paid account. Expected cost is ~$0 (Always Free tier). Keep a budget alert on the billing account.
- If card payments stop showing as "Paid", check in this order: GCP billing status → Cloud Function logs → Stripe Dashboard → Webhooks → recent deliveries.
- If the Apps Script deployment ID ever changes, update `APPS_SCRIPT_URL` in `cloud-function/index.js` and redeploy the function.

## Stripe Setup
- **Which account**: The Stripe login holds two accounts. Conference payments go to the one *without* the "[Donorbox]" prefix. Both `STRIPE_TEST_KEY` (sandbox) and `STRIPE_SECRET_KEY` (live) belong to it.
- **Test/live toggle**: `StripeTestMode` on the Config tab (`TRUE` → `STRIPE_TEST_KEY`, `FALSE` → `STRIPE_SECRET_KEY`).
- **Live since 31 December 2026** (`StripeTestMode` = `FALSE`), verified with a real card payment that was marked paid automatically. The server reads the toggle straight from the Sheet, so changing it takes effect immediately.
- **Webhooks**: test and live endpoints both point at the Cloud Function, event `checkout.session.completed`.
- **Webhook verification**: Apps Script can't read the `Stripe-Signature` header, so signing secrets aren't used. `handleStripeWebhook` re-fetches the checkout session from the Stripe API and records a payment only if Stripe reports it paid. Forged events, and test-mode events while in live mode, are rejected.
- **Payment status** shows card brand + last4 (e.g. "Paid - Visa 4242") via expanded payment intent.
- **Itemized receipt**: Registration & Meals, Raffle Tickets, Donation (tax-deductible, EIN 91-1167420), CC Processing Fee.

## Key Gotchas
1. **Serialization**: `google.script.run` silently returns `null` for complex objects. `JSON.stringify()` on server, `JSON.parse()` on client.
2. **Sidebar HTML** (Admin.js): Apps Script strips JS comments (`/* */`) from `<script>` blocks, and `createTemplateFromFile().evaluate()` is slow and can hang. Build HTML as strings and inline data on the server instead of loading it with `google.script.run`, which fails silently for users signed into several Google accounts.
3. **Compiled form data**: the `formData` API returns a precompiled copy of the config tabs. Sheet edits don't appear until "Update Website from Sheet" / `regenerateFormData()` runs.
4. **Duplicate webhooks**: Stripe resends events when the reply is slow (e.g. Apps Script cold start). `handleStripeWebhook` skips any transaction already on the Payments tab. Keep that check if you touch it.
5. **"Unpaid" contains "paid"**: status checks must exclude "unpaid" when matching "paid".
6. **clasp auth expires** periodically. See [clasp login](#clasp-login).
7. **Silent failures**: Stripe and email errors are caught so registration still succeeds. Check the Apps Script Executions log when something "didn't happen".
8. **Never trust a price from the browser.** The form posts `{option, price}` per meal, and `calculateTotal()` / `buildLineItems()` read that `price` directly. `sanitizeSubmission_()` (Api.js) re-prices every entry from the Meals tab and clamps the counts and donation *before* `submitRegistration()` sees the data — that is the trust boundary. Don't move the re-pricing down into `buildLineItems()`: `lookupRegistration()` passes a synthetic `{'Meals': {option: '', price: <remainder of TotalDue>}}` entry that has no Meals row and must keep its server-computed price. Any new write path must call `sanitizeSubmission_()` itself.
9. **Don't delete Registrations rows once registration is open.** `generateRegistrationId()` numbers from the sheet's last row, so deleting a row can give the next registrant an ID that is already in use. Mark cancellations instead. Clearing all rows between years is fine.

## API Trust Boundary
Everything reachable without the OTP token, and what guards it:

| Entry point | Who can call it | Guard |
|---|---|---|
| `GET ?action=formData` | anyone | public config only, no PII |
| `POST status` | anyone | reveals only `exists`/`isPaid`; emails only to already-registered addresses, 1/60s each |
| `POST verify` | anyone | 6-digit code, 10-min TTL, 5 attempts, then the code is burned |
| `POST submit` (new email) | anyone | **no verification by design** — anyone can create a registration; prices are server-side, mail is rate-limited, cutoff enforced |
| `POST submit` (existing email) | token holder | `sessionEmail_(token) === email`; paid registrations rejected |
| `POST` with no `action` | anyone | treated as a Stripe event; re-fetched from the Stripe API, so forged events are rejected |

No public HtmlService page means anonymous callers have **no `google.script.run`** and cannot reach `recordManualPayment()` or any other server function. Don't add one to `doGet`.

## Architecture & Performance
- `regenerateFormData()` reads all config sheets once and stores JSON in Script Properties (`FORM_DATA`). `GET ?action=formData` returns it without touching the sheets.
- The form page itself loads instantly from GitHub Pages. The first API call pays the Apps Script cold start (~2–4s), and the page starts that call on load, while the visitor types their email.
- `lookupRegistration()` reads the Registrations sheet per call (~1–2s); fine for ~70 registrations.

## Email OTP
Protects personal/medical/payment details from anyone who merely knows a registrant's email.
- **No registration** → straight to new form.
- **Paid** → on screen only "you're registered, contact X"; full details + tax receipt are emailed.
- **Unpaid** → 6-digit code emailed (CacheService, 10-min TTL, 5 attempts). A correct code returns a random **session token** (30 min) plus the registration. Saving changes to an existing registration requires that token, and paid registrations can't be changed through the form.
- Emails to the same address are limited to one per 60s per kind, so the API can't be used to flood an inbox.
- Server: `apiStatus_`, `apiVerify_`, `apiSubmit_` (Api.js) on top of `checkRegistrationStatus`, `sendVerificationCode`, `verifyCode`, `lookupRegistration`, `sendPaidConfirmationEmail` (Code.js).

## Google Sheet Tabs
| Tab | Purpose |
|-----|---------|
| Config | Key/value pairs (public — no secrets) |
| Fields | Form field labels and descriptions (FieldID, Label, Description) |
| Chapters | Dropdown options for chapter selection |
| Affiliations | Checkbox options for compatriot affiliations |
| Meals | Event, Option, Price — row order = display order |
| Pricing | Item, Price, Description — "Donation" items become the donation dropdown |
| Registrations | One row per registrant (18 columns incl. MealSelections in col R, same text format as Guests; rows before v73 may hold JSON, which the form still reads). Donation is a dollar amount (rows before v72 may hold the tier name) |
| Guests | One row per guest, linked by RegistrationID. Meals is `Event: Option; Event: Option`; the form reads it back when a registration is reopened, so hand edits must use the exact event and option names from the Meals tab |
| Payments | Payment records (auto from Stripe webhook, manual via Admin sidebar) |

**Config keys**: `EventName`, `EventDates`, `RegistrationPrefix`, `RegistrationCutoff`, `StripeTestMode`, `PaymentEmail`, `CheckPayableTo`, `MailTo`, `ConferenceContact`, `PaymentContact`, `DonationNote`, `LodgingNote`, `ZelleQR`, `SiteUrl` (optional; public address of the form)

**Script Properties**: `STRIPE_TEST_KEY`, `STRIPE_SECRET_KEY`, `FORM_DATA` (auto-generated)

## Annual Rollover Checklist
1. Update Config (event name, dates, `RegistrationCutoff`, contacts), Meals, Pricing, Fields, Chapters, Affiliations.
2. Clear or archive last year's Registrations / Guests / Payments rows.
3. Registration Admin → **Update Website from Sheet**.
4. Confirm `StripeTestMode` is what you intend; test end-to-end with a real card and refund.
5. Confirm GCP billing is active and the webhook delivers (Stripe Dashboard → Webhooks).
6. Swap the logo in `docs/index.html` if the conference logo changed; commit and push to GitHub.

## Open TODOs
1. **Public link/embed on washingtonsar.org**: waiting on the webmaster. Options: link to https://registration.washingtonsar.org; embed it with `<iframe src="https://registration.washingtonsar.org/" allow="payment" style="width:100%;height:100vh;border:none"></iframe>`; or copy `docs/index.html` onto that site. All three work, because none of them load a page from Google.
2. **Running total on Meals step** — currently only on Extras/Review.
