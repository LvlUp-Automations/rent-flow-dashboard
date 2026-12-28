#!/usr/bin/env node
/**
 * Local demo: in-memory Mongo, two locations, backend on PORT (default 5000).
 * Does not touch production.
 */
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { createApp } = require('../app');
const Transaction = require('../models/Transaction');
const { signLocationId } = require('../lib/locationToken');

async function main() {
  process.env.DASHBOARD_TOKEN_SECRET = process.env.DASHBOARD_TOKEN_SECRET || 'local-dashboard-secret';
  process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'local-webhook-secret';
  process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://127.0.0.1:4173';

  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const locationA = 'nmnVdM6ftybsBH4LqJKU';
  const locationB = 'locationBaccount01';

  await Transaction.deleteMany({});
  await Transaction.create([
    {
      date: new Date('2026-12-10'),
      amount: 1200,
      type: 'Restroom Trailer Rental',
      product: '2 Stall Restroom Trailer',
      customer: 'Snapshot Customer',
      notes: 'Auto-synced from Invoice #000154',
      status: 'Completed',
      locationId: locationA,
      invoiceNumber: '000154'
    },
    {
      date: new Date('2026-12-12'),
      amount: 450,
      type: 'Porta Potty Rental',
      product: 'Deluxe Porta Potty',
      customer: 'Other Account Customer',
      notes: 'Auto-synced from Invoice #000154',
      status: 'Completed',
      locationId: locationB,
      invoiceNumber: '000154'
    }
  ]);

  const app = createApp();
  const port = process.env.PORT || 5000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Local backend http://127.0.0.1:${port}`);
    console.log(`Location A token: ${signLocationId(locationA)}`);
    console.log(`Location B token: ${signLocationId(locationB)}`);
    console.log(`A: http://127.0.0.1:4173/?locationId=${locationA}&token=${signLocationId(locationA)}`);
    console.log(`B: http://127.0.0.1:4173/?locationId=${locationB}&token=${signLocationId(locationB)}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
