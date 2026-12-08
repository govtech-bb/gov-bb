import { createFileRoute } from '@tanstack/react-router'
import { pageHead } from '../../../lib/page-head'
import { getShelterGuidance, IN_CODE_GUIDANCE } from './-lib/shelter-data'
import {
  DESCRIPTION,
  EmergencyShelterGuidancePage,
  TITLE,
} from './-ui/guidance-page'

export const Route = createFileRoute(
  '/health-and-emergency-services/find-an-emergency-shelter/guidance',
)({
  // The shelters and the guidance lists, read at request time (#3207). With
  // api_v2 unset, the in-code ones, with no server fn call.
  loader: () =>
    import.meta.env.VITE_API_V2_URL ? getShelterGuidance() : IN_CODE_GUIDANCE,
  head: ({ match }) =>
    pageHead(TITLE, DESCRIPTION, {
      noindex: match.context.serviceLevel !== 'public',
    }),
  component: GuidancePage,
})

function GuidancePage() {
  return <EmergencyShelterGuidancePage {...Route.useLoaderData()} />
}
