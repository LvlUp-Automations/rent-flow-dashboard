function scopedFilter(locationId, extra = {}) {
  return {
    locationId,
    quarantined: { $ne: true },
    ...extra
  };
}

function publicTransactionFields(body = {}) {
  const allowed = ['date', 'amount', 'type', 'product', 'customer', 'notes', 'status', 'invoiceNumber'];
  const next = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(body, key)) next[key] = body[key];
  }
  return next;
}

module.exports = { scopedFilter, publicTransactionFields };
