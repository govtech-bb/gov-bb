import { requireEnv } from "./env";

// The assistant the header's Ask Assistant button opens, the same host landing
// links to. REQUIRED in production, like VITE_LANDING_URL: an unset value fails
// fast instead of shipping a header that links another environment's chat.
export const CHAT_URL = requireEnv(
  import.meta.env.VITE_CHAT_URL,
  "VITE_CHAT_URL",
  "https://chat.sandbox.alpha.gov.bb",
);
