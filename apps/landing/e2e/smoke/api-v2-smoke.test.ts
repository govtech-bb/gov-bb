import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PINNED_PAGES,
  TOOL_PAGES,
  contentSourceProblem,
  featureRouteUrls,
  gatedForms,
  gatedPages,
  pagesToCheck,
  previewCookie,
  previewPageUrls,
  readSmokeEnv,
  routeFileUrl,
  startChain,
  startChains,
  startLinks,
  toolAudience,
  toolUrl,
} from './api-v2-smoke'
import type { ApiV2Page } from './api-v2-smoke'
import recorded from './fixtures/api-v2-sandbox.json'

const API = 'https://api-v2.test'
const BIRTH = '/family-birth-relationships/get-birth-certificate'
const SUMMER = '/work-employment/register-summer-camp'

/** A fetch that answers from the recorded sandbox api_v2, overridable per test. */
function fakeApi(
  overrides: {
    catalog?: unknown
    catalogStatus?: number
    pages?: Record<string, ApiV2Page | null>
  } = {},
) {
  const pages: Record<string, ApiV2Page | null> = {
    ...(recorded.pages as Record<string, ApiV2Page>),
    ...overrides.pages,
  }
  return async (input: string): Promise<Response> => {
    const url = new URL(input)
    if (url.pathname === '/catalog')
      return Response.json(overrides.catalog ?? recorded.catalog, {
        status: overrides.catalogStatus ?? 200,
      })
    const page = pages[url.searchParams.get('url') ?? '']
    return page
      ? Response.json(page)
      : Response.json({ error: 'not_found' }, { status: 404 })
  }
}

describe('readSmokeEnv', () => {
  it('requires every origin, with no default, keeping the api_v2 base path (#3745)', () => {
    expect(() => readSmokeEnv({})).toThrow('SMOKE_LANDING_URL is required')
    expect(
      readSmokeEnv({
        SMOKE_LANDING_URL: 'https://landing.test/',
        SMOKE_API_V2_URL: 'https://api.test/v2/',
        SMOKE_FORMS_URL: 'https://forms.test',
        SMOKE_FORMS_API_URL: 'https://forms-api.test/',
      }),
    ).toEqual({
      landing: 'https://landing.test',
      apiV2: 'https://api.test/v2',
      forms: 'https://forms.test',
      formsApi: 'https://forms-api.test',
    })
  })
})

// #3140: the x-content-source values landing sends (src/lib/api-v2-page.ts).
describe('contentSourceProblem', () => {
  it('passes only a fresh page from api_v2', () => {
    expect(contentSourceProblem(200, 'api_v2')).toBeNull()
  })

  it.each([
    // api_v2 failed and landing served a kept copy.
    [200, 'api_v2-stale', 'x-content-source: api_v2-stale'],
    // api_v2 failed with no kept copy: the unavailable page (ADR 0146).
    [503, undefined, 'HTTP 503'],
    // A tool's in-code data because its read failed (ADR 0140).
    [200, 'static-fallback', 'x-content-source: static-fallback'],
    // api_v2 unset or emptied: it answered "no page", so static served it.
    [200, 'static', 'x-content-source: static'],
    // A page rendered without the header (a landing built before #3134).
    [200, undefined, 'no x-content-source header'],
    // Neither api_v2 nor static has the page.
    [404, undefined, 'HTTP 404'],
    [301, undefined, 'HTTP 301'],
    [500, undefined, 'HTTP 500'],
  ])('fails HTTP %i with %s', (status, source, problem) => {
    expect(contentSourceProblem(status, source)).toBe(problem)
  })
})

describe('featureRouteUrls', () => {
  it('is the URL of each -meta.ts and ignores other route files', () => {
    expect(
      featureRouteUrls([
        'bank-holiday-calendar/-meta.ts',
        'bank-holiday-calendar/index.tsx',
        'health-and-emergency-services/water-outages/-meta.ts',
        'health-and-emergency-services\\find-an-emergency-shelter\\-meta.ts',
        'health-and-emergency-services/water-outages/-ui/meta.ts',
      ]),
    ).toEqual([
      '/bank-holiday-calendar',
      '/health-and-emergency-services/water-outages',
      '/health-and-emergency-services/find-an-emergency-shelter',
    ])
  })
})

const ROUTES = fileURLToPath(new URL('../../src/routes', import.meta.url))

/** The route files, relative to `src/routes`, that send a tool's x-content-source. */
const toolRouteFiles = () =>
  readdirSync(ROUTES, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx$/.test(file) && !/(^|\/)-/.test(file))
    .filter((file) =>
      readFileSync(`${ROUTES}/${file}`, 'utf8').includes('toolHeaders('),
    )

describe('TOOL_PAGES', () => {
  // #3211: a route that sends a tool's x-content-source must be smoked.
  it('lists every route that sends a tool’s x-content-source', () => {
    const sending = toolRouteFiles().map(routeFileUrl)
    expect(sending.length).toBeGreaterThan(0)
    expect([...sending].sort()).toEqual(TOOL_PAGES.map((t) => t.url).sort())
  })
})

describe('tool route headers', () => {
  // A tool sends the weakest of its gate's read and its data's. These send
  // one read only; every other tool route, a new one too, must send both.
  const ONE_READ: Record<string, 'gate' | 'data'> = {
    // The layout: its find and guidance pages send the shelters' read.
    '/health-and-emergency-services/find-an-emergency-shelter': 'gate',
    // Its feed stays on api v1.
    '/health-and-emergency-services/water-outages': 'gate',
    // No gate: landing never reads its page.
    '/bank-holiday-calendar': 'data',
  }
  const files = toolRouteFiles()

  it('names only routes that send the header', () => {
    expect(files.map(routeFileUrl)).toEqual(
      expect.arrayContaining(Object.keys(ONE_READ)),
    )
  })

  it.each(files.map((file) => [routeFileUrl(file), file]))(
    '%s sends the weakest of its reads',
    async (url, file) => {
      const { Route } = await import(`${ROUTES}/${file}`)
      const headers = Route.options.headers as (match: unknown) => unknown
      const send = (gate?: string, data?: string) =>
        headers({
          match: { context: { contentSource: gate } },
          loaderData: data && { source: data },
        })
      const sent = (source: string) => ({ 'x-content-source': source })

      const reads = ONE_READ[url] ?? 'both'
      if (reads === 'gate') {
        expect(send('static-fallback')).toEqual(sent('static-fallback'))
        expect(send('api_v2')).toEqual(sent('api_v2'))
      } else if (reads === 'data') {
        expect(send(undefined, 'static-fallback')).toEqual(
          sent('static-fallback'),
        )
        expect(send(undefined, 'api_v2')).toEqual(sent('api_v2'))
      } else {
        expect(send('api_v2', 'static-fallback')).toEqual(
          sent('static-fallback'),
        )
        expect(send('static-fallback', 'api_v2')).toEqual(
          sent('static-fallback'),
        )
        expect(send('api_v2', 'api_v2')).toEqual(sent('api_v2'))
      }
    },
  )
})

describe('routeFileUrl', () => {
  it.each([
    ['a/b/route.tsx', '/a/b'],
    ['a/b/index.tsx', '/a/b'],
    ['a/b/form.tsx', '/a/b/form'],
    ['a/$slug.tsx', '/a/$slug'],
    ['a\\b\\find.tsx', '/a/b/find'],
  ])('%s serves %s', (file, url) => {
    expect(routeFileUrl(file)).toBe(url)
  })
})

describe('toolUrl', () => {
  const records = (keys: string[]) =>
    Response.json({
      collection: { key: 'x', schema: { fields: [] } },
      records: keys.map((record_key) => ({ record_key, data: {} })),
    })
  const things = {
    url: '/x/$slug',
    page: '/x',
    slugFrom: {
      collection: 'things',
      slugs: (list: { record_key: string }[]) => list.map((r) => r.record_key),
    },
  }

  it('fills a $slug with the first slug landing renders a page for', async () => {
    const fetched: string[] = []
    const url = await toolUrl(things, API, async (input) => {
      fetched.push(input)
      return records(['first one', 'second'])
    })
    expect(url).toBe('/x/first%20one')
    expect(fetched).toEqual([`${API}/collections/things/records`])
  })

  it('leaves a url with no $slug as it is, with no request', async () => {
    const url = await toolUrl({ url: '/x/form', page: '/x' }, API, () => {
      throw new Error('no request expected')
    })
    expect(url).toBe('/x/form')
  })

  it('throws when the collection has no record, or can’t be read', async () => {
    await expect(toolUrl(things, API, async () => records([]))).rejects.toThrow(
      'no record',
    )
    await expect(
      toolUrl(things, API, async () => new Response(null, { status: 404 })),
    ).rejects.toThrow('returned 404')
    await expect(
      toolUrl(things, API, async () => Response.json({ records: [{}] })),
    ).rejects.toThrow('not a records list')
  })

  describe('the pharmacy detail page', () => {
    const pharmacy = TOOL_PAGES.find((tool) => tool.slugFrom)!
    const valid = {
      name: 'A Pharmacy',
      address: '1 Bay Street',
      type: 'private',
      'ppp-status': 'participating',
      parish: 'St. Michael',
    }
    const answer =
      (...list: { record_key: string; data: object }[]) =>
      async () =>
        Response.json({
          collection: { key: 'pharmacies', schema: { fields: [] } },
          records: list,
        })

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('skips a record landing has no page for', async () => {
      const url = await toolUrl(
        pharmacy,
        API,
        answer(
          { record_key: 'no-address', data: { ...valid, address: '' } },
          { record_key: 'good', data: valid },
        ),
      )
      expect(url).toBe(
        '/health-and-emergency-services/find-an-open-pharmacy/good',
      )
    })

    it('skips a pharmacy keyed `find`: that url opens the finder', async () => {
      const url = await toolUrl(
        pharmacy,
        API,
        answer(
          { record_key: 'find', data: valid },
          { record_key: 'good', data: valid },
        ),
      )
      expect(url).toBe(
        '/health-and-emergency-services/find-an-open-pharmacy/good',
      )
    })

    it('fails, naming the cause, when no record has a page', async () => {
      await expect(
        toolUrl(
          pharmacy,
          API,
          answer(
            { record_key: 'no-address', data: { ...valid, address: '' } },
            { record_key: 'find', data: valid },
          ),
        ),
      ).rejects.toThrow(
        'GET /collections/pharmacies/records: no record landing renders a page for',
      )
    })
  })
})

describe('toolAudience', () => {
  const tool = { url: '/x/form', page: '/x' }

  it('is public when the public catalog has the tool’s page', () => {
    expect(toolAudience(tool, new Set(['/x']), new Set(['/x']))).toBe('public')
  })

  it('is preview when only the preview catalog has it', () => {
    expect(toolAudience(tool, new Set(), new Set(['/x']))).toBe('preview')
  })

  it('is nobody when api_v2 has no page for it', () => {
    expect(toolAudience(tool, new Set(['/y']), new Set(['/y']))).toBeNull()
  })
})

describe('previewCookie', () => {
  it('gives the cookie landing sets for the token, without following its redirect', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const cookie = await previewCookie(
      'https://landing.test',
      'a b',
      async (input, init) => {
        calls.push([input, init])
        const headers = new Headers({ location: '/' })
        headers.append('set-cookie', 'other=1; Path=/')
        headers.append('set-cookie', 'preview=preview; Path=/; HttpOnly')
        return new Response(null, { status: 307, headers })
      },
    )
    expect(cookie).toBe('preview=preview')
    expect(calls).toEqual([
      ['https://landing.test/?preview=a%20b', { redirect: 'manual' }],
    ])
  })

  it('throws when landing sets none, as for a wrong token', async () => {
    await expect(
      previewCookie(
        'https://landing.test',
        'wrong',
        async () => new Response(null, { status: 307 }),
      ),
    ).rejects.toThrow('landing set no preview cookie (HTTP 307)')
  })
})

describe('pagesToCheck', () => {
  it('is the pinned pages plus the catalog, once each', async () => {
    const urls = await pagesToCheck(API, fakeApi())
    expect(urls.slice(0, PINNED_PAGES.length)).toEqual(PINNED_PAGES)
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls).toContain(SUMMER)
  })

  it('leaves out the URLs to skip', async () => {
    const urls = await pagesToCheck(API, fakeApi(), [SUMMER])
    expect(urls).not.toContain(SUMMER)
    expect(urls.slice(0, PINNED_PAGES.length)).toEqual(PINNED_PAGES)
  })

  it('fails on an empty api_v2', async () => {
    await expect(
      pagesToCheck(API, fakeApi({ catalog: { pages: [] } })),
    ).rejects.toThrow('GET /catalog listed no pages')
  })

  it('fails on a broken api_v2', async () => {
    await expect(
      pagesToCheck(API, fakeApi({ catalogStatus: 500 })),
    ).rejects.toThrow('GET /catalog returned 500')
    await expect(
      pagesToCheck(API, fakeApi({ catalog: { error: 'x' } })),
    ).rejects.toThrow('no pages array')
  })
})

// #3144: which pages must open which form.
describe('startChains', () => {
  it('follows recorded start links to the form each page is bound to', async () => {
    expect(await startChains(API, fakeApi())).toEqual([
      {
        path: [BIRTH, `${BIRTH}/start`],
        pageFormIds: ['get-birth-certificate', 'get-birth-certificate'],
        formId: 'get-birth-certificate',
      },
      {
        path: [SUMMER],
        pageFormIds: ['national-summer-camp-2025-registration'],
        formId: 'national-summer-camp-2025-registration',
      },
    ])
    // Severance pay links a calculator, not a form; register-a-birth has no
    // start link. Neither is checked.
  })

  it('fails a start step whose form_id is missing', async () => {
    const start = recorded.pages[`${BIRTH}/start`] as ApiV2Page
    const chains = await startChains(
      API,
      fakeApi({ pages: { [`${BIRTH}/start`]: { ...start, form_id: null } } }),
    )
    expect(chains[0]).toEqual({
      path: [BIRTH, `${BIRTH}/start`],
      problem: `${BIRTH}/start has a start link but no form_id`,
    })
  })

  it('fails a form page whose start step api_v2 does not serve', async () => {
    const chains = await startChains(
      API,
      fakeApi({ pages: { [`${BIRTH}/start`]: null } }),
    )
    expect(chains[0]).toEqual({
      path: [BIRTH],
      problem: `${BIRTH} links ${BIRTH}/start, which api_v2 does not serve`,
    })
  })

  it('carries a mistyped form_id through, for the walk to fail', async () => {
    const page = recorded.pages[SUMMER] as ApiV2Page
    const chains = await startChains(
      API,
      fakeApi({ pages: { [SUMMER]: { ...page, form_id: 'no-such-form' } } }),
    )
    expect(chains[1]).toEqual({
      path: [SUMMER],
      pageFormIds: ['no-such-form'],
      formId: 'no-such-form',
    })
  })
})

describe('startChain', () => {
  const page = (over: Partial<ApiV2Page>): ApiV2Page => ({
    url: '/a',
    form_id: 'form-a',
    hide_start_links: false,
    body_markdown: ':::action{target="form"}\nStart now\n:::',
    ...over,
  })

  it('skips a page that hides its start links', () => {
    const pages = new Map([['/a', page({ hide_start_links: true })]])
    expect(startChain('/a', pages)).toBeNull()
  })

  it('prefers an explicit form over the page form_id', () => {
    const pages = new Map([
      ['/a', page({ body_markdown: ':::action{form="b"}\nGo\n:::' })],
    ])
    expect(startChain('/a', pages)).toEqual({
      path: ['/a'],
      pageFormIds: ['form-a'],
      formId: 'b',
    })
  })

  it('follows a Start action to its start page before opening the form', () => {
    const pages = new Map([
      [
        '/a',
        page({
          body_markdown: ':::action{target="form" href="/a/start"}\nGo\n:::',
        }),
      ],
      ['/a/start', page({ url: '/a/start' })],
    ])
    expect(startChain('/a', pages)).toEqual({
      path: ['/a', '/a/start'],
      pageFormIds: ['form-a', 'form-a'],
      formId: 'form-a',
    })
  })

  it('reads only start links landing renders', () => {
    const body = [
      '<!-- <a data-start-link href="/old">Start now</a> -->',
      '```html',
      '<a data-start-link href="/example">Start now</a>',
      '```',
      '<a data-start-link href="/old">Start now</a>',
      '',
      ':::action{target="form"}\nStart now\n:::',
    ].join('\n')
    expect(startLinks(body)).toEqual([{}])
  })

  it('reads a Start button written as an action (#4150)', () => {
    expect(
      startLinks(
        '1. Online\n\n   :::action{target="form" href="/a/start"}\n   Go\n   :::\n\n2. Post\n\n:::action{target="form"}\nStart\n:::\n\n:::action{href="/plain"}\nRead\n:::',
      ),
    ).toEqual([{ href: '/a/start' }, {}])
  })

  it('ignores an authored off-site link', () => {
    const pages = new Map([
      [
        '/a',
        page({
          body_markdown:
            ':::action{target="form" href="https://x.test"}\nGo\n:::',
        }),
      ],
    ])
    expect(startChain('/a', pages)).toBeNull()
  })

  it('fails a loop of start links', () => {
    const pages = new Map([
      [
        '/a',
        page({ body_markdown: ':::action{target="form" href="/b"}\nGo\n:::' }),
      ],
      [
        '/b',
        page({
          url: '/b',
          body_markdown: ':::action{target="form" href="/a"}\nGo\n:::',
        }),
      ],
    ])
    expect(startChain('/a', pages)).toEqual({
      path: ['/a', '/b'],
      problem: 'start links from /a loop or run too deep',
    })
  })
})

// #3143: which pages landing must keep from the public.
describe('previewPageUrls', () => {
  const TOKEN = 'secret'
  const catalog = (urls: string[]) => ({ pages: urls.map((url) => ({ url })) })
  const api =
    (tokenStatus = 200, anonymousStatus = 200, previewOnly = ['/hidden']) =>
    async (_url: string, init?: RequestInit): Promise<Response> => {
      const token = new Headers(init?.headers).get('x-preview-token')
      if (token && token !== TOKEN)
        return Response.json({ error: 'unauthorized' }, { status: 401 })
      return token
        ? Response.json(catalog(['/a', ...previewOnly, '/b']), {
            status: tokenStatus,
          })
        : Response.json(catalog(['/a', '/b']), { status: anonymousStatus })
    }

  it('is the token catalog minus the public one', async () => {
    expect(await previewPageUrls(API, TOKEN, api())).toEqual(['/hidden'])
  })

  // #3856: landing renders feature routes itself, so they stay live in Preview.
  it('leaves out the URLs to skip', async () => {
    const preview = api(200, 200, ['/hidden', '/bank-holiday-calendar'])
    expect(
      await previewPageUrls(API, TOKEN, preview, ['/bank-holiday-calendar']),
    ).toEqual(['/hidden'])
  })

  it('fails a wrong token rather than finding nothing', async () => {
    await expect(previewPageUrls(API, 'wrong', api())).rejects.toThrow(
      'GET /catalog returned 401',
    )
  })

  it('fails when either read fails', async () => {
    await expect(previewPageUrls(API, TOKEN, api(500))).rejects.toThrow(
      'GET /catalog returned 500',
    )
    await expect(previewPageUrls(API, TOKEN, api(200, 503))).rejects.toThrow(
      'GET /catalog returned 503',
    )
  })
})

const FORMS_API = 'https://forms-api.test'

/** A forms API answering each path from `bodies`; a number is an HTTP error. */
function fakeFormsApi(overrides: Record<string, unknown> = {}) {
  const bodies: Record<string, unknown> = {
    '/form-definitions/maintenance': {
      status: 'success',
      data: ['upgrading', 'both'],
    },
    '/form-definitions/closed': { status: 'success', data: ['closed-form'] },
    '/service_status': {
      status: 'success',
      data: [
        { slug: 'switched-off', status: 'form_disabled' },
        { slug: 'both', status: 'form_disabled' },
        { slug: 'hidden-page', status: 'disabled' },
        { slug: 'live', status: 'enabled' },
      ],
    },
    ...overrides,
  }
  return async (input: string): Promise<Response> => {
    const body = bodies[new URL(input).pathname]
    return typeof body === 'number'
      ? new Response('', { status: body })
      : Response.json(body)
  }
}

describe('gatedForms', () => {
  it('reads each gated list; form_disabled excludes maintenance', async () => {
    expect(await gatedForms(FORMS_API, fakeFormsApi())).toEqual({
      maintenance: new Set(['upgrading', 'both']),
      statusDisabled: new Set(['switched-off']),
      closed: new Set(['closed-form']),
    })
  })

  it.each([
    '/form-definitions/maintenance',
    '/form-definitions/closed',
    '/service_status',
  ])('fails when %s fails', async (path) => {
    await expect(
      gatedForms(FORMS_API, fakeFormsApi({ [path]: 500 })),
    ).rejects.toThrow(`GET ${path} returned 500`)
  })

  it.each([
    ['/form-definitions/maintenance', { status: 'error', data: [] }],
    ['/form-definitions/closed', { status: 'success' }],
    ['/service_status', null],
  ])('fails an odd %s', async (path, body) => {
    await expect(
      gatedForms(FORMS_API, fakeFormsApi({ [path]: body })),
    ).rejects.toThrow(`GET ${path}: unexpected response shape`)
  })

  it('fails an odd entry', async () => {
    await expect(
      gatedForms(
        FORMS_API,
        fakeFormsApi({
          '/form-definitions/closed': {
            status: 'success',
            data: ['Not Kebab'],
          },
        }),
      ),
    ).rejects.toThrow('GET /form-definitions/closed: a form ID failed')
    await expect(
      gatedForms(
        FORMS_API,
        fakeFormsApi({
          '/service_status': {
            status: 'success',
            data: [{ slug: 'x', status: 'paused' }],
          },
        }),
      ),
    ).rejects.toThrow('GET /service_status: a status failed validation')
  })
})

describe('gatedPages', () => {
  const page = (url: string, form_id: string | null): ApiV2Page => ({
    url,
    form_id,
    hide_start_links: false,
    body_markdown: '',
  })
  const gated = {
    maintenance: new Set(['upgrading']),
    statusDisabled: new Set(['switched-off']),
    closed: new Set(['closed-form', 'upgrading']),
  }

  it('files each page and its /start step by its own form_id', async () => {
    const api = fakeApi({
      catalog: { pages: [{ url: '/a' }, { url: '/b' }, { url: '/c' }] },
      pages: {
        // Its /start step is gated with it.
        '/a': page('/a', 'upgrading'),
        '/a/start': page('/a/start', 'upgrading'),
        // No /start step in api_v2.
        '/b': page('/b', 'closed-form'),
        // A live page whose /start step is bound to a switched-off form.
        '/c': page('/c', 'live-form'),
        '/c/start': page('/c/start', 'switched-off'),
      },
    })
    expect(await gatedPages(API, gated, api)).toEqual({
      maintenance: [
        { url: '/a', formId: 'upgrading' },
        { url: '/a/start', formId: 'upgrading' },
      ],
      statusDisabled: [{ url: '/c/start', formId: 'switched-off' }],
      closed: [
        { url: '/a', formId: 'upgrading' },
        { url: '/a/start', formId: 'upgrading' },
        { url: '/b', formId: 'closed-form' },
      ],
    })
  })

  it('fails a broken api_v2', async () => {
    await expect(
      gatedPages(API, gated, fakeApi({ catalogStatus: 500 })),
    ).rejects.toThrow('GET /catalog returned 500')
  })
})
