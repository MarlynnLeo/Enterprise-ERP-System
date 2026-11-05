const crypto = require('crypto');

function canonicalJson(value) {
  const normalize = (item) => {
    if (item instanceof Date) return item.toISOString();
    if (typeof item === 'bigint') return item.toString();
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .filter((key) => item[key] !== undefined)
          .map((key) => [key, normalize(item[key])])
      );
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

const payloadHash = (value) =>
  crypto.createHash('sha256').update(canonicalJson(value)).digest('hex');
const parseStoredJson = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
const operationError = (message, statusCode = 400, code = 'VALIDATION_ERROR') =>
  Object.assign(new Error(message), { statusCode, code });

module.exports = { canonicalJson, payloadHash, parseStoredJson, operationError };
