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

`dashboard_token` is the HMAC-SHA256 hex digest of the location id, keyed with `DASHBOARD_TOKEN_SECRET`.

Print the snapshot token during cutover:

```bash
cd backend
DASHBOARD_TOKEN_SECRET=... node scripts/sign-location-token.js nmnVdM6ftybsBH4LqJKU
```

The script prints only the token.

## Mint token endpoint (onboarding)

GHL Custom Webhook can save the HTTP response, and the **Update Custom Value** action can write that saved value into `dashboard_token` in the same sub-account. That is the onboarding path. The mint endpoint does not call the HighLevel API, because the current `GHL_API_KEY` is a location key and cannot write custom values in other sub-accounts.

- URL: `https://rent-flow-backend.onrender.com/api/dashboard-token`
- Method: `POST`
- Header: `X-Webhook-Secret: <WEBHOOK_SECRET>`
- Body:

```json
{
  "locationId": "{{location.id}}"
}
```

Response:

```json
{
  "success": true,
  "locationId": "nmnVdM6ftybsBH4LqJKU",
  "token": "<hmac hex>",
  "customValueName": "dashboard_token",
  "customValueKey": "{{custom_values.dashboard_token}}"
}
```

Onboarding workflow:

1. Custom Webhook → POST `/api/dashboard-token` with the header and body above.
2. Enable **Save response from this Webhook** and send a test request so GHL learns the `token` field.
3. Add **Update Custom Value**. Choose `dashboard_token`. Set New Value to the saved webhook response field `token`.

## Rent Dashboard webhook

- URL: `https://rent-flow-backend.onrender.com/api/transactions/from-invoice`
- Method: `POST`
- Header: `X-Webhook-Secret: <WEBHOOK_SECRET>`
- Required body field: `locationId` = `{{location.id}}`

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

Keep the invoice merge fields the live workflow already uses. The new required field is `locationId`. The backend also accepts `location_id`.

## Migration

Dry-run (default, no writes):

```bash
cd backend
MONGODB_URI=... node scripts/migrate-location-isolation.js
```

Apply only during the approved cutover:

```bash
MONGODB_URI=... node scripts/migrate-location-isolation.js --apply --i-know-this-is-production
```

The script assigns snapshot invoices to `nmnVdM6ftybsBH4LqJKU` and quarantines the April Hayat rows. It never deletes documents.
