const MAX_BOM_QUANTITY = 99999999999;

/**
 * Parse a BOM quantity without treating an absent value as a numeric zero.
 * Existing zero quantities require an explicit compatibility option.
 */
function parseBomQuantity(value, { allowZero = false } = {}) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  const quantity = Number(value);
  if (!Number.isFinite(quantity) || quantity < 0 || quantity > MAX_BOM_QUANTITY) return null;
  if (quantity === 0 && allowZero !== true) return null;
  return quantity;
}

module.exports = { parseBomQuantity };
