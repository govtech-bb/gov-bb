import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { pagesToCheck, readSmokeEnv, startChains } from './api-v2-smoke'

// #3145: an axe scan of every page the smoke visits: the catalog pages and
// the start steps their Start links lead through. Their markdown comes from
// the database at request time, so no PR review sees it. As in forms-a11y.yml
// (apps/forms/e2e/helpers/a11y.ts), only serious and critical WCAG A/AA
// violations fail; the WCAG version is the one CLAUDE.md names.
const WCAG_TAGS = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22a',
  'wcag22aa',
]
const BLOCKING = new Set(['serious', 'critical'])

test('landing pages have no serious or critical a11y violations', async ({
  page,
}) => {
  const env = readSmokeEnv(process.env)
  const chains = await startChains(env.apiV2)
  const urls = new Set([
    ...(await pagesToCheck(env.apiV2)),
    ...chains.flatMap((chain) => chain.path),
  ])
  const problems: string[] = []
  for (const url of urls) {
    await page.goto(`${env.landing}${url}`)
    const { violations } = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze()
    for (const { impact, id, help, nodes } of violations) {
      if (!impact || !BLOCKING.has(impact)) continue
      const targets = nodes.slice(0, 5).map((node) => node.target.join(' '))
      problems.push(
        `${url}: [${impact}] ${id}: ${help} (${targets.join(', ')})`,
      )
    }
  }
  console.log(`scanned ${urls.size} pages, ${problems.length} violations`)
  expect(problems).toEqual([])
})
