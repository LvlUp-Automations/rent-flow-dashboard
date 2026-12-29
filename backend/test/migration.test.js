const { before, after, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { spawnSync } = require('child_process');
const path = require('path');
const Transaction = require('../models/Transaction');
const QuarantinedTransaction = require('../models/QuarantinedTransaction');

describe('location isolation migration', () => {
  let mongo;

  before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  });

  after(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });

  it('assigns snapshot invoices and quarantines April rows without deleting', async () => {
    await Transaction.deleteMany({});
    await QuarantinedTransaction.deleteMany({});

    await Transaction.create({
      amount: 100,
      customer: 'Lucas TEST',
      notes: 'Auto-synced from Invoice #000154',
      status: 'Completed'
    });
    await Transaction.create({
      amount: 200,
      customer: 'Zeb Hayat',
      notes: 'Auto-synced from Invoice #000018',
      status: 'Completed'
    });

    const script = path.join(__dirname, '../scripts/migrate-location-isolation.js');
    const dry = spawnSync(process.execPath, [script], {
      env: { ...process.env, MONGODB_URI: mongo.getUri() },
      encoding: 'utf8'
    });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /dry-run/);
    assert.equal(await Transaction.countDocuments({}), 2);
    assert.equal(await Transaction.countDocuments({ locationId: 'nmnVdM6ftybsBH4LqJKU' }), 0);

    const applied = spawnSync(process.execPath, [script, '--apply'], {
      env: { ...process.env, MONGODB_URI: mongo.getUri() },
      encoding: 'utf8'
    });
    assert.equal(applied.status, 0, applied.stderr + applied.stdout);

    const snapshot = await Transaction.findOne({ invoiceNumber: '000154' });
    assert.equal(snapshot.locationId, 'nmnVdM6ftybsBH4LqJKU');
    assert.equal(snapshot.quarantined, false);

    const april = await Transaction.findOne({ invoiceNumber: '000018' });
    assert.equal(april.locationId, 'unassigned');
    assert.equal(april.quarantined, true);
    assert.equal(await Transaction.countDocuments({}), 2);
    assert.equal(await QuarantinedTransaction.countDocuments({}), 1);
  });
});
