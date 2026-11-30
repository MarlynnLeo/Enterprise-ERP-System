const SESSION_KEY = 'erp-ai-operation:session';
const RECORDS_PREFIX = 'erp-ai-operation:records:';

export function isAiSessionRevoked(previousOwner, currentOwner) {
  if (!previousOwner || previousOwner === currentOwner) return false;
  try {
    const before = JSON.parse(previousOwner);
    const next = JSON.parse(currentOwner);
    if (!Array.isArray(before) || !Array.isArray(next)) return true;
    return (before[0] !== null && before[0] !== next[0]) || (before[1] && (before[2] || !next[1]));
  } catch {
    return true;
  }
}

export function clearAiOperationSession() {
  try {
    const storage = globalThis.sessionStorage;
    const keys = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key === SESSION_KEY || key?.startsWith(RECORDS_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => storage.removeItem(key));
  } catch {
    // Only obsolete recovery keys remain here; current history is server-owned.
  }
}
