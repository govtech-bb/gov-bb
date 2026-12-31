import { describe, expect, it } from 'vitest'
import { REASONS } from './api-v2-log'
import type { ApiV2MissReason } from './api-v2-page'
import {
  apiV2Unavailable,
  isApiV2Unavailable,
  throwIfApiV2Failed,
  withUnavailableStatus,
} from './api-v2-unavailable'

const thrown = (reason: ApiV2MissReason) => {
  try {
    throwIfApiV2Failed(reason, '/a')
  } catch (error) {
    return error
  }
  return undefined
}

describe('throwIfApiV2Failed (ADR 0146)', () => {
  it.each([
    'status',
    'timeout',
    'network',
    'malformed',
    'no_target',
    'circuit_open',
  ] as const)('shows a %s miss as the unavailable page', (reason) => {
    expect(isApiV2Unavailable(thrown(reason))).toBe(true)
  })

  it.each(['compile', 'bad_redirect', 'preview_token'] as const)(
    'shows a %s miss as the error page',
    (reason) => {
      const error = thrown(reason)
      expect(error).toBeInstanceOf(Error)
      expect(isApiV2Unavailable(error)).toBe(false)
    },
  )

  it.each(['unconfigured', 'skipped', 'not_found', 'rejected'] as const)(
    'leaves a %s miss to the caller',
    (reason) => {
      expect(thrown(reason)).toBeUndefined()
    },
  )

  // Tools keep ADR 0140's fallback to their in-code data until #4079.
  it('leaves the x-content-source a tool sends for each failure as it was', () => {
    for (const reason of Object.keys(REASONS) as ApiV2MissReason[])
      if (REASONS[reason].shows)
        expect(REASONS[reason].source).toBe('static-fallback')
  })
})

describe('isApiV2Unavailable', () => {
  it("knows the browser's copy, which the router sends as the message alone", () => {
    const copy = new Error(apiV2Unavailable('timeout for /a').message)
    expect(isApiV2Unavailable(copy)).toBe(true)
  })

  it('is false for any other error, or none', () => {
    expect(isApiV2Unavailable(new Error('api_v2 compile for /a'))).toBe(false)
    expect(isApiV2Unavailable(undefined)).toBe(false)
    expect(isApiV2Unavailable('api_v2 unavailable: timeout')).toBe(false)
  })
})

describe('withUnavailableStatus', () => {
  it('makes a 500 marked with Retry-After a 503, keeping its body and headers', async () => {
    const response = withUnavailableStatus(
      new Response('page', {
        status: 500,
        headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
      }),
    )
    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('30')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.text()).toBe('page')
  })

  it.each([
    ['a 500 without Retry-After', new Response('', { status: 500 })],
    [
      'a 200 with Retry-After',
      new Response('', { status: 200, headers: { 'Retry-After': '30' } }),
    ],
  ])('leaves %s as it is', (_, response) => {
    expect(withUnavailableStatus(response)).toBe(response)
  })
})
