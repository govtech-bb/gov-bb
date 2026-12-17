import { createFileRoute } from '@tanstack/react-router'
import { pageHead } from '../../../lib/page-head'
import { getShelterGuidance, IN_CODE_GUIDANCE } from './-lib/shelter-data'
import type { ShelterGuidance } from './-lib/shelter-data'
import { toolHeaders } from '@/lib/tool-source'
import type { Sourced } from '@/lib/tool-source'
import {
  DESCRIPTION,
  EmergencyShelterGuidancePage,
  TITLE,
} from './-ui/guidance-page'

/** api_v2 unset: the in-code data, with no server fn call. */
const IN_CODE: Sourced<ShelterGuidance> = {
  data: IN_CODE_GUIDANCE,
  source: 'static',
}

export const Route = createFileRoute(
  '/health-and-emergency-services/find-an-emergency-shelter/guidance',
)({
  // The shelters and the guidance lists, read at request time (#3207). With
  // api_v2 unset, the in-code ones, with no server fn call. The server fn
  // never throws, but a client navigation's call to it can: the in-code ones
  // then (ADR 0140).
  loader: () =>
    import.meta.env.VITE_API_V2_URL
      ? getShelterGuidance().catch((): Sourced<ShelterGuidance> => ({
          data: IN_CODE_GUIDANCE,
          source: 'static-fallback',
        }))
      : IN_CODE,
  headers: ({ match, loaderData }) =>
    toolHeaders(match.context.contentSource, loaderData?.source),
  head: ({ match }) =>
    pageHead(TITLE, DESCRIPTION, {
      noindex: match.context.serviceLevel !== 'public',
    }),
  component: GuidancePage,
})

function GuidancePage() {
  return <EmergencyShelterGuidancePage {...Route.useLoaderData().data} />
}
