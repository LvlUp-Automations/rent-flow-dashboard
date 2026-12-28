const express = require('express');
const router = express.Router();
const Transaction = require('../models/Transaction');
const QuarantinedWebhook = require('../models/QuarantinedWebhook');
const { requireLocationAuth, requireWebhookAuth } = require('../middleware/auth');
const { scopedFilter, publicTransactionFields } = require('../lib/scope');
const { detectCategory } = require('../lib/categories');
const { fetchInvoiceFromGHL, fetchProductCollection } = require('../lib/ghl');
const {
  extractLocationIdFromPayload,
  isUsableLocationId,
  UNASSIGNED_LOCATION
} = require('../lib/locationToken');

function parseAmount(value) {
  if (value == null || value === '') return null;
  const amount = parseFloat(String(value).replace(/[$,]/g, ''));
  return Number.isFinite(amount) ? amount : null;
}

async function quarantineWebhook(reason, payload) {
  try {
    await QuarantinedWebhook.create({ reason, payload });
  } catch (err) {
    console.error('Failed to quarantine webhook payload:', err.message);
  }
}

// GET /api/transactions - Get all for the authenticated location
router.get('/', requireLocationAuth, async (req, res) => {
  try {
    const { startDate, endDate, type, product, status, limit = 50, page = 1 } = req.query;
    const filter = scopedFilter(req.locationId);
    if (startDate && endDate) {
      filter.date = { $gte: new Date(startDate), $lte: new Date(endDate) };
    }
    if (type) filter.type = type;
    if (product) filter.product = product;
    if (status) filter.status = status;
    const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    const total = await Transaction.countDocuments(filter);
    const transactions = await Transaction.find(filter)
      .sort({ date: -1 })
      .limit(parseInt(limit, 10))
      .skip(skip);
    res.json({
      success: true,
      data: transactions,
      pagination: {
        total,
        page: parseInt(page, 10),
        pages: Math.ceil(total / parseInt(limit, 10))
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err.message });
  }
});

// GET /api/transactions/export - CSV of this location only
router.get('/export', requireLocationAuth, async (req, res) => {
  try {
    const { startDate, endDate, type, product, status } = req.query;
    const filter = scopedFilter(req.locationId);
    if (startDate && endDate) {
      filter.date = { $gte: new Date(startDate), $lte: new Date(endDate) };
    }
    if (type) filter.type = type;
    if (product) filter.product = product;
    if (status) filter.status = status;

    const transactions = await Transaction.find(filter).sort({ date: -1 });
    const header = ['Date', 'Customer', 'Product', 'Category', 'Amount', 'Status'];
    const rows = transactions.map((tx) => [
      tx.date ? new Date(tx.date).toISOString() : '',
      tx.customer || '',
      tx.product || '',
      tx.type || '',
      tx.amount == null ? '' : Number(tx.amount).toFixed(2),
      tx.status || ''
    ]);
    const csv = [header, ...rows]
      .map((cols) => cols.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rent-flow-transactions.csv"');
    res.send(csv);
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err.message });
  }
});

// POST /api/transactions/from-invoice - Auto-create from GHL webhook
router.post('/from-invoice', requireWebhookAuth, async (req, res) => {
  try {
    const locationId = extractLocationIdFromPayload(req.body);
    const { invoiceNumber, customer, amount, title, date, status, type, notes } = req.body;

    if (!isUsableLocationId(locationId)) {
      await quarantineWebhook('missing_or_invalid_location', req.body);
      return res.status(400).json({
        success: false,
        quarantined: true,
        message: 'locationId is required'
      });
    }

    if (!invoiceNumber && !amount) {
      return res.status(400).json({ success: false, message: 'Invoice number or amount is required' });
    }

    const normalizedInvoice = invoiceNumber ? String(invoiceNumber).trim() : '';

    if (normalizedInvoice) {
      const existing = await Transaction.findOne(scopedFilter(locationId, {
        invoiceNumber: normalizedInvoice
      }));
      if (existing) {
        return res.status(200).json({
          success: true,
          message: 'Invoice already synced',
          data: existing,
          duplicate: true
        });
      }
    }

    let invoice = null;
    if (normalizedInvoice) {
      invoice = await fetchInvoiceFromGHL(normalizedInvoice, locationId);
    }

    let txData = {};

    if (invoice) {
      console.log('📦 Using GHL API data');

      let apiAmount = invoice.total || invoice.amount || invoice.amountPaid || invoice.totalAmount || 0;
      if (apiAmount > 10000) apiAmount = apiAmount / 100;
      apiAmount = parseFloat(String(apiAmount).replace(/[$,]/g, ''));

      const apiCustomer = invoice.contactName
        || invoice.contactDetails?.name
        || invoice.contact?.name
        || (invoice.contact?.firstName ? `${invoice.contact.firstName} ${invoice.contact.lastName || ''}`.trim() : null)
        || (invoice.contactDetails?.firstName ? `${invoice.contactDetails.firstName} ${invoice.contactDetails.lastName || ''}`.trim() : null)
        || invoice.businessDetails?.name
        || 'Unknown Customer';

      const items = invoice.invoiceItems || invoice.items || invoice.lineItems || [];
      const firstItem = items[0] || {};
      const apiProduct = firstItem.name || firstItem.description || firstItem.title || firstItem.productName
        || invoice.name
        || invoice.title
        || `Invoice #${normalizedInvoice}`;

      let collectionName = null;
      if (firstItem.productId) {
        collectionName = await fetchProductCollection(firstItem.productId, locationId);
      }

      const apiType = detectCategory(apiProduct, collectionName);

      let apiStatus = 'Pending';
      const invStatus = (invoice.status || '').toLowerCase();
      if (invStatus === 'paid' || invStatus === 'completed') apiStatus = 'Completed';
      else if (invStatus === 'refunded' || invStatus === 'void') apiStatus = 'Refunded';

      txData = {
        date: invoice.createdAt || invoice.issueDate || invoice.dueDate || new Date(),
        customer: apiCustomer,
        product: apiProduct,
        type: apiType,
        amount: apiAmount,
        status: apiStatus,
        notes: `Auto-synced from Invoice #${normalizedInvoice}`,
        invoiceNumber: normalizedInvoice,
        locationId,
        quarantined: false
      };
    } else {
      console.log('📦 GHL API unavailable or not valid for this location, using webhook data');

      const webhookAmount = parseAmount(amount) || 0;
      const webhookType = type || detectCategory(title, null);

      txData = {
        date: date ? new Date(date) : new Date(),
        customer: customer || 'Unknown Customer',
        product: title || `Invoice #${normalizedInvoice || 'N/A'}`,
        type: webhookType,
        amount: webhookAmount,
        status: status || 'Completed',
        notes: notes || `Auto-synced from Invoice #${normalizedInvoice || 'N/A'}`,
        invoiceNumber: normalizedInvoice || null,
        locationId,
        quarantined: false
      };
    }

    if (!txData.amount || isNaN(txData.amount) || txData.amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or zero amount',
        raw: { amount: txData.amount, source: invoice ? 'API' : 'webhook' }
      });
    }

    const tx = new Transaction(txData);
    await tx.save();

    console.log(`✅ Transaction saved: $${tx.amount} - ${tx.customer} - ${tx.product} [${tx.type}] @ ${locationId} (via ${invoice ? 'API' : 'webhook'})`);

    res.status(201).json({
      success: true,
      data: tx,
      source: invoice ? 'ghl_api' : 'webhook_data',
      message: `Transaction created from Invoice #${normalizedInvoice}`
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const locationId = extractLocationIdFromPayload(req.body);
      const invoiceNumber = req.body.invoiceNumber ? String(req.body.invoiceNumber).trim() : '';
      const existing = await Transaction.findOne(scopedFilter(locationId, { invoiceNumber }));
      return res.status(200).json({
        success: true,
        message: 'Invoice already synced',
        data: existing,
        duplicate: true
      });
    }
    console.error('❌ Invoice sync error:', err);
    res.status(500).json({ success: false, message: 'Invoice sync failed', error: err.message });
  }
});

// GET /api/transactions/:id - Get single
router.get('/:id', requireLocationAuth, async (req, res) => {
  try {
    const tx = await Transaction.findOne(scopedFilter(req.locationId, { _id: req.params.id }));
    if (!tx) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, data: tx });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err.message });
  }
});

// POST /api/transactions - Create new (manual or from frontend)
router.post('/', requireLocationAuth, async (req, res) => {
  try {
    const payload = publicTransactionFields(req.body);
    if (payload.amount) payload.amount = parseAmount(payload.amount);
    payload.locationId = req.locationId;
    payload.quarantined = false;
    if (payload.invoiceNumber) payload.invoiceNumber = String(payload.invoiceNumber).trim();
    const tx = new Transaction(payload);
    await tx.save();
    res.status(201).json({ success: true, data: tx, message: 'Transaction created' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Validation error', error: err.message });
  }
});

// PUT /api/transactions/:id - Update
router.put('/:id', requireLocationAuth, async (req, res) => {
  try {
    const updates = publicTransactionFields(req.body);
    if (updates.amount) updates.amount = parseAmount(updates.amount);
    const tx = await Transaction.findOneAndUpdate(
      scopedFilter(req.locationId, { _id: req.params.id }),
      updates,
      { new: true, runValidators: true }
    );
    if (!tx) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, data: tx, message: 'Transaction updated' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Validation error', error: err.message });
  }
});

// DELETE /api/transactions/:id - Delete
router.delete('/:id', requireLocationAuth, async (req, res) => {
  try {
    const tx = await Transaction.findOneAndDelete(scopedFilter(req.locationId, { _id: req.params.id }));
    if (!tx) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, message: 'Transaction deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err.message });
  }
});

module.exports = router;
module.exports.UNASSIGNED_LOCATION = UNASSIGNED_LOCATION;
