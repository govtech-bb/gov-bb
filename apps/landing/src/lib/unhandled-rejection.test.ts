import { CancelledError } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onUnhandledRejection } from './unhandled-rejection'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('onUnhandledRejection', () => {
  it('logs the reason as an error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reason = new Error('boom')

    onUnhandledRejection(reason)

    expect(error).toHaveBeenCalledWith('unhandled rejection:', reason)
  })

  // The per-request QueryClient.clear() cancels reads still in flight with a
  // silent CancelledError (#3858). That is the request ending, not a fault.
  it('ignores a silent CancelledError', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    onUnhandledRejection(new CancelledError({ silent: true }))

    expect(error).not.toHaveBeenCalled()
  })

  it('logs a CancelledError that is not silent', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reason = new CancelledError()

    onUnhandledRejection(reason)

    expect(error).toHaveBeenCalledWith('unhandled rejection:', reason)
  })
})
