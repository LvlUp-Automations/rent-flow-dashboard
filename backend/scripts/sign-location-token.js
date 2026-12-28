#!/usr/bin/env node
/**
 * Print the dashboard token for one GHL locationId.
 *
 * Usage:
 *   DASHBOARD_TOKEN_SECRET=... node scripts/sign-location-token.js nmnVdM6ftybsBH4LqJKU
 *
 * Prints only the token, so it can be copied into custom value dashboard_token.
 */
require('dotenv').config();
const { signLocationId, isUsableLocationId } = require('../lib/locationToken');

const secret = process.env.DASHBOARD_TOKEN_SECRET;
const locationId = process.argv[2];

if (!secret) {
  console.error('Set DASHBOARD_TOKEN_SECRET before signing tokens.');
  process.exit(1);
}

if (!locationId) {
  console.error('Usage: node scripts/sign-location-token.js <locationId>');
  process.exit(1);
}

if (!isUsableLocationId(locationId)) {
  console.error(`Invalid locationId: ${locationId}`);
  process.exit(1);
}

console.log(signLocationId(locationId, secret));
