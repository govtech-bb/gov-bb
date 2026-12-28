/**
 * @vitest-environment jsdom
 */
import { StrictMode } from 'react'
import type { ComponentType } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type * as analytics from '../lib/analytics'
import { trackEvent } from '../lib/analytics'
import type { CategoryTreeResult } from '../lib/api-v2-categories'
import type { ViewLevel } from '../lib/frontmatter'
import type { ServiceStatusEntry } from '../lib/service-status'
import { categoryServices } from '../content/registry'
import { isApiV2Unavailable } from '../lib/api-v2-unavailable'
import type { Route as SearchResultsRoute } from './search-results'

vi.mock('../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof analytics>()),
  trackEvent: vi.fn(),
}))
// The search box needs a router; these tests are about the results list.
vi.mock('../components/ServiceSearch', () => ({ ServiceSearch: () => null }))
const siteMocks = vi.hoisted(() => ({
  loadApiV2SearchDocuments: vi.fn(),
}))
vi.mock('../lib/api-v2-site', () => siteMocks)

let Page: ComponentType
let Route: typeof SearchResultsRoute

beforeAll(async () => {
  Route = (await import('./search-results')).Route
  // The route component is code-split; load it so it renders at once.
  const lazy = Route.options.component as ComponentType & {
    preload?: () => Promise<void>
  }
  await lazy.preload?.()
  Page = lazy
}, 60_000)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderResults(
  q: string,
  categoryTree: CategoryTreeResult,
  level: ViewLevel = 'public',
  serviceStatuses: ServiceStatusEntry[] = [],
) {
  vi.spyOn(Route, 'useSearch').mockReturnValue({ q } as never)
  vi.spyOn(Route, 'useRouteContext').mockReturnValue({
    level,
    serviceStatuses,
    categoryTree,
  } as never)
  vi.spyOn(Route, 'useLoaderData').mockReturnValue([] as never)
  // StrictMode runs each effect twice, so a page that sends an event on every
  // mount fails even a single-render test.
  render(
    <StrictMode>
      <Page />
    </StrictMode>,
  )
}

describe('search results: categories (#3965)', () => {
  it('lists a category page, labelled as one, for its name', () => {
    renderResults('work and employment', { kind: 'disabled' })

    const link = screen.getByRole('link', { name: 'Work and employment' })
    expect(link.getAttribute('href')).toBe('/work-employment')
    const item = link.closest('li')
    expect(item?.textContent).toContain('Service category')
    expect(item?.textContent).not.toContain('Information service')
    expect(screen.getByText(/1 search result for/)).toBeTruthy()
  })

  it("links an api_v2 category at api_v2's address", () => {
    renderResults('jobs', {
      kind: 'found',
      categories: [
        {
          slug: 'jobs',
          url: '/jobs',
          title: 'Jobs',
          description: 'Find work.',
          subcategories: [],
        },
      ],
    })

    const link = screen.getByRole('link', { name: 'Jobs' })
    expect(link.getAttribute('href')).toBe('/jobs')
  })

  it("offers no category when api_v2 can't list them", () => {
    renderResults('work and employment', { kind: 'unavailable' })

    expect(screen.queryByRole('link', { name: 'Work and employment' })).toBe(
      null,
    )
    expect(screen.getByText(/We could not find any results/)).toBeTruthy()
  })

  // The page must offer exactly the categories the home page shows this viewer.
  // Pensions and Gratuities has only a preview service, so the public never sees
  // it unless a service status makes that service public.
  describe('a category only some viewers can see', () => {
    const pensions = () => screen.queryByRole('link', { name: /Pensions/ })

    it('is hidden from the public', () => {
      renderResults('pensions', { kind: 'disabled' }, 'public')
      expect(pensions()).toBe(null)
    })

    it('is offered to a reviewer at preview level', () => {
      renderResults('pensions', { kind: 'disabled' }, 'preview')
      expect(pensions()?.getAttribute('href')).toBe('/pensions-and-gratuities')
    })

    it('is offered to the public once a service status makes its service public', () => {
      const [service] = categoryServices('pensions-and-gratuities', 'preview')
      const key = service.frontmatter.form_id ?? service.slug
      renderResults('pensions', { kind: 'disabled' }, 'public', [
        [key, 'enabled'],
      ])
      expect(pensions()?.getAttribute('href')).toBe('/pensions-and-gratuities')
    })
  })
})

// The page must send its search events through trackSearchOnce, so one person
// can't pass ADR 0111's query minimum by reloading the page (#3834).
describe('search results: search events (#3844)', () => {
  const sentEvents = () => vi.mocked(trackEvent).mock.calls

  beforeEach(() => {
    // Calls from earlier tests in this block would count as sent events here.
    vi.mocked(trackEvent).mockClear()
    // trackSearchOnce sends nothing while analytics is off.
    window.umami = { track: vi.fn() }
  })

  afterEach(() => {
    delete window.umami
    sessionStorage.clear()
  })

  it('sends search once, with the query and its result count', () => {
    renderResults('work and employment', { kind: 'disabled' })

    expect(sentEvents()).toEqual([
      ['search', { query: 'work and employment', results: 1 }],
    ])
  })

  it('sends search-no-results for a query with no results', () => {
    renderResults('zzqxv', { kind: 'disabled' })

    expect(sentEvents()).toEqual([
      ['search', { query: 'zzqxv', results: 0 }],
      ['search-no-results', { query: 'zzqxv' }],
    ])
  })

  // Back or a reload mounts the page again. A direct trackEvent call would
  // send search again here, so this fails if the page bypasses trackSearchOnce.
  it('sends nothing more when the page shows the same query again', () => {
    renderResults('work and employment', { kind: 'disabled' })
    cleanup()
    renderResults('work and employment', { kind: 'disabled' })

    expect(sentEvents()).toEqual([
      ['search', { query: 'work and employment', results: 1 }],
    ])
  })
})

// #4337: no answer from the static pages alone while api_v2 is down.
describe('search results loader', () => {
  const load = () =>
    (Route.options.loader as (a: unknown) => Promise<unknown>)({})

  it("gives the page api_v2's documents", async () => {
    siteMocks.loadApiV2SearchDocuments.mockResolvedValue([])
    expect(await load()).toEqual([])
  })

  it('shows the unavailable page when api_v2 has no documents to give', async () => {
    siteMocks.loadApiV2SearchDocuments.mockResolvedValue(null)
    expect(isApiV2Unavailable(await load().catch((e: unknown) => e))).toBe(true)
  })
})
