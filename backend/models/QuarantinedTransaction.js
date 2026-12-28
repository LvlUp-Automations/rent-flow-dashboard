const mongoose = require('mongoose');

const QuarantinedTransactionSchema = new mongoose.Schema({
  originalId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    unique: true
  },
  reason: {
    type: String,
    required: true
  },
  snapshot: {
    type: mongoose.Schema.Types.Mixed,
    required: true
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('QuarantinedTransaction', QuarantinedTransactionSchema);
