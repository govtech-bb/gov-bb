import { assert, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isNotFound, isRedirect } from '@tanstack/react-router'
import { isApiV2Unavailable } from '../lib/api-v2-unavailable'
// Type-only, so it erases at runtime and the route loads after the mocks.
import type * as ContentRouteModule from './$'

/**
 * The old address of a page the repo moved (#4010), in api_v2 mode: the `$`
 * loader with the real registry and its real MOVED_PAGES, and only the reads
 * from other services stubbed.
 */

const v2Mocks = vi.hoisted(() => ({ getApiV2Page: vi.fn() }))
vi.mock('../lib/api-v2-page', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...v2Mocks,
}))
vi.mock('../lib/available-forms', () => ({
  getAvailableForms: async () => ['licence-form', 'closed-form'],
  getMaintenanceForms: async () => [],
  getClosedForms: async () => ['closed-form'],
}))
vi.mock('../lib/preview-form-access', () => ({
  checkFormAccessible: async ({ data }: { data: string }) =>
    data === 'preview-form',
}))

const NEW = '/business-trade/apply-for-conductor-licence'
const OLD = '/work-employment/apply-for-conductor-licence'
const LATER = '/travel-id-citizenship/apply-for-conductor-licence'

const redirectTo = (to: string) => ({ kind: 'redirect', to })
const missing = (reason: string) => ({ kind: 'miss', reason })
const served = (path: string, form_id?: string) => ({
  kind: 'page',
  page: {
    // As `fromApiV2` does: a step's slug keeps its page's.
    slug: path
      .split('/')
      .slice(path.endsWith('/start') ? -2 : -1)
      .join('/'),
    url: path.slice(1),
    frontmatter: {
      title: 'Licence',
      categories: [],
      visibility: 'public',
      form_id,
    },
    body: '',
    hast: { type: 'root', children: [] },
    hideStartLinks: false,
    breadcrumbs: [],
  },
})

/** What api_v2 answers at each address; a 404 at any other. */
const apiV2 = (answers: Record<string, unknown>) =>
  v2Mocks.getApiV2Page.mockImplementation(
    async ({ data }: { data: string }) => answers[data] ?? missing('not_found'),
  )

let Route: typeof ContentRouteModule.Route
beforeAll(async () => {
  ;({ Route } = await import('./$'))
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
})

/** Every address a visitor passes through, then how the last one answers. */
async function visit(
  path: string,
  { level = 'public', disabled = [] as string[] } = {},
): Promise<string[]> {
  const loader = Route.options.loader as (a: unknown) => Promise<unknown>
  const trail = [path]
  while (trail.length <= 5) {
    try {
      await loader({
        params: { _splat: trail.at(-1)!.slice(1) },
        context: {
          level,
          serviceStatuses: disabled.map((id) => [id, 'form_disabled']),
          categoryTree: { kind: 'disabled' },
        },
      })
      return [...trail, '200']
    } catch (error) {
      if (isNotFound(error)) return [...trail, '404']
      if (isApiV2Unavailable(error)) return [...trail, '503']
      assert(isRedirect(error), String(error))
      expect(error.status).toBe(301)
      expect(error.headers.get('Cache-Control')).toBe('no-store')
      trail.push(error.headers.get('Location')!)
    }
  }
  return [...trail, 'loop']
}

describe('the old address of a moved page, in api_v2 mode (#4010)', () => {
  it('goes to the new address when api_v2 serves the page there', async () => {
    apiV2({ [NEW]: served(NEW) })
    expect(await visit(OLD)).toEqual([OLD, NEW, '200'])
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, NEW, '200'])
  })

  // An editor moved it back, then withdrew it: api_v2 keeps its redirect.
  it('ends at a 404 when api_v2 sends the new address back to it', async () => {
    apiV2({ [NEW]: redirectTo(OLD) })
    expect(await visit(OLD)).toEqual([OLD, '404'])
    expect(await visit(NEW)).toEqual([NEW, OLD, '404'])
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, '404'])
    expect(await visit(`${NEW}/start`)).toEqual([`${NEW}/start`, '404'])
  })

  // An editor moved only the step back, then deleted it.
  it('goes to the page when api_v2 sends only the new step back to the old one', async () => {
    apiV2({ [NEW]: served(NEW), [`${NEW}/start`]: redirectTo(`${OLD}/start`) })
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, NEW, '200'])
    expect(await visit(`${NEW}/start`)).toEqual([
      `${NEW}/start`,
      `${OLD}/start`,
      NEW,
      '200',
    ])
  })

  it('goes to the step of a page with a form, only when api_v2 serves the step', async () => {
    const page = served(NEW, 'licence-form')
    const step = served(`${NEW}/start`, 'licence-form')
    apiV2({ [NEW]: page, [`${NEW}/start`]: step })
    expect(await visit(`${OLD}/start`)).toEqual([
      `${OLD}/start`,
      `${NEW}/start`,
      '200',
    ])

    apiV2({ [NEW]: page })
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, '404'])

    apiV2({ [NEW]: page, [`${NEW}/start`]: redirectTo(`${OLD}/start`) })
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, '404'])

    apiV2({
      [NEW]: page,
      [`${NEW}/start`]: redirectTo(`${LATER}/start`),
      [`${LATER}/start`]: step,
    })
    expect(await visit(`${OLD}/start`)).toEqual([
      `${OLD}/start`,
      `${LATER}/start`,
      '200',
    ])
  })

  it('goes to a step with no form, such as a calculator, but not to one a retired form left', async () => {
    apiV2({ [NEW]: served(NEW), [`${NEW}/start`]: served(`${NEW}/start`) })
    expect(await visit(`${OLD}/start`)).toEqual([
      `${OLD}/start`,
      `${NEW}/start`,
      '200',
    ])

    apiV2({
      [NEW]: served(NEW),
      [`${NEW}/start`]: served(`${NEW}/start`, 'retired-form'),
    })
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, NEW, '200'])
  })

  // Some services name the form on the step only, as the API's catalogue allows.
  describe('to a page with no form, whose step has one', () => {
    const moved = (form: string) =>
      apiV2({
        [OLD]: redirectTo(NEW),
        [NEW]: served(NEW),
        [`${NEW}/start`]: served(`${NEW}/start`, form),
      })
    const toStep = [`${OLD}/start`, `${NEW}/start`, '200']
    const toPage = [`${OLD}/start`, NEW, '200']

    it('goes to the step when the viewer can open the form', async () => {
      moved('licence-form')
      expect(await visit(`${OLD}/start`)).toEqual(toStep)
      moved('preview-form')
      expect(await visit(`${OLD}/start`, { level: 'preview' })).toEqual(toStep)
    })

    it('goes to the page when they cannot', async () => {
      moved('preview-form')
      expect(await visit(`${OLD}/start`)).toEqual(toPage)
      moved('closed-form')
      expect(await visit(`${OLD}/start`)).toEqual(toPage)
      moved('licence-form')
      expect(
        await visit(`${OLD}/start`, { disabled: ['licence-form'] }),
      ).toEqual(toPage)
    })
  })

  // An editor can move the step away from its page, to an address that isn't a
  // `/start` step. The page there opens whatever its form's state.
  describe('whose step an editor moved elsewhere', () => {
    const GUIDE = '/business-trade/before-you-apply'
    const toGuide = [`${OLD}/start`, GUIDE, '200']

    it('goes to where the step went, though its form is closed', async () => {
      apiV2({
        [OLD]: redirectTo(NEW),
        [NEW]: served(NEW, 'closed-form'),
        [`${NEW}/start`]: redirectTo(GUIDE),
        [GUIDE]: served(GUIDE, 'closed-form'),
      })
      expect(await visit(`${OLD}/start`)).toEqual(toGuide)
    })

    it('goes there after the page is withdrawn', async () => {
      apiV2({
        [OLD]: redirectTo(NEW),
        [`${NEW}/start`]: redirectTo(GUIDE),
        [GUIDE]: served(GUIDE),
      })
      expect(await visit(`${OLD}/start`)).toEqual(toGuide)
      expect(await visit(OLD)).toEqual([OLD, NEW, '404'])
    })

    it('goes to the page the step was moved under, once the step is gone', async () => {
      apiV2({
        [OLD]: redirectTo(NEW),
        [NEW]: served(NEW, 'closed-form'),
        [`${NEW}/start`]: redirectTo(`${LATER}/start`),
        [LATER]: served(LATER),
      })
      expect(await visit(`${OLD}/start`)).toEqual([
        `${OLD}/start`,
        LATER,
        '200',
      ])
    })

    // The bare address of a page deleted there and made again in a category.
    it('goes on from a bare address api_v2 resolves', async () => {
      apiV2({
        [OLD]: redirectTo(NEW),
        [NEW]: served(NEW, 'licence-form'),
        [`${NEW}/start`]: redirectTo('/before-you-apply'),
        '/before-you-apply': redirectTo(GUIDE),
        [GUIDE]: served(GUIDE, 'closed-form'),
      })
      expect((await visit(`${OLD}/start`)).slice(-2)).toEqual([GUIDE, '200'])
    })
  })

  // Moving a page in the editor leaves its step's address as it was.
  it('goes to the step left behind when an editor moved only its page', async () => {
    apiV2({
      [NEW]: redirectTo(LATER),
      [LATER]: served(LATER, 'licence-form'),
      [`${NEW}/start`]: served(`${NEW}/start`, 'licence-form'),
    })
    expect(await visit(`${OLD}/start`)).toEqual([
      `${OLD}/start`,
      `${NEW}/start`,
      '200',
    ])
  })

  // The same, after an editor has moved the page, so api_v2 has the rule.
  it('goes to the page when api_v2 has moved the page one way and its step the other', async () => {
    apiV2({
      [OLD]: redirectTo(NEW),
      [NEW]: served(NEW),
      [`${NEW}/start`]: redirectTo(`${OLD}/start`),
    })
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, NEW, '200'])
  })

  it('serves the page an editor moved back to it', async () => {
    apiV2({ [NEW]: redirectTo(OLD), [OLD]: served(OLD) })
    expect(await visit(NEW)).toEqual([NEW, OLD, '200'])
    expect(await visit(`${NEW}/start`)).toEqual([`${NEW}/start`, OLD, '200'])
  })

  it('is a 404, with no redirect, when api_v2 does not serve the new address', async () => {
    apiV2({})
    expect(await visit(OLD)).toEqual([OLD, '404'])
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, '404'])
  })

  it("follows an editor's later move, only to a page api_v2 serves", async () => {
    apiV2({ [NEW]: redirectTo(LATER), [LATER]: served(LATER) })
    expect(await visit(OLD)).toEqual([OLD, LATER, '200'])
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, LATER, '200'])

    apiV2({
      [NEW]: redirectTo(LATER),
      [LATER]: served(LATER, 'licence-form'),
      [`${LATER}/start`]: served(`${LATER}/start`, 'licence-form'),
    })
    expect(await visit(`${OLD}/start`)).toEqual([
      `${OLD}/start`,
      `${LATER}/start`,
      '200',
    ])

    apiV2({ [NEW]: redirectTo(LATER) })
    expect(await visit(OLD)).toEqual([OLD, '404'])
  })

  it('shows the unavailable page when api_v2 fails on the new address', async () => {
    apiV2({ [NEW]: missing('timeout') })
    expect(await visit(OLD)).toEqual([OLD, '503'])
    expect(await visit(`${OLD}/start`)).toEqual([`${OLD}/start`, '503'])
  })
})
