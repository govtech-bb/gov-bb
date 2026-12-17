import { beforeAll, describe, expect, it } from 'vitest'

// #4020: a page that isn't found must not carry the homepage's title, which is
// what the browser tab, history and a screen reader announce first.
type Match = { status: string; _notFound?: boolean; error?: unknown }
type Head = (args: unknown) => { meta?: Array<Record<string, unknown>> }
let rootHead: Head
let rootHeaders: (args: unknown) => unknown

beforeAll(async () => {
  // Importing __root pulls the whole route and content graph.
  const { Route } = await import('./__root')
  rootHead = Route.options.head as unknown as Head
  rootHeaders = Route.options.headers as unknown as typeof rootHeaders
}, 60_000)

const titleOf = (matches: Match[]) =>
  rootHead({ matches }).meta?.filter((tag) => 'title' in tag)

const SITE = [{ title: 'Government Services | Government of Barbados' }]
const NOT_FOUND = [{ title: 'Page not found | Government of Barbados' }]

describe('root title (#4020)', () => {
  it('is the site title when every match loaded', () => {
    expect(
      titleOf([{ status: 'success' }, { status: 'success', _notFound: false }]),
    ).toEqual(SITE)
  })

  // The shape the router gives a 404 today: the root is the only route with a
  // notFoundComponent, so it is the boundary, marked `_notFound` while its
  // status stays 'success'.
  it('says the page was not found when the root is the not-found boundary', () => {
    expect(
      titleOf([
        { status: 'success', _notFound: true },
        { status: 'success', _notFound: false },
      ]),
    ).toEqual(NOT_FOUND)
  })

  it('says the page was not found when a deeper route is the boundary', () => {
    expect(titleOf([{ status: 'success' }, { status: 'notFound' }])).toEqual(
      NOT_FOUND,
    )
  })
})

// ADR 0146: the app's root marks any route's outage, which src/server.ts
// then turns into a 503.
describe('root headers for an api_v2 outage', () => {
  it('sends no-store and Retry-After when a route failed with an outage', async () => {
    const { apiV2Unavailable } = await import('../lib/api-v2-unavailable')
    expect(
      rootHeaders({
        matches: [
          { status: 'success' },
          { status: 'error', error: apiV2Unavailable('timeout for /a') },
        ],
      }),
    ).toEqual({ 'Cache-Control': 'no-store', 'Retry-After': '30' })
  })

  it('sends neither for another error or none', () => {
    expect(
      rootHeaders({
        matches: [{ status: 'error', error: new Error('api_v2 compile') }],
      }),
    ).toBeUndefined()
    expect(rootHeaders({ matches: [{ status: 'success' }] })).toBeUndefined()
  })
})

describe('root title for an api_v2 outage (ADR 0146)', () => {
  it('says the page is not available', async () => {
    const { apiV2Unavailable } = await import('../lib/api-v2-unavailable')
    expect(
      titleOf([
        { status: 'success' },
        { status: 'error', error: apiV2Unavailable('timeout for /a') },
      ]),
    ).toEqual([{ title: 'Page not available | Government of Barbados' }])
  })
})
