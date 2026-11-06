const OPERATION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const CONFIRMATION_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const RECEIPT_TYPES = new Set([
  'material_created',
  'material_cloned',
  'bom_quantity_updated',
  'bom_material_replaced',
  'bom_material_added',
  'bom_material_deleted',
  'purchase_requisition_created',
  'purchase_requisition_deleted',
]);

export const isAiOperationId = (value) =>
  typeof value === 'string' && OPERATION_ID_PATTERN.test(value);
export const isAiConfirmationToken = (value) =>
  typeof value === 'string' && CONFIRMATION_TOKEN_PATTERN.test(value);

export function isAiOperationPreview(result) {
  return (
    result?.type === 'mutation_preview' &&
    result.success === true &&
    result.executed === false &&
    result.requiresUserAction === true &&
    isAiOperationId(result.operationId) &&
    isAiConfirmationToken(result.confirmationToken) &&
    typeof result.expiresAt === 'string' &&
    Number.isFinite(Date.parse(result.expiresAt))
  );
}

export function isAiOperationNotExecuted(result, operationId = result?.operationId) {
  return (
    isAiOperationId(operationId) &&
    result?.operationId === operationId &&
    result.type === 'operation_not_executed' &&
    result.code === 'OPERATION_NOT_EXECUTED' &&
    result.success === false &&
    result.executed === false &&
    result.requiresUserAction === false &&
    result.transactionCommitted === false &&
    !Object.hasOwn(result, 'confirmationToken') &&
    !Object.hasOwn(result, 'expiresAt')
  );
}

export function isAiOperationReceipt(result, operationId) {
  if (!isAiOperationId(operationId) || result?.operationId !== operationId) return false;
  if (isAiOperationPreview(result)) return true;
  if (isAiOperationNotExecuted(result, operationId)) return true;
  return (
    result?.success === true &&
    result.executed === true &&
    RECEIPT_TYPES.has(result.type) &&
    !Object.hasOwn(result, 'confirmationToken') &&
    !Object.hasOwn(result, 'expiresAt')
  );
}
