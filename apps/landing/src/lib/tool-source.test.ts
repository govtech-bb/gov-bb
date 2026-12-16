import { describe, expect, it } from 'vitest'
import { REASONS } from './api-v2-log'
import { readSource, toolHeaders, weakestSource } from './tool-source'

describe('readSource', () => {
  it('gives an answered read as api_v2', () => {
    expect(readSource({ kind: 'ok', value: {}, cacheControl: null })).toBe(
      'api_v2',
    )
  })

  it.each([
    ['not_found', 'static'],
    ['rejected', 'static'],
    ['status', 'static-fallback'],
    ['malformed', 'static-fallback'],
    ['timeout', 'static-fallback'],
    ['network', 'static-fallback'],
    ['circuit_open', 'static-fallback'],
  ] as const)('gives a %s miss as %s, as REASONS does', (reason, source) => {
    expect(readSource({ kind: 'miss', reason })).toBe(source)
    expect(REASONS[reason].source).toBe(source)
  })
})

describe('weakestSource', () => {
  it('is api_v2 only when every source is', () => {
    expect(weakestSource('api_v2', 'api_v2')).toBe('api_v2')
    expect(weakestSource()).toBe('api_v2')
  })

  it('ranks a failure over a kept copy over in-code data', () => {
    expect(weakestSource('api_v2', 'api_v2-stale')).toBe('api_v2-stale')
    expect(weakestSource('static', 'api_v2-stale')).toBe('static')
    expect(weakestSource('static-fallback', 'static', 'api_v2')).toBe(
      'static-fallback',
    )
  })
})

describe('toolHeaders', () => {
  it('sends the weaker of the gate and the loader sources', () => {
    expect(toolHeaders('api_v2', 'static-fallback')).toEqual({
      'x-content-source': 'static-fallback',
    })
    expect(toolHeaders('api_v2-stale', 'api_v2')).toEqual({
      'x-content-source': 'api_v2-stale',
    })
  })

  it('uses whichever one a route has', () => {
    expect(toolHeaders(undefined, 'api_v2')).toEqual({
      'x-content-source': 'api_v2',
    })
    expect(toolHeaders('static', undefined)).toEqual({
      'x-content-source': 'static',
    })
  })

  it('sends nothing when the route has neither, as on an error', () => {
    expect(toolHeaders(undefined, undefined)).toBeUndefined()
  })
})
