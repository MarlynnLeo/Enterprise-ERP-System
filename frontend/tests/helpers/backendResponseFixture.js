import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { ResponseHandler } = require('../../../backend/src/utils/responseHandler')

// Exercise the same output mapping and axios envelope unwrapping as the real API.
export function backendApiResponse(data) {
  let body
  ResponseHandler.success({
    status() { return this },
    json(value) { body = value },
  }, data)
  return { data: body.data }
}
