/**
 * The site's primary navigation: which items the header shows, in what order,
 * and what they're called. Landing and forms both render it, so someone moving
 * from a landing page into a form keeps the same header (#3626).
 *
 * Each app maps every target to its own link, because the hrefs and link
 * components differ (landing routes client-side, forms links across origins).
 * Typing that map as `Record<PrimaryNavTarget, …>` makes a new target a type
 * error in both headers until each one handles it.
 *
 * Pure data (no IO) so it is safe to import into browser bundles.
 */

export type PrimaryNavTarget =
  | "about-barbados"
  | "services"
  | "tracker"
  | "chat";

export interface PrimaryNavItem {
  target: PrimaryNavTarget;
  label: string;
}

export const PRIMARY_NAV: readonly PrimaryNavItem[] = [
  { target: "about-barbados", label: "About Barbados" },
  { target: "services", label: "Services" },
  { target: "tracker", label: "Track my application" },
  { target: "chat", label: "Ask Assistant" },
];
