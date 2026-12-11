const LEGACY_AI_OPERATION_PREFIX = 'erp-ai-operation:';

export function clearAiOperationSession() {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const keysToRemove = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key && key.startsWith(LEGACY_AI_OPERATION_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted browser storage environments
  }
}
