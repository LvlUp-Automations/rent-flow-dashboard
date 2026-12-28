const { before, after, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const path = require('path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const request = require('supertest');

process.env.DASHBOARD_TOKEN_SECRET = 'test-dashboard-secret';
process.env.WEBHOOK_SECRET = 'test-webhook-secret';
process.env.FRONTEND_URL = 'http://localhost:5500';

const { createApp } = require('../app');
const { signLocationId } = require('../lib/locationToken');

const LOCATION_A = 'nmnVdM6ftybsBH4LqJKU';

describe('dashboard token minting', () => {
  let mongo;
  let app;

  before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    app = createApp();
  });

  after(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  it('rejects mint requests with a missing or bad webhook secret', async () => {
    const missing = await request(app)
      .post('/api/dashboard-token')
      .send({ locationId: LOCATION_A });
    assert.equal(missing.status, 401);

    const bad = await request(app)
      .post('/api/dashboard-token')
      .set('X-Webhook-Secret', 'wrong')
      .send({ locationId: LOCATION_A });
    assert.equal(bad.status, 401);
  });

  it('rejects mint requests with no locationId', async () => {
    const res = await request(app)
      .post('/api/dashboard-token')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({});
    assert.equal(res.status, 400);
  });

  it('mints the HMAC token for a location and that token unlocks the dashboard API', async () => {
    const minted = await request(app)
      .post('/api/dashboard-token')
      .set('X-Webhook-Secret', 'test-webhook-secret')
      .send({ locationId: LOCATION_A });

    assert.equal(minted.status, 200);
    assert.equal(minted.body.success, true);
    assert.equal(minted.body.locationId, LOCATION_A);
    assert.equal(minted.body.token, signLocationId(LOCATION_A));
    assert.equal(minted.body.customValueName, 'dashboard_token');

    const list = await request(app)
      .get('/api/transactions?limit=10')
      .set('X-Location-Id', LOCATION_A)
      .set('X-Location-Token', minted.body.token);
    assert.equal(list.status, 200);
    assert.equal(list.body.success, true);
  });

  it('CLI prints only the token for one locationId', () => {
    const script = path.join(__dirname, '../scripts/sign-location-token.js');
    const result = spawnSync(process.execPath, [script, LOCATION_A], {
      env: { ...process.env, DASHBOARD_TOKEN_SECRET: 'test-dashboard-secret' },
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), signLocationId(LOCATION_A));
  });
});
