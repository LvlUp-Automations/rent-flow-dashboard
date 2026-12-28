const mongoose = require('mongoose');

const QuarantinedWebhookSchema = new mongoose.Schema({
  reason: {
    type: String,
    required: true
  },
  payload: {
    type: mongoose.Schema.Types.Mixed,
    required: true
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('QuarantinedWebhook', QuarantinedWebhookSchema);
