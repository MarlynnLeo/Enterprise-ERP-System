// AbortSignal.reason may be a DOMException, string, null or frozen Error. Use a
// writable business error so cancellation can retain the durable operation ID.
function requestAbortError(reason, recovery = {}) {
  const deadline = reason?.code === 'AI_DEADLINE_EXCEEDED';
  return Object.assign(
    new Error(deadline ? 'AI处理已达到时间上限' : '请求已取消', { cause: reason }),
    {
      code: deadline ? 'AI_DEADLINE_EXCEEDED' : 'ABORT_ERR',
      statusCode: deadline ? 503 : 409,
      ...(reason?.operationId ? { operationId: reason.operationId } : {}),
      ...(reason?.transactionCommitted !== undefined
        ? { transactionCommitted: reason.transactionCommitted }
        : {}),
      ...recovery,
    }
  );
}

function throwIfRequestAborted(signal) {
  if (signal?.aborted) throw requestAbortError(signal.reason);
}

module.exports = { requestAbortError, throwIfRequestAborted };
