const mongoose = require('mongoose');

const TransactionSchema = new mongoose.Schema({
  date: {
    type: Date,
    default: Date.now
  },
  amount: {
    type: Number,
    default: null
  },
  type: {
    type: String,
    default: null
  },
  product: {
    type: String,
    default: null
  },
  customer: {
    type: String,
    default: null
  },
  notes: {
    type: String,
    default: null
  },
  status: {
    type: String,
    default: null
  },
  locationId: {
    type: String,
    default: null,
    index: true
  },
  invoiceNumber: {
    type: String,
    default: null
  },
  quarantined: {
    type: Boolean,
    default: false,
    index: true
  }
}, {
  timestamps: true
});

TransactionSchema.index({ locationId: 1, date: -1 });
TransactionSchema.index(
  { locationId: 1, invoiceNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      invoiceNumber: { $type: 'string', $gt: '' },
      quarantined: false
    }
  }
);

module.exports = mongoose.model('Transaction', TransactionSchema);
