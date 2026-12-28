const { before, after, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const request = require('supertest');

process.env.DASHBOARD_TOKEN_SECRET = 'test-dashboard-secret';
process.env.WEBHOOK_SECRET = 'test-webhook-secret';
process.env.GHL_API_KEY = 'test-ghl-key';
process.env.GHL_LOCATION_ID = 'nmnVdM6ftybsBH4LqJKU';
process.env.FRONTEND_URL = 'http://localhost:5500';

const { createApp } = require('../app');
const Transaction = require('../models/Transaction');
const QuarantinedWebhook = require('../models/QuarantinedWebhook');
const { signLocationId } = require('../lib/locationToken');

const LOCATION_A = 'nmnVdM6ftybsBH4LqJKU';
const LOCATION_B = 'locationBaccount01';
const TOKEN_A = signLocationId(LOCATION_A);
const TOKEN_B = signLocationId(LOCATION_B);

let mongo;
let app;
let fetchCalls;

function auth(locationId, token) {
  return {
    'X-Location-Id': locationId,
    'X-Location-Token': token
  };
}

async function seed() {
  await Transaction.deleteMany({});
  await QuarantinedWebhook.deleteMany({});
  const a = await Transaction.create({
    date: new Date('2026-12-01'),
    amount: 100,
    type: 'Restroom Trailer Rental',
    product: 'Trailer A',
    customer: 'Customer A',
    notes: 'Auto-synced from Invoice #000154',
    status: 'Completed',
    locationId: LOCATION_A,
    invoiceNumber: '000154',
    quarantined: false
  });
  const b = await Transaction.create({
    date: new Date('2026-12-02'),
    amount: 250,
    type: 'Porta Potty Rental',
    product: 'Potty B',
    customer: 'Customer B',
    notes: 'Auto-synced from Invoice #000154',
    status: 'Completed',
    locationId: LOCATION_B,
    invoiceNumber: '000154',
    quarantined: false
  });
  await Transaction.create({
    date: new Date('2026-04-13'),
    amount: 500,
    type: 'Other',
    product: 'April job',
    customer: 'Shahzeb Hayat',
    notes: 'Auto-synced from Invoice #000018',
    status: 'Completed',
    locationId: 'unassigned',
    invoiceNumber: '000018',
    quarantined: true
  });
  return { a, b };
}

describe('location isolation', () => {
  before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    app = createApp();
  });

  after(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  beforeEach(async () => {
    fetchCalls = [];
    global.fetch = async (url) => {
      fetchCalls.push(String(url));
      return {
        ok: false,
        status: 401,
        text: async () => 'unauthorized',
        json: async () => ({})
      };
    };
    await seed();
  });

  it('rejects missing and bad location tokens', async () => {
    const missing = await request(app).get('/api/transactions');
    assert.equal(missing.status, 401);

    const bad = await request(app)
      .get('/api/transactions')
      .set(auth(LOCATION_A, 'deadbeef'));
    assert.equal(bad.status, 401);

    const swapped = await request(app)
      .get('/api/transactions')
      .set(auth(LOCATION_B, TOKEN_A));
    assert.equal(swapped.status, 401);

    const stats = await request(app).get('/api/stats/overview');
    assert.equal(stats.status, 401);
  });

  it('lets location A read only its own rows, stats, and CSV export', async () => {
    const list = await request(app)
      .get('/api/transactions?limit=100&page=1')
      .set(auth(LOCATION_A, TOKEN_A));
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].customer, 'Customer A');
    assert.equal(list.body.data[0].locationId, LOCATION_A);

    const overview = await request(app)
      .get('/api/stats/overview')
      .set(auth(LOCATION_A, TOKEN_A));
    assert.equal(overview.status, 200);
    assert.equal(overview.body.data.overallRevenue, 100);
    assert.equal(overview.body.data.totalTransactions, 1);

    const byProduct = await request(app)
      .get('/api/stats/by-product')
      .set(auth(LOCATION_A, TOKEN_A));
    assert.deepEqual(byProduct.body.data.map((row) => row._id), ['Trailer A']);

    const byType = await request(app)
      .get('/api/stats/by-type')
      .set(auth(LOCATION_A, TOKEN_A));
    assert.deepEqual(byType.body.data.map((row) => row._id), ['Restroom Trailer Rental']);

    const csv = await request(app)
      .get('/api/transactions/export')
      .set(auth(LOCATION_A, TOKEN_A));
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Customer A/);
    assert.doesNotMatch(csv.text, /Customer B/);
    assert.doesNotMatch(csv.text, /Shahzeb Hayat/);
  });

  it('lets location B read only its own rows', async () => {
    const list = await request(app)
      .get('/api/transactions?limit=100&page=1')
      .set(auth(LOCATION_B, TOKEN_B));
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].customer, 'Customer B');

    const overview = await request(app)
      .get('/api/stats/overview')
      .set(auth(LOCATION_B, TOKEN_B));
    assert.equal(overview.body.data.overallRevenue, 250);
  });

  it('blocks location A from reading, editing, or deleting location B rows', async () => {
    const b = await Transaction.findOne({ locationId: LOCATION_B });

    const read = await request(app)
      .get(`/api/transactions/${b._id}`)
      .set(auth(LOCATION_A, TOKEN_A));
    assert.equal(read.status, 404);

    const edit = await request(app)
      .put(`/api/transactions/${b._id}`)
      .set(auth(LOCATION_A, TOKEN_A))
      .send({ amount: 1, customer: 'Hacked' });
    assert.equal(edit.status, 404);

    const del = await request(app)
      .delete(`/api/transactions/${b._id}`)
      .set(auth(LOCATION_A, TOKEN_A));
    assert.equal(del.status, 404);

    const stillThere = await Transaction.findById(b._id);
    assert.equal(stillThere.customer, 'Customer B');
    assert.equal(stillThere.amount, 250);
  });

  it('stamps manual creates with the authenticated location and ignores a forged locationId', async () => {
    const created = await request(app)
      .post('/api/transactions')
      .set(auth(LOCATION_A, TOKEN_A))
      .send({
        date: '2026-12-20',
        amount: 75,
        customer: 'Manual A',
        product: 'Manual trailer',
        type: 'Restroom Trailer Rental',
        status: 'Completed',
        locationId: LOCATION_B
      });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.locationId, LOCATION_A);

    const bList = await request(app)
      .get('/api/transactions?limit=100')
      .set(auth(LOCATION_B, TOKEN_B));
    assert.equal(bList.body.data.some((row) => row.customer === 'Manual A'), false);
  });

  it('rejects webhook posts with a missing or bad secret', async () => {
    const missing = await request(app)
      .post('/api/transactions/from-invoice')
      .send({ locationId: LOCATION_A, invoiceNumber: '000200', amount: 10, customer: 'X' });
    assert.equal(missing.status, 401);

    const bad = await request(app)
      .post('/api/transactions/from-invoice')
      .set('X-Webhook-Secret', 'wrong')
      .send({ locationId: LOCATION_A, invoiceNumber: '000200', amount: 10, customer: 'X' });
    assert.equal(bad.status, 401);
  });

  it('quarantines webhook posts that have no location and does not insert a live row', async () => {
    const before = await Transaction.countDocuments({ quarantined: { $ne: true } });
    const res = await request(app)
      .post('/api/transactions/from-invoice')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({ invoiceNumber: '000201', amount: 40, customer: 'No Location' });
    assert.equal(res.status, 400);
    assert.equal(res.body.quarantined, true);
    const after = await Transaction.countDocuments({ quarantined: { $ne: true } });
    assert.equal(after, before);
    const parked = await QuarantinedWebhook.findOne({ reason: 'missing_or_invalid_location' });
    assert.ok(parked);
    assert.equal(parked.payload.invoiceNumber, '000201');
  });

  it('scopes duplicate invoice checks per location and matches invoice numbers exactly', async () => {
    const sameAccount = await request(app)
      .post('/api/transactions/from-invoice')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({
        locationId: LOCATION_A,
        invoiceNumber: '000154',
        amount: 100,
        customer: 'Customer A'
      });
    assert.equal(sameAccount.status, 200);
    assert.equal(sameAccount.body.duplicate, true);

    const otherAccount = await request(app)
      .post('/api/transactions/from-invoice')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({
        locationId: LOCATION_B,
        invoiceNumber: '000180',
        amount: 90,
        customer: 'Customer B2',
        title: 'Second B invoice'
      });
    assert.equal(otherAccount.status, 201);
    assert.equal(otherAccount.body.data.locationId, LOCATION_B);

    const prefix = await request(app)
      .post('/api/transactions/from-invoice')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({
        locationId: LOCATION_A,
        invoiceNumber: '00015',
        amount: 12,
        customer: 'Prefix Check',
        title: 'Should not collide with 000154'
      });
    assert.equal(prefix.status, 201);
    assert.equal(prefix.body.duplicate, undefined);
  });

  it('looks up invoices with the webhook locationId and falls back to webhook data', async () => {
    const res = await request(app)
      .post('/api/transactions/from-invoice')
      .set('Authorization', 'Bearer test-webhook-secret')
      .send({
        locationId: LOCATION_B,
        invoiceNumber: '000999',
        amount: 33,
        customer: 'Webhook Customer',
        title: 'Webhook Trailer',
        status: 'Completed'
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.source, 'webhook_data');
    assert.equal(res.body.data.customer, 'Webhook Customer');
    assert.equal(res.body.data.locationId, LOCATION_B);
    assert.ok(fetchCalls.length > 0);
    assert.ok(fetchCalls.every((url) => url.includes(`altId=${LOCATION_B}`)));
    assert.ok(fetchCalls.every((url) => !url.includes('altId=nmnVdM6ftybsBH4LqJKU')));
  });

  it('does not use a snapshot invoice when the lookup location does not match', async () => {
    global.fetch = async (url) => {
      fetchCalls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          invoices: [{
            invoiceNumber: '000999',
            altId: LOCATION_A,
            total: 9999,
            contactName: 'Snapshot Customer',
            status: 'paid',
            invoiceItems: [{ name: 'Snapshot Trailer' }]
          }]
        }),
        text: async () => ''
      };
    };

    const res = await request(app)
      .post('/api/transactions/from-invoice')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({
        locationId: LOCATION_B,
        invoiceNumber: '000999',
        amount: 44,
        customer: 'Real B Customer',
        title: 'B Trailer',
        status: 'Completed'
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.source, 'webhook_data');
    assert.equal(res.body.data.customer, 'Real B Customer');
    assert.equal(res.body.data.amount, 44);
  });
});
