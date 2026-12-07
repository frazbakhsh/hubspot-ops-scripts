# HubSpot ops scripts

Small Node.js scripts I use for HubSpot ops work. Each one is a single file, needs Node 18+ (built-in `fetch`) and nothing to install.

They all follow the same habit: look before you change anything, and check afterwards that the change actually happened.

| Script | What it does | Changes anything? |
|---|---|---|
| [`demo-audit.js`](demo-audit.js) | Audits a HubSpot account before building a "demo booked" automation | No, read-only |
| [`hide-buying-role-options.js`](hide-buying-role-options.js) | Hides options on a dropdown property safely | Only with `--apply` |
| [`surfe-email-to-linkedin.js`](surfe-email-to-linkedin.js) | Finds LinkedIn profiles from email addresses with Surfe | No, lookup only |

---

## demo-audit.js

Before building automation around demo bookings, I wanted the full picture of how the account was set up, without clicking through ten settings pages or changing anything by accident.

It collects, in one run:

- the sales pipeline and its stage IDs
- owners, so user IDs can be shown as names
- the demo page, plus which form and booking link are embedded on it
- forms that look like demo or booking forms, with their fields
- scheduling pages, and which one is on the demo page
- meetings from the last 90 days: where they came from, and whether booked meetings already end up on a deal
- which fields recent form submissions actually fill in (counts only, no values)
- workflows that might overlap with the new automation (same form, meetings, Slack, deal stage changes, custom code)
- whether the deal properties the automation needs already exist

```bash
HUBSPOT_TOKEN=pat-... node demo-audit.js
# PowerShell: $env:HUBSPOT_TOKEN="pat-..."; node demo-audit.js
```

It prints a summary and writes everything to `demo-audit.json`. If a section fails because the token is missing a scope, the error names the scope. Change `PAGE_SLUG` at the top if your demo page lives at a different URL.

> The JSON report contains real data from the account, so keep it out of version control (it's in `.gitignore`).

## hide-buying-role-options.js

Hides options on a HubSpot dropdown property. The example hides some values of the contact property **Buying Role**.

Two things make this trickier than it looks:

1. **HubSpot's PATCH replaces the whole options list.** Send only the options you're changing and the rest are gone. So the script reads every option first and sends them all back, changing only the `hidden` flag.
2. **HubSpot can return 200 and still ignore the change** for some locked options. So after saving, the script reads the property again and warns you about anything still visible.

```bash
HUBSPOT_TOKEN=pat-... node hide-buying-role-options.js          # dry run: shows before and after
HUBSPOT_TOKEN=pat-... node hide-buying-role-options.js --apply  # makes the change, then verifies it
```

Edit `TO_HIDE`, and `OBJECT` / `PROPERTY` if you need a different property. Scopes: `crm.schemas.contacts.read`, `crm.schemas.contacts.write`. Try it in a sandbox first.

## surfe-email-to-linkedin.js

Takes email addresses and finds each person's LinkedIn profile through Surfe's API. It starts an enrichment, polls until it's done, then prints a table and saves `linkedin-results.csv`.

```bash
SURFE_API_KEY=... node surfe-email-to-linkedin.js jane@example.com john@example.com
```

Surfe charges search credits per successful match and refunds them on no match.

---

All tokens are read from environment variables. Nothing is hardcoded.
