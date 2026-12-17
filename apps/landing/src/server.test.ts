import { describe, expect, it, vi } from 'vitest'

// Start's own handler, standing in for the router's response.
const startMocks = vi.hoisted(() => ({
  fetch: vi.fn<(request: Request) => Promise<Response>>(),
}))
vi.mock('@tanstack/react-start/server-entry', () => ({
  default: { fetch: startMocks.fetch },
  createServerEntry: (entry: unknown) => entry,
}))

const { default: entry } = await import('./server')

const serve = async (response: Response) => {
  startMocks.fetch.mockResolvedValue(response)
  return entry.fetch(new Request('http://landing.test/a'))
}

// ADR 0146: the app's server entry makes an outage a 503.
describe('the server entry', () => {
  it('answers an outage, a 500 the root marked with Retry-After, with 503', async () => {
    const response = await serve(
      new Response('unavailable', {
        status: 500,
        headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
      }),
    )
    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('30')
    expect(await response.text()).toBe('unavailable')
  })

  it('passes any other response through', async () => {
    const error = new Response('error', { status: 500 })
    expect(await serve(error)).toBe(error)
    const page = new Response('page')
    expect(await serve(page)).toBe(page)
  })
})
