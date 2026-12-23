// The application tracker the header's "Track my application" link opens.
// Defaults to production in every environment, as landing's does
// (apps/landing/src/lib/tracker-url.ts explains why): sandbox has no tracker
// host. Set VITE_TRACKER_URL to landing's value where landing sets one: staging
// landing links to https://tracking.staging.alpha.gov.bb.
export const TRACKER_URL =
  import.meta.env.VITE_TRACKER_URL || "https://tracking.alpha.gov.bb";
