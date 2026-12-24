import { requireEnv } from "./env";

// The fallback pin map (#3403) is a Google map. Both values are REQUIRED in
// production: an unset value fails fast instead of loading the map with
// another environment's key. Only the map's lazy chunk imports this, so a
// missing value takes down the map (MapLoadBoundary shows its fallback), not
// the form.

// A browser key, restricted by HTTP referrer to this environment's forms
// origins. Not the API's server geocoding key. In dev it is unset, and Google
// shows its "for development purposes only" map.
export const GOOGLE_MAPS_API_KEY = requireEnv(
  import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
  "VITE_GOOGLE_MAPS_API_KEY",
  "",
);

// The pin is an Advanced Marker, which needs a Map ID. DEMO_MAP_ID is Google's
// ID for development.
export const GOOGLE_MAPS_MAP_ID = requireEnv(
  import.meta.env.VITE_GOOGLE_MAPS_MAP_ID,
  "VITE_GOOGLE_MAPS_MAP_ID",
  "DEMO_MAP_ID",
);
