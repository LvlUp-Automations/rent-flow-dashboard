const COLLECTION_MAP = {
  'restroom trailers': 'Restroom Trailer Rental',
  'portable toilet': 'Porta Potty Rental',
  'pump services': 'Services',
  'add on services': 'Add-Ons',
  'holding tanks': 'Add-Ons'
};

function detectCategory(productName, collectionName) {
  if (collectionName) {
    const key = collectionName.toLowerCase().trim();
    if (COLLECTION_MAP[key]) return COLLECTION_MAP[key];
    for (const [pattern, category] of Object.entries(COLLECTION_MAP)) {
      if (key.includes(pattern) || pattern.includes(key)) return category;
    }
  }

  if (productName) {
    const name = productName.toLowerCase();
    if (name.includes('restroom') || name.includes('stall')) return 'Restroom Trailer Rental';
    if (name.includes('porta') || name.includes('potty') || name.includes('toilet')) return 'Porta Potty Rental';
    if (name.includes('pump') || name.includes('service') || name.includes('rv pump')) return 'Services';
    if (name.includes('generator') || name.includes('water') || name.includes('delivery') || name.includes('setup') || name.includes('add')) return 'Add-Ons';
  }

  return 'Other';
}

module.exports = { COLLECTION_MAP, detectCategory };
