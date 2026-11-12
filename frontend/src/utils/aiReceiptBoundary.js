// Current HTTP receipts use camelCase. Imported history may retain legacy
// spellings; merge restrictive flags before a saved-result form is selected.
export function normalizeAiReceiptGuardFlags(value) {
  return {
    isConsensus: ['isConsensus', 'is_consensus'].some((key) => Boolean(value?.[key])),
  };
}
