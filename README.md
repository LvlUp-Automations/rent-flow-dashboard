# Rent Flow Dashboard

Multi-tenant revenue dashboard for GoHighLevel sub-accounts.

Each transaction is stored with the GHL `locationId` it belongs to. The embedded dashboard URL must include that location and a signed token. The API never returns another account's rows.

## Local run

```bash
cd backend
npm install
npm test
node scripts/dev-local.js
```

In another terminal:

```bash
cd frontend
python3 -m http.server 4173
```

Open the Location A or Location B URL printed by `dev-local.js`.

## Dashboard embed URL

```
https://rent-flow-frontend.onrender.com/?locationId={{location.id}}&token={{custom_values.dashboard_token}}
```

`dashboard_token` is the HMAC-SHA256 hex digest of the location id, keyed with `DASHBOARD_TOKEN_SECRET`:

```bash
cd backend
DASHBOARD_TOKEN_SECRET=... node scripts/sign-location-token.js <locationId>
```

Set that value as a custom value named `dashboard_token` on each sub-account. Changing `locationId` in the URL without the matching token is rejected.

## GHL Custom Webhook

- URL: `https://rent-flow-backend.onrender.com/api/transactions/from-invoice`
- Method: `POST`
- Header: `X-Webhook-Secret: <WEBHOOK_SECRET>`
- Body field for the tenant: `locationId` = `{{location.id}}`

Example body:

```json
{
  "locationId": "{{location.id}}",
  "invoiceNumber": "{{invoice.number}}",
  "customer": "{{invoice.customer_name}}",
  "amount": "{{invoice.total}}",
  "title": "{{invoice.title}}",
  "date": "{{invoice.issue_date}}",
  "status": "{{invoice.status}}",
  "type": "",
  "notes": ""
}
```

Keep the invoice merge fields the workflow already uses. The required new field is `locationId`.

## Migration

Dry-run (default, no writes):

```bash
cd backend
MONGODB_URI=... node scripts/migrate-location-isolation.js
```

Apply:

```bash
MONGODB_URI=... node scripts/migrate-location-isolation.js --apply
```

The script assigns snapshot invoices to `nmnVdM6ftybsBH4LqJKU` and quarantines the April Hayat rows. It never deletes documents.
