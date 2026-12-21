/**
 * One page per landing template. The visual parity check
 * (templates.visual.ts, #3142) and the Lighthouse check
 * (.github/workflows/landing-v2-perf.yml, #3151) both use this list.
 *
 * `source` is the `x-content-source` the api_v2 host must send. An exact
 * match also rules out a page served from the markdown (`static` or
 * `static-fallback`), which would otherwise compare static with static. A
 * page api_v2 has no copy of is a 404 on that host (#4325).
 * `baselineSources` is what the static host may send instead of `static`.
 */
export const TEMPLATES = [
  {
    name: 'category-listing',
    path: '/family-birth-relationships',
    source: 'api_v2',
  },
  // No subcategory index or tables-and-details page is public on either
  // host yet; both checks skip these while they answer 404.
  {
    name: 'subcategory-index',
    path: '/about-barbados/national-symbols',
    source: 'api_v2',
  },
  {
    name: 'service-page',
    path: '/family-birth-relationships/register-a-birth',
    source: 'api_v2',
  },
  {
    name: 'start-page',
    path: '/family-birth-relationships/get-birth-certificate/start',
    source: 'api_v2',
  },
  {
    name: 'tables-and-details',
    path: '/pensions-and-gratuities/calculate-your-pension/about-government-pensions',
    source: 'api_v2',
  },
  {
    // A tool with its own route (#4080). It sends x-content-source since
    // #3211; a baseline released before that sends none. Drop `null` once
    // #3211 is on prod.
    name: 'tool-route',
    path: '/health-and-emergency-services/stormready/checklist',
    source: 'api_v2',
    baselineSources: ['static', null],
  },
]
