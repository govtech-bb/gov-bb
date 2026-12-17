import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  fetchApiV2Catalog,
  fetchApiV2CatalogEntries,
  readApiV2SearchDocuments,
} from './api-v2-site'
import type { ApiV2SearchDocument } from './api-v2-site'
import { siteCache } from './api-v2-site-cache'
import type * as SiteModule from './api-v2-site'
import { apiV2Breaker } from './api-v2-reader'

const DOCUMENT: ApiV2SearchDocument = {
  url: '/work-employment/apply-for-a-grant',
  title: 'Apply for a grant',
  description: null,
  digital: true,
  keywords: ['funding'],
  chunks: [{ heading: null, body: 'Some money.' }],
}

const ENTRY = {
  url: '/a',
  title: 'A',
  description: null,
  digital: true,
  stage: 'alpha',
}

/** What the fake api_v2 answers next. */
let reply = { status: 200, body: '' }

const requests: string[] = []

/** The `x-landing-token` each request carried. */
const tokens: (string | undefined)[] = []

let server: Server

let origin: string

const json = (status: number, body: unknown) => ({
  status,
  body: JSON.stringify(body),
})

/** Each test gets its own base, so the server cache never carries over. */
let bases = 0
const nextBase = () => `${origin}/${++bases}`

beforeAll(async () => {
  server = createServer((request, response) => {
    requests.push(request.url ?? '')
    tokens.push(request.headers['x-landing-token'] as string | undefined)
    response.writeHead(reply.status, { 'content-type': 'application/json' })
    response.end(reply.body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  // SAFETY: a TCP server listening on a host and port reports an AddressInfo.
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

afterEach(() => {
  requests.length = 0
  tokens.length = 0
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  apiV2Breaker.reset()
})

describe('fetchApiV2Catalog', () => {
  it('lists the catalog urls', async () => {
    reply = json(200, { pages: [ENTRY] })
    expect(await fetchApiV2Catalog(`${origin}/catalog-test`)).toEqual(['/a'])
    expect(requests).toEqual(['/catalog-test/catalog'])
  })

  it('lists the full catalog entries', async () => {
    reply = json(200, { pages: [ENTRY] })
    expect(await fetchApiV2CatalogEntries(nextBase())).toEqual([ENTRY])
  })

  it('shares one read with the entries', async () => {
    reply = json(200, { pages: [ENTRY] })
    const base = nextBase()
    expect(await fetchApiV2Catalog(base)).toEqual(['/a'])
    expect(await fetchApiV2CatalogEntries(base)).toEqual([ENTRY])
    expect(requests).toHaveLength(1)
  })

  // A cache declared in api-v2-site.ts is copied into the server-function
  // handler by the production build, so direct and server-function reads
  // would each hold their own (#3461). This pins the cache to its own module.
  it('caches in the shared site cache module', async () => {
    reply = json(200, { pages: [ENTRY] })
    const base = nextBase()
    await fetchApiV2Catalog(base)
    expect(siteCache.getQueryData(['/catalog', base])).toEqual([ENTRY])
  })

  it('serves the last good entries when a later read fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = nextBase()

    reply = json(200, { pages: [ENTRY] })
    await fetchApiV2CatalogEntries(base)
    vi.advanceTimersByTime(61_000)
    reply = json(503, {})
    expect(await fetchApiV2CatalogEntries(base)).toEqual([ENTRY])
    expect(requests).toHaveLength(2)
  })

  it('is empty without reading anything when api_v2 is not configured', async () => {
    expect(await fetchApiV2Catalog(null)).toEqual([])
    expect(requests).toEqual([])
  })

  // #4337: /services shows the unavailable page, never an empty list.
  it('is null when a read fails with no entries kept, and asks again next time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = nextBase()
    reply = json(503, {})
    expect(await fetchApiV2CatalogEntries(base)).toBeNull()
    reply = json(200, { pages: [ENTRY] })
    expect(await fetchApiV2CatalogEntries(base)).toEqual([ENTRY])
    expect(requests).toHaveLength(2)
  })

  it('gives the sitemap no urls when a read fails with none kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    reply = json(503, {})
    expect(await fetchApiV2Catalog(nextBase())).toEqual([])
  })
})

describe('landing token (#3129)', () => {
  it('sends it with both reads', async () => {
    reply = json(200, { pages: [], documents: [] })
    await fetchApiV2Catalog(nextBase(), fetch, 'landing-secret')
    await readApiV2SearchDocuments(nextBase(), fetch, 'landing-secret')
    expect(tokens).toEqual(['landing-secret', 'landing-secret'])
  })
})

describe('readApiV2SearchDocuments', () => {
  it('parses the search documents, fresh for a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    reply = json(200, { documents: [DOCUMENT] })
    expect(await readApiV2SearchDocuments(nextBase())).toEqual({
      documents: [DOCUMENT],
      freshForMs: 60_000,
    })
  })

  // #4337: search shows the unavailable page, not the static pages alone.
  it.each([
    ['a 500', json(500, {})],
    ['a malformed body', json(200, { documents: [{ url: 1 }] })],
  ])(
    'is null after %s on a cold cache, held for no time',
    async (_, response) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      reply = response
      expect(await readApiV2SearchDocuments(nextBase())).toEqual({
        documents: null,
        freshForMs: 0,
      })
    },
  )

  it('is null after a network error on a cold cache', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchImpl = vi.fn(async () => {
      throw new Error('down')
    })
    expect(
      (await readApiV2SearchDocuments(nextBase(), fetchImpl)).documents,
    ).toBeNull()
  })

  it('asks again at once after a failure with nothing kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = nextBase()
    reply = json(503, {})
    await readApiV2SearchDocuments(base)
    reply = json(200, { documents: [DOCUMENT] })
    expect((await readApiV2SearchDocuments(base)).documents).toEqual([DOCUMENT])
    expect(requests).toHaveLength(2)
  })

  it('reads again only once a minute has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    reply = json(200, { documents: [DOCUMENT] })
    const base = nextBase()

    await readApiV2SearchDocuments(base)
    vi.advanceTimersByTime(59_000)
    expect(await readApiV2SearchDocuments(base)).toEqual({
      documents: [DOCUMENT],
      freshForMs: 1_000,
    })
    expect(requests).toHaveLength(1)

    vi.advanceTimersByTime(2_000)
    await readApiV2SearchDocuments(base)
    expect(requests).toHaveLength(2)
  })

  it('serves the last good documents when a later read fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = nextBase()

    reply = json(200, { documents: [DOCUMENT] })
    await readApiV2SearchDocuments(base)
    vi.advanceTimersByTime(61_000)
    reply = json(503, {})
    expect((await readApiV2SearchDocuments(base)).documents).toEqual([DOCUMENT])
    expect(requests).toHaveLength(2)
  })
})

describe('loadApiV2SearchDocuments', () => {
  /** A fresh module per test: its browser memo is module state. */
  let site: typeof SiteModule

  // Vitest runs as the server; these read as the browser unless a test says.
  beforeEach(async () => {
    vi.resetModules()
    site = await import('./api-v2-site')
    vi.stubEnv('SSR', false)
    vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  /** The server function's handler against the fake api_v2, as the browser calls it. */
  const read = () => site.readApiV2SearchDocuments(origin)

  it('is empty without a read when api_v2 is unset', async () => {
    vi.stubEnv('VITE_API_V2_URL', '')
    const unread = vi.fn(read)
    expect(await site.loadApiV2SearchDocuments(unread)).toEqual([])
    expect(unread).not.toHaveBeenCalled()
  })

  it('serves api_v2 documents, sharing one read while they are fresh', async () => {
    reply = json(200, { documents: [DOCUMENT] })
    const first = await site.loadApiV2SearchDocuments(read)
    expect(first).toEqual([DOCUMENT])

    vi.advanceTimersByTime(59_999)
    expect(await site.loadApiV2SearchDocuments(read)).toBe(first)
    expect(requests).toHaveLength(1)

    reply = json(200, { documents: [] })
    vi.advanceTimersByTime(1)
    expect(await site.loadApiV2SearchDocuments(read)).toEqual([])
    expect(requests).toHaveLength(2)
  })

  it('reads again when the server copy expires, not a minute after the browser asked', async () => {
    reply = json(200, { documents: [DOCUMENT] })
    await read()

    vi.advanceTimersByTime(59_000)
    expect(await site.loadApiV2SearchDocuments(read)).toEqual([DOCUMENT])
    expect(requests).toHaveLength(1)

    reply = json(200, { documents: [] })
    vi.advanceTimersByTime(999)
    expect(await site.loadApiV2SearchDocuments(read)).toEqual([DOCUMENT])
    vi.advanceTimersByTime(1)
    expect(await site.loadApiV2SearchDocuments(read)).toEqual([])
    expect(requests).toHaveLength(2)
  })

  it('is null after a failed first read, and reads again at once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    reply = json(503, {})
    expect(await site.loadApiV2SearchDocuments(read)).toBeNull()

    reply = json(200, { documents: [DOCUMENT] })
    expect(await site.loadApiV2SearchDocuments(read)).toEqual([DOCUMENT])
  })

  it('is null when the server function fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      await site.loadApiV2SearchDocuments(() =>
        Promise.reject(new Error('down')),
      ),
    ).toBeNull()
  })

  it('reads every time on the server, behind its own cache', async () => {
    vi.stubEnv('SSR', true)
    reply = json(200, { documents: [DOCUMENT] })
    const counted = vi.fn(read)
    expect(await site.loadApiV2SearchDocuments(counted)).toEqual([DOCUMENT])
    expect(await site.loadApiV2SearchDocuments(counted)).toEqual([DOCUMENT])
    expect(counted).toHaveBeenCalledTimes(2)
    expect(requests).toHaveLength(1)
  })
})
