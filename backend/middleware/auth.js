const {
  getWebhookSecret,
  normalizeLocationId,
  safeEqual,
  verifyLocationToken
} = require('../lib/locationToken');

function readLocationCredentials(req) {
  const headerLocation = req.get('X-Location-Id');
  const queryLocation = req.query.locationId || req.query.location_id || req.query.id;
  const locationId = normalizeLocationId(headerLocation || queryLocation || '');

  const headerToken = req.get('X-Location-Token');
  const auth = req.get('Authorization') || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const token = String(headerToken || req.query.token || bearer || '').trim();

  return { locationId, token };
}

function requireLocationAuth(req, res, next) {
  const { locationId, token } = readLocationCredentials(req);

  if (!locationId || !token) {
    return res.status(401).json({
      success: false,
      message: 'Missing location token'
    });
  }

  if (!verifyLocationToken(locationId, token)) {
    return res.status(401).json({
      success: false,
      message: 'Invalid location token'
    });
  }

  req.locationId = locationId;
  next();
}

function readWebhookSecret(req) {
  const headerSecret = req.get('X-Webhook-Secret');
  const apiKey = req.get('X-API-Key');
  const auth = req.get('Authorization') || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  return String(headerSecret || apiKey || bearer || req.query.webhookSecret || '').trim();
}

function requireWebhookAuth(req, res, next) {
  const expected = getWebhookSecret();
  if (!expected) {
    return res.status(503).json({
      success: false,
      message: 'Webhook secret is not configured'
    });
  }

  const provided = readWebhookSecret(req);
  if (!provided || !safeEqual(provided, expected)) {
    return res.status(401).json({
      success: false,
      message: 'Invalid webhook secret'
    });
  }

  next();
}

module.exports = {
  readLocationCredentials,
  requireLocationAuth,
  requireWebhookAuth
};
