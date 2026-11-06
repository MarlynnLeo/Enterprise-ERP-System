import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { ResponseHandler } = require('../../../backend/src/utils/responseHandler')

/** Use the actual HTTP boundary when a fixture originates from snake case DB rows. */
export function backendApiResponse(data) {
  let body
  ResponseHandler.success({
    status() { return this },
    json(value) { body = value },
  }, data)
  return { data: body.data }
}
