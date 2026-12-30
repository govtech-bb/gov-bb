import { Fragment } from "react";
import type { ReactNode } from "react";
import {
  Header as GovHeader,
  Link,
  LinkButton,
  OfficialBanner,
  StatusBanner,
} from "@govtech-bb/react";
import { PRIMARY_NAV } from "@govtech-bb/content/primary-nav";
import type { PrimaryNavTarget } from "@govtech-bb/content/primary-nav";
import govBbLogoUrl from "@govtech-bb/frontend/assets/images/govbb-logo.svg?url";
import { CHAT_URL } from "../config/chat";
import { LANDING_URL } from "../config/landing";
import { TRACKER_URL } from "../config/tracker";

// Landing's header links these the same way (apps/landing/src/components/
// Header.tsx). Every link stays in the same tab: `external` would add
// target="_blank", and the estate's own apps don't open new tabs.
//
// About Barbados is left out: landing shows it only when api_v2 lists the
// category for the visitor, which this static app can't work out. Add it here
// when the About Barbados pages go public (govtech-bb/projects#1106).
const NAV_LINKS: Record<
  PrimaryNavTarget,
  ((label: string) => ReactNode) | null
> = {
  "about-barbados": null,
  services: (label) => <Link href={`${LANDING_URL}/services`}>{label}</Link>,
  tracker: (label) => <Link href={TRACKER_URL}>{label}</Link>,
  chat: (label) => <LinkButton href={CHAT_URL}>{label}</LinkButton>,
};

export default function Header() {
  return (
    <>
      <OfficialBanner
        imageSrc="/images/coat-of-arms.png"
        imageAlt=""
        showLearnMore={false}
      />
      <GovHeader
        homeHref={LANDING_URL}
        logoAlt="Go to the alpha.gov.bb homepage"
        logoSrc={govBbLogoUrl}
        nav={PRIMARY_NAV.flatMap(({ target, label }) => {
          const link = NAV_LINKS[target];
          return link ? [<Fragment key={target}>{link(label)}</Fragment>] : [];
        })}
        navAriaLabel="Primary navigation"
      />
      <StatusBanner variant="alpha" fullWidth>
        <p>
          This page is in{" "}
          <Link href={`${LANDING_URL}/what-we-mean-by-alpha`}>Alpha</Link>.
        </p>
      </StatusBanner>
    </>
  );
}
