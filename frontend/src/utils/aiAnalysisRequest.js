import { API_CONFIG } from '@/config/app'

// Share the backend's 90-second analysis budget. A shorter HTTP timeout also
// shortens server work, leaving time for its final timeout response.
export const AI_ANALYSIS_TIMEOUT_MS = 90000

export const withAIAnalysisRequestConfig = (config = {}) => {
  const requested = Number(config.timeout ?? API_CONFIG.longTimeoutMs)
  const timeout = Number.isFinite(requested) && requested > 0 ? requested : 120000
  return {
    ...config,
    timeout,
    // Provider retries already consume the backend's shared total deadline.
    retry: 0,
    headers: {
      ...config.headers,
      'X-AI-Timeout-Ms': Math.max(1, Math.min(AI_ANALYSIS_TIMEOUT_MS, timeout - 1000)),
    },
  }
}
