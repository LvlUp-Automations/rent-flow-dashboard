#!/usr/bin/env node
/**
 * One-time location isolation migration.
 *
 * Default is dry-run. Pass --apply to write.
 * Never deletes documents. April rows are copied into quarantinedtransactions
 * and marked locationId=unassigned / quarantined=true on the original.
 *
 * Do NOT run this against production until the cutover checklist says so.
 *
 * Usage:
 *   MONGODB_URI=... node scripts/migrate-location-isolation.js
 *   MONGODB_URI=... node scripts/migrate-location-isolation.js --apply
 */
require('dotenv').config();
const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const QuarantinedTransaction = require('../models/QuarantinedTransaction');
const {
  extractInvoiceNumberFromNotes,
  UNASSIGNED_LOCATION
} = require('../lib/locationToken');

const SNAPSHOT_LOCATION_ID = 'nmnVdM6ftybsBH4LqJKU';
const SNAPSHOT_INVOICES = new Set([
  '000154', '000156', '000158', '000163', '000166', '000168',
  '000170', '000173', '000180', '000185', '000187', '000192'
]);
const APRIL_INVOICES = new Set(['000018', '000019', '000020', '000022']);

function invoiceNumberOf(tx) {
  if (tx.invoiceNumber) return String(tx.invoiceNumber).trim();
  return extractInvoiceNumberFromNotes(tx.notes);
}

function isAprilHayatRow(tx, invoiceNumber) {
  if (!APRIL_INVOICES.has(invoiceNumber)) return false;
  const customer = String(tx.customer || '');
  return /hayat/i.test(customer) || /zeb/i.test(customer);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    console.error('MONGODB_URI is required.');
    process.exit(1);
  }

  if (/mongodb\.net|onrender\.com|render\.com/i.test(uri) && !process.argv.includes('--i-know-this-is-production')) {
    console.error('This URI looks like a hosted database. Re-run with --i-know-this-is-production only during the approved cutover.');
    process.exit(1);
  }

  await mongoose.connect(uri);
  const rows = await Transaction.find({}).lean();

  const plan = {
    assignSnapshot: [],
    quarantineApril: [],
    alreadyScoped: [],
    unmatched: []
  };

  for (const tx of rows) {
    const invoiceNumber = invoiceNumberOf(tx);
    if (tx.locationId && tx.locationId !== UNASSIGNED_LOCATION && !tx.quarantined) {
      plan.alreadyScoped.push({ id: String(tx._id), invoiceNumber, locationId: tx.locationId });
      continue;
    }
    if (SNAPSHOT_INVOICES.has(invoiceNumber)) {
      plan.assignSnapshot.push({ id: String(tx._id), invoiceNumber, customer: tx.customer });
      continue;
    }
    if (isAprilHayatRow(tx, invoiceNumber)) {
      plan.quarantineApril.push({ id: String(tx._id), invoiceNumber, customer: tx.customer, amount: tx.amount });
      continue;
    }
    plan.unmatched.push({ id: String(tx._id), invoiceNumber, customer: tx.customer, notes: tx.notes });
  }

  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry-run',
    total: rows.length,
    assignSnapshot: plan.assignSnapshot.length,
    quarantineApril: plan.quarantineApril.length,
    alreadyScoped: plan.alreadyScoped.length,
    unmatched: plan.unmatched.length,
    details: plan
  }, null, 2));

  if (!apply) {
    console.log('Dry-run only. Re-run with --apply to write. No documents were changed.');
    await mongoose.disconnect();
    return;
  }

  for (const item of plan.assignSnapshot) {
    await Transaction.updateOne(
      { _id: item.id },
      {
        $set: {
          locationId: SNAPSHOT_LOCATION_ID,
          invoiceNumber: item.invoiceNumber,
          quarantined: false
        }
      }
    );
  }

  for (const item of plan.quarantineApril) {
    const original = await Transaction.findById(item.id).lean();
    if (!original) continue;
    await QuarantinedTransaction.updateOne(
      { originalId: original._id },
      {
        $set: {
          originalId: original._id,
          reason: 'april_2026_unconfirmed_location',
          snapshot: original
        }
      },
      { upsert: true }
    );
    await Transaction.updateOne(
      { _id: item.id },
      {
        $set: {
          locationId: UNASSIGNED_LOCATION,
          invoiceNumber: item.invoiceNumber,
          quarantined: true
        }
      }
    );
  }

  for (const item of plan.unmatched) {
    const original = await Transaction.findById(item.id).lean();
    if (!original) continue;
    await QuarantinedTransaction.updateOne(
      { originalId: original._id },
      {
        $set: {
          originalId: original._id,
          reason: 'unmatched_existing_row',
          snapshot: original
        }
      },
      { upsert: true }
    );
    await Transaction.updateOne(
      { _id: item.id },
      {
        $set: {
          locationId: UNASSIGNED_LOCATION,
          invoiceNumber: item.invoiceNumber || original.invoiceNumber || null,
          quarantined: true
        }
      }
    );
  }

  const remaining = await Transaction.countDocuments({});
  console.log(`Apply complete. Transaction documents still present: ${remaining}. Nothing was deleted.`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
