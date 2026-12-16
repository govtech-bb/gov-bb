// The application tracker the header's "Track my application" link opens.
// Defaults to production in every environment, as landing's does
// (apps/landing/src/lib/tracker-url.ts explains why): sandbox has no tracker
// host. Set VITE_TRACKER_URL where an environment has its own, as staging does.
export const TRACKER_URL =
  import.meta.env.VITE_TRACKER_URL || "https://tracking.alpha.gov.bb";
