const crypto = require('crypto');

const UNASSIGNED_LOCATION = 'unassigned';

function getDashboardSecret() {
  return process.env.DASHBOARD_TOKEN_SECRET || '';
}

function getWebhookSecret() {
  return process.env.WEBHOOK_SECRET || '';
}

function normalizeLocationId(value) {
  if (value == null) return '';
  return String(value).trim();
}

function isUsableLocationId(locationId) {
  const id = normalizeLocationId(locationId);
  if (!id) return false;
  if (id === UNASSIGNED_LOCATION) return false;
  if (id.includes('{{') || id.includes('}}')) return false;
  return /^[A-Za-z0-9_-]{6,64}$/.test(id);
}

function signLocationId(locationId, secret = getDashboardSecret()) {
  const id = normalizeLocationId(locationId);
  if (!secret || !id) return '';
  return crypto.createHmac('sha256', secret).update(id).digest('hex');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, Buffer.alloc(left.length));
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function verifyLocationToken(locationId, token, secret = getDashboardSecret()) {
  if (!secret) return false;
  if (!isUsableLocationId(locationId)) return false;
  const expected = signLocationId(locationId, secret);
  return safeEqual(expected, String(token || '').trim().toLowerCase());
}

function extractLocationIdFromPayload(body = {}) {
  return normalizeLocationId(
    body.locationId
    || body.location_id
    || body.locationID
    || (body.location && (body.location.id || body.location.locationId))
    || ''
  );
}

function extractInvoiceNumberFromNotes(notes) {
  const match = String(notes || '').match(/Invoice\s*#\s*([A-Za-z0-9-]+)/i);
  return match ? match[1] : '';
}

module.exports = {
  UNASSIGNED_LOCATION,
  getDashboardSecret,
  getWebhookSecret,
  normalizeLocationId,
  isUsableLocationId,
  signLocationId,
  safeEqual,
  verifyLocationToken,
  extractLocationIdFromPayload,
  extractInvoiceNumberFromNotes
};
