function invoiceNumberOf(invoice) {
  if (!invoice) return '';
  return String(invoice.invoiceNumber || invoice.number || invoice.invoiceNo || '').trim();
}

function invoiceLocationOf(invoice) {
  if (!invoice) return '';
  return String(
    invoice.locationId
    || invoice.altId
    || invoice.location?.id
    || invoice.location?.locationId
    || ''
  ).trim();
}

function invoiceMatchesLocation(invoice, locationId) {
  const invoiceLocation = invoiceLocationOf(invoice);
  if (!invoiceLocation) {
    // Location-scoped keys can omit altId. Only trust that case for the
    // configured home location; never attach a snapshot invoice to another account.
    const homeLocation = String(process.env.GHL_LOCATION_ID || '').trim();
    return Boolean(homeLocation) && homeLocation === String(locationId);
  }
  return invoiceLocation === String(locationId);
}

async function fetchInvoiceFromGHL(invoiceNumber, locationId) {
  const GHL_API_KEY = process.env.GHL_API_KEY;
  if (!GHL_API_KEY || !invoiceNumber || !locationId) return null;

  const encodedInvoice = encodeURIComponent(invoiceNumber);
  const encodedLocation = encodeURIComponent(locationId);
  const attempts = [
    {
      url: `https://services.leadconnectorhq.com/invoices/?altId=${encodedLocation}&altType=location&search=${encodedInvoice}&limit=5&offset=0`,
      version: '2021-04-15'
    },
    {
      url: `https://services.leadconnectorhq.com/invoices/?altId=${encodedLocation}&altType=location&search=${encodedInvoice}&limit=5&offset=0`,
      version: '2021-07-28'
    },
    {
      url: `https://services.leadconnectorhq.com/invoices?altId=${encodedLocation}&altType=location&search=${encodedInvoice}&limit=5&offset=0`,
      version: '2021-04-15'
    }
  ];

  for (const attempt of attempts) {
    try {
      console.log(`🔍 Trying GHL API: ${attempt.url} (version: ${attempt.version})`);

      const response = await fetch(attempt.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${GHL_API_KEY}`,
          Version: attempt.version,
          Accept: 'application/json'
        }
      });

      if (!response.ok) {
        const errText = await response.text();
        console.log(`⚠️ Attempt failed (${response.status}): ${errText.substring(0, 200)}`);
        continue;
      }

      const data = await response.json();
      const invoices = data.invoices || data.data || [];
      console.log(`📋 Got ${invoices.length} invoices from GHL`);
      if (invoices.length === 0) continue;

      const match = invoices.find((inv) => invoiceNumberOf(inv) === String(invoiceNumber));
      if (!match) {
        console.log('⚠️ GHL returned invoices, but none matched the invoice number exactly');
        continue;
      }

      if (!invoiceMatchesLocation(match, locationId)) {
        console.log(`⚠️ Ignoring invoice ${invoiceNumber} because it belongs to another location`);
        return null;
      }

      console.log(`✅ Found invoice via API: ${match._id || match.id}`);
      return match;
    } catch (err) {
      console.log(`⚠️ Attempt error: ${err.message}`);
    }
  }

  console.log('❌ All GHL API attempts failed');
  return null;
}

async function fetchProductCollection(productId, locationId) {
  const GHL_API_KEY = process.env.GHL_API_KEY;
  if (!GHL_API_KEY || !productId || !locationId) return null;

  try {
    console.log(`🔍 Fetching product collection for: ${productId}`);

    const response = await fetch(
      `https://services.leadconnectorhq.com/products/${productId}?locationId=${encodeURIComponent(locationId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${GHL_API_KEY}`,
          Version: '2021-04-15',
          Accept: 'application/json'
        }
      }
    );

    if (!response.ok) {
      console.log(`⚠️ Product fetch failed: ${response.status}`);
      return null;
    }

    const data = await response.json();
    const product = data.product || data;
    const collectionName = product.collectionName
      || product.category
      || (product.collections && product.collections[0]?.name)
      || null;

    console.log(`📦 Product collection: ${collectionName || 'none found'}`);
    return collectionName;
  } catch (err) {
    console.log(`⚠️ Product collection fetch error: ${err.message}`);
    return null;
  }
}

module.exports = {
  fetchInvoiceFromGHL,
  fetchProductCollection,
  invoiceNumberOf,
  invoiceLocationOf,
  invoiceMatchesLocation
};
