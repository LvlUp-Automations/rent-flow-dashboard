const express = require('express');
const router = express.Router();
const { requireWebhookAuth } = require('../middleware/auth');
const {
  extractLocationIdFromPayload,
  getDashboardSecret,
  isUsableLocationId,
  signLocationId
} = require('../lib/locationToken');

function mintToken(req, res) {
  if (!getDashboardSecret()) {
    return res.status(503).json({
      success: false,
      message: 'Dashboard token secret is not configured'
    });
  }

  const locationId = extractLocationIdFromPayload({
    ...req.query,
    ...req.body
  });

  if (!isUsableLocationId(locationId)) {
    return res.status(400).json({
      success: false,
      message: 'locationId is required'
    });
  }

  const token = signLocationId(locationId);
  return res.json({
    success: true,
    locationId,
    token,
    customValueName: 'dashboard_token',
    customValueKey: '{{custom_values.dashboard_token}}'
  });
}

// POST /api/dashboard-token - Mint the embed token for one GHL location.
// Auth: X-Webhook-Secret. Used by the onboarding Custom Webhook.
router.post('/', requireWebhookAuth, mintToken);
router.get('/', requireWebhookAuth, mintToken);

module.exports = router;
