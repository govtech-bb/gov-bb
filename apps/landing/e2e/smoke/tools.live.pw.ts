import { expect, test } from '@playwright/test'
import {
  TOOL_PAGES,
  contentSourceProblem,
  fetchCatalogUrls,
  previewCookie,
  readSmokeEnv,
  toolAudience,
  toolUrl,
} from './api-v2-smoke'

// #3211: every interactive tool reaches the citizen from api_v2. A tool falls
// back to its in-code data when api_v2 fails (ADR 0140), so a 200 alone proves
// nothing; its `x-content-source` does. A tool whose api_v2 page is in Preview
// is opened with the preview grant, as a reviewer would; one api_v2 has no
// page for fails. The requests use fetch: the grant carries the token.
test('landing serves every tool from api_v2', async () => {
  const env = readSmokeEnv(process.env)
  const token = process.env.SMOKE_API_V2_PREVIEW_TOKEN
  // In CI a missing secret must fail, or preview tools would stop being checked.
  if (!token && process.env.CI)
    throw new Error('SMOKE_API_V2_PREVIEW_TOKEN is unset in CI')
  const publicPages = new Set(await fetchCatalogUrls(env.apiV2))
  const previewPages = new Set(
    token ? await fetchCatalogUrls(env.apiV2, fetch, token) : [],
  )
  const reviewer = token ? await previewCookie(env.landing, token) : undefined

  const problems: string[] = []
  for (const tool of TOOL_PAGES) {
    const audience = toolAudience(tool, publicPages, previewPages)
    if (!audience) {
      problems.push(
        `${tool.url}: api_v2 has no ${token ? '' : 'public '}page at ${tool.page}`,
      )
      continue
    }
    try {
      const url = await toolUrl(tool, env.apiV2)
      const response = await fetch(`${env.landing}${url}`, {
        redirect: 'manual',
        headers: audience === 'preview' && reviewer ? { cookie: reviewer } : {},
      })
      const problem = contentSourceProblem(
        response.status,
        response.headers.get('x-content-source'),
      )
      console.log(`${url} (${audience}): ${problem ?? 'api_v2'}`)
      if (problem) problems.push(`${url}: ${problem}`)
    } catch (error) {
      problems.push(`${tool.url}: ${(error as Error).message.split('\n')[0]}`)
    }
  }
  expect(problems).toEqual([])
})
