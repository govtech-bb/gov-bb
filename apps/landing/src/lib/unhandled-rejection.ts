import { CancelledError } from '@tanstack/react-query'

/**
 * Landing's server keeps serving after an unhandled rejection (#3860). Node's
 * default exits the process, so one stray promise from one request failed the
 * next request too (#3858). Each request is independent, so logging it is
 * enough: the error-level log is what alerting reads (#3364).
 *
 * A silent CancelledError is the per-request QueryClient.clear() cancelling a
 * read still in flight when the request ended. That is not a fault.
 */
export function onUnhandledRejection(reason: unknown): void {
  if (reason instanceof CancelledError && reason.silent) return
  console.error('unhandled rejection:', reason)
}
