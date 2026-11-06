// Budget and 8D analysis share one deadline across data reads, throttling,
// provider attempts and retry backoff. No late settlement may start new work.
const AI_ANALYSIS_TIMEOUT_MS = 90000;

function deadlineError() {
  return Object.assign(new Error('AI分析超过总等待时间，请稍后重试'), {
    name: 'AIAnalysisDeadlineError',
    code: 'AI_DEADLINE_EXCEEDED',
    errorCode: 'AI_DEADLINE_EXCEEDED',
    httpStatus: 504,
  });
}

function cancellationError() {
  return Object.assign(new Error('AI分析已取消'), {
    name: 'AbortError',
    code: 'ABORT_ERR',
    errorCode: 'AI_REQUEST_CANCELLED',
    httpStatus: 499,
  });
}

class AIAnalysisRequestContext {
  constructor({ timeoutMs, deadline, signal } = {}) {
    const startedAt = Date.now();
    this.deadline = Math.min(
      startedAt + AI_ANALYSIS_TIMEOUT_MS,
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? startedAt + timeoutMs : Infinity,
      Number.isFinite(deadline) ? deadline : Infinity
    );
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.callerSignal = signal;
    this.onCallerAbort = () => this.controller.abort(cancellationError());
    if (signal?.aborted) this.onCallerAbort();
    else signal?.addEventListener('abort', this.onCallerAbort, { once: true });
    this.timer = setTimeout(
      () => this.controller.abort(deadlineError()),
      Math.max(0, this.deadline - startedAt)
    );
    this.timer.unref?.();
  }

  static from(options = {}) {
    return options instanceof AIAnalysisRequestContext
      ? options
      : new AIAnalysisRequestContext(options);
  }

  static forHttp(req, res) {
    const value = Number(req.get?.('X-AI-Timeout-Ms') ?? req.headers?.['x-ai-timeout-ms']);
    const context = new AIAnalysisRequestContext({ timeoutMs: value });
    const onAborted = () => context.controller.abort(cancellationError());
    const onClosed = () => {
      if (!res.writableEnded && !res.finished) onAborted();
    };
    req.once?.('aborted', onAborted);
    res.once?.('close', onClosed);
    context.removeHttpListeners = () => {
      req.removeListener?.('aborted', onAborted);
      res.removeListener?.('close', onClosed);
    };
    if (req.aborted || res.destroyed) onAborted();
    return context;
  }

  assertActive() {
    if (this.signal.aborted) throw this.signal.reason;
    if (Date.now() >= this.deadline) {
      this.controller.abort(deadlineError());
      throw this.signal.reason;
    }
  }

  remainingMs() {
    this.assertActive();
    return Math.max(1, this.deadline - Date.now());
  }

  run(operation) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (callback, value) => {
        if (settled) return;
        settled = true;
        this.signal.removeEventListener('abort', onAbort);
        callback(value);
      };
      const onAbort = () => settle(reject, this.signal.reason);
      try {
        this.assertActive();
        this.signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(operation()).then(
          (value) => {
            try {
              this.assertActive();
              settle(resolve, value);
            } catch (error) {
              settle(reject, error);
            }
          },
          (error) => settle(reject, error)
        );
      } catch (error) {
        settle(reject, error);
      }
    });
  }

  sleep(ms) {
    const delay = Math.min(Math.max(0, ms), this.remainingMs());
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        this.signal.removeEventListener('abort', onAbort);
        reject(this.signal.reason);
      };
      const timer = setTimeout(() => {
        this.signal.removeEventListener('abort', onAbort);
        try {
          this.assertActive();
          resolve();
        } catch (error) {
          reject(error);
        }
      }, delay);
      this.signal.addEventListener('abort', onAbort, { once: true });
      if (this.signal.aborted) onAbort();
    });
  }

  dispose() {
    clearTimeout(this.timer);
    this.callerSignal?.removeEventListener('abort', this.onCallerAbort);
    this.removeHttpListeners?.();
  }
}

module.exports = { AIAnalysisRequestContext, AI_ANALYSIS_TIMEOUT_MS };
