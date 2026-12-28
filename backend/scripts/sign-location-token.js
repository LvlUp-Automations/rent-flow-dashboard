#!/usr/bin/env node
/**
 * Print the dashboard HMAC for one or more GHL location IDs.
 *
 * Usage:
 *   DASHBOARD_TOKEN_SECRET=... node scripts/sign-location-token.js nmnVdM6ftybsBH4LqJKU
 *
 * Store the printed token in that sub-account's GHL custom value `dashboard_token`.
 */
require('dotenv').config();
const { signLocationId, isUsableLocationId } = require('../lib/locationToken');

const secret = process.env.DASHBOARD_TOKEN_SECRET;
const locationIds = process.argv.slice(2);

if (!secret) {
  console.error('Set DASHBOARD_TOKEN_SECRET before signing tokens.');
  process.exit(1);
}

if (!locationIds.length) {
  console.error('Usage: node scripts/sign-location-token.js <locationId> [locationId...]');
  process.exit(1);
}

for (const locationId of locationIds) {
  if (!isUsableLocationId(locationId)) {
    console.error(`Skipping invalid locationId: ${locationId}`);
    continue;
  }
  console.log(`${locationId} ${signLocationId(locationId, secret)}`);
}
