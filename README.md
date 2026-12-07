# WASSAR Conference Registration

Conference registration for the Washington State Society SAR. The form is a static page on GitHub Pages; a Google Apps Script web app bound to the Google Sheet is its API. See [AGENTS.md](AGENTS.md) for operations.

## Features

- Email-first flow: enter email → auto-detects new/returning/paid registrants
- Multi-step registration form (Contact → Guests → Meals → Extras → Review)
- Pre-fills all fields for returning registrants
- Stripe Checkout Sessions with itemized receipt (Registration & Meals, Raffle, Donation w/ EIN, CC Fee)
- Three payment options: Mail a Check, Send Zelle (with QR), Pay with Card
- Webhook auto-reconciliation with card details (e.g., "Paid - Visa 4242")
- Admin sidebar in spreadsheet for recording manual Zelle/check payments
- Tax-deductible donation tracking with EIN on receipt
- Precompiled form data for fast page loads
- Registration cutoff date support
- Confirmation emails with payment instructions

## Project Structure

```
docs/
  index.html             — The registration form (static page on GitHub Pages)
  CNAME                  — Custom domain config
src/                     — Google Apps Script server (JSON API + Sheet tools)
  Api.js                 — doGet/doPost API used by the form; Stripe webhook routing
  Code.js                — Registration CRUD, OTP codes, email sending
  Config.js              — Sheet readers (config, meals, pricing, fields, chapters, affiliations)
  Stripe.js              — Stripe Checkout Sessions API, webhook handler, fee calculation
  RegenerateFormData.js  — Run regenerateFormData() after sheet changes
  Admin.js               — Spreadsheet menu for recording manual payments
  Bootstrap.js           — ⚠️ ONE-TIME setup (creates sheets with sample data)
cloud-function/          — Stripe webhook relay (GCP Cloud Function)
```

## Workflow

1. Edit sheet data (Config, Meals, Pricing, Fields, Chapters, Affiliations)
2. Run **Registration Admin → Update Website from Sheet** in the spreadsheet (or `regenerateFormData()` in the Apps Script editor) to recompile
3. Server code changes only, push and deploy:
   ```bash
   cd src && npx clasp push --force
   npx clasp deploy -i <DEPLOYMENT_ID> -d "description"
   ```
4. Form changes (`docs/index.html`): commit and push to `master`; GitHub Pages publishes them.

## Google Sheet Tabs

| Tab | Purpose |
|-----|---------|
| Config | Key/value pairs (event name, dates, contacts, Stripe toggle, etc.) |
| Fields | Form field labels and descriptions |
| Chapters | Dropdown options for chapter selection |
| Affiliations | Checkbox options for compatriot affiliations |
| Meals | Event, Option, Price — row order = display order |
| Pricing | Item, Price, Description — "Donation" items become donation dropdown |
| Registrations | One row per registrant (18 columns incl. MealSelections) |
| Guests | One row per guest, linked by RegistrationID |
| Payments | Payment records (auto from Stripe, manual via Admin sidebar) |

## Year-to-Year Updates

Most changes only require editing the Google Sheet tabs:
- **Meals tab**: Update meal names, events, and prices
- **Pricing tab**: Update registration fee, raffle price, donation tiers
- **Config tab**: Update event name, dates, cutoff date, contacts
- Then run `regenerateFormData()` to recompile

See [AGENTS.md](AGENTS.md) for full operational documentation: deploy, website hosting, Google Cloud billing, Stripe setup, and the annual rollover checklist.
