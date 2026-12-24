// The variables requireEnv (./env.ts) throws on when a production bundle loads.
// Add a name here when you add a requireEnv call.
const REQUIRED_ENV = [
  "VITE_API_URL",
  "VITE_LANDING_URL",
  "VITE_CHAT_URL",
  "VITE_GOOGLE_MAPS_API_KEY",
  "VITE_GOOGLE_MAPS_MAP_ID",
];

/**
 * Fail a deployed build that is missing a required variable. Without this the
 * build passes and every form is a blank page, because requireEnv only runs
 * when the bundle loads. Called from vite.config.ts.
 *
 * `AWS_APP_ID` is set only in Amplify's build container, so local and CI
 * builds, which don't set these variables, still pass.
 */
export function assertDeployedEnv(
  command: string,
  env: Record<string, string | undefined>,
): void {
  if (command !== "build" || !process.env.AWS_APP_ID) return;

  const missing = REQUIRED_ENV.filter((name) => !env[name]?.trim());
  if (missing.length === 0) return;

  throw new Error(
    `[forms] ${missing.join(", ")} must be set on the Amplify branch ` +
      `(${process.env.AWS_BRANCH || "unknown"}). See apps/forms/.env.example.`,
  );
}
