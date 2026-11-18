import { describe, expect, test } from 'vitest'
import { createDevProxyOriginRewrite } from '../vite.config.mjs'

function simulateProxyReq(apiTarget, headers) {
  let handler
  const proxy = {
    on(event, fn) {
      if (event === 'proxyReq') handler = fn
    }
  }
  const rewritten = { ...headers }
  const proxyReq = {
    setHeader(key, value) {
      rewritten[key.toLowerCase()] = value
    }
  }
  const configure = createDevProxyOriginRewrite(apiTarget)
  configure(proxy)
  handler(proxyReq, { headers })
  return rewritten
}

describe('Vite dev proxy origin alignment', () => {
  test('rewrites loopback dev Origin and Referer to target origin for same-origin requests', () => {
    const result = simulateProxyReq('http://192.168.1.251:18081', {
      origin: 'http://localhost:3000',
      referer: 'http://localhost:3000/login?redirect=%2F',
      'sec-fetch-site': 'same-origin'
    })

    expect(result.origin).toBe('http://192.168.1.251:18081')
    expect(result.referer).toBe('http://192.168.1.251:18081/login?redirect=%2F')
  })

  test('rewrites HTTPS mobile loopback dev Origin when proxying to trial server', () => {
    const result = simulateProxyReq('http://192.168.1.251:18081', {
      origin: 'https://localhost:3001',
      referer: 'https://localhost:3001/login',
      'sec-fetch-site': 'same-origin'
    })

    expect(result.origin).toBe('http://192.168.1.251:18081')
    expect(result.referer).toBe('http://192.168.1.251:18081/login')
  })

  test('preserves cross-site or external origins so backend CSRF origin guard still blocks them', () => {
    const crossSite = simulateProxyReq('http://192.168.1.251:18081', {
      origin: 'http://localhost:3000',
      referer: 'http://localhost:3000/login',
      'sec-fetch-site': 'cross-site'
    })
    expect(crossSite.origin).toBe('http://localhost:3000')
    expect(crossSite.referer).toBe('http://localhost:3000/login')

    const external = simulateProxyReq('http://192.168.1.251:18081', {
      origin: 'https://evil.example',
      referer: 'https://evil.example/attack'
    })
    expect(external.origin).toBe('https://evil.example')
    expect(external.referer).toBe('https://evil.example/attack')
  })
})
