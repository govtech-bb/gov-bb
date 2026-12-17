import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { withUnavailableStatus } from './lib/api-v2-unavailable'

// Start's own handler, with one change: an api_v2 outage is a 503, not the
// router's 500 (ADR 0146, lib/api-v2-unavailable.ts).
export default createServerEntry({
  async fetch(...args) {
    return withUnavailableStatus(await handler.fetch(...args))
  },
})
