# alpha.gov.bb — Landing app

The public-facing landing site for the Government of Barbados service portal, built with TanStack Start.

Sandbox: https://sandbox.alpha.gov.bb

# Getting Started

To run this application:

```bash
pnpm install
pnpm dev
```

# Building For Production

To build this application for production:

```bash
pnpm build
```

## Testing

This project uses [Vitest](https://vitest.dev/) for testing. You can run the tests with:

```bash
pnpm test
```

## Styling

This project uses [Tailwind CSS](https://tailwindcss.com/) for styling.

### Removing Tailwind CSS

If you prefer not to use Tailwind CSS:

1. Remove the demo pages in `src/routes/demo/`
2. Replace the Tailwind import in `src/styles.css` with your own styles
3. Remove `tailwindcss()` from the plugins array in `vite.config.ts`
4. Uninstall the packages: `pnpm remove @tailwindcss/vite tailwindcss`

## Linting & Formatting

Linting uses [oxlint](https://oxc.rs/docs/guide/usage/linter) and formatting [oxfmt](https://oxc.rs/docs/guide/usage/formatter). This app's lint rules live in `.oxlintrc.json` here (the `@tanstack/eslint-config` rule set); its formatting (no semicolons, single quotes) is an override in the root `.oxfmtrc.json`.

```bash
pnpm test:oxlint   # this app
pnpm lint:fix
pnpm -w format
```

## Routing

This project uses [TanStack Router](https://tanstack.com/router) with file-based routing. Routes are managed as files in `src/routes`.

### Adding A Route

To add a new route to your application just add a new file in the `./src/routes` directory.

TanStack will automatically generate the content of the route file for you.

Now that you have two routes you can use a `Link` component to navigate between them.

### Adding Links

To use SPA (Single Page Application) navigation you will need to import the `Link` component from `@tanstack/react-router`.

```tsx
import { Link } from '@tanstack/react-router'
```

Then anywhere in your JSX you can use it like so:

```tsx
<Link to="/about">About</Link>
```

This will create a link that will navigate to the `/about` route.

More information on the `Link` component can be found in the [Link documentation](https://tanstack.com/router/v1/docs/framework/react/api/router/linkComponent).

### Using A Layout

In the File Based Routing setup the layout is located in `src/routes/__root.tsx`. Anything you add to the root route will appear in all the routes. The route content will appear in the JSX where you render `{children}` in the `shellComponent`.

Here is an example layout that includes a header:

```tsx
import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'My App' },
    ],
  }),
  shellComponent: ({ children }) => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <header>
          <nav>
            <Link to="/">Home</Link>
            <Link to="/about">About</Link>
          </nav>
        </header>
        {children}
        <Scripts />
      </body>
    </html>
  ),
})
```

More information on layouts can be found in the [Layouts documentation](https://tanstack.com/router/latest/docs/framework/react/guide/routing-concepts#layouts).

## Server Functions

TanStack Start provides server functions that allow you to write server-side code that seamlessly integrates with your client components.

```tsx
import { createServerFn } from '@tanstack/react-start'

const getServerTime = createServerFn({
  method: 'GET',
}).handler(async () => {
  return new Date().toISOString()
})

// Use in a component
function MyComponent() {
  const [time, setTime] = useState('')

  useEffect(() => {
    getServerTime().then(setTime)
  }, [])

  return <div>Server time: {time}</div>
}
```

## API Routes

You can create API routes by using the `server` property in your route definitions:

```tsx
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'

export const Route = createFileRoute('/api/hello')({
  server: {
    handlers: {
      GET: () => json({ message: 'Hello, World!' }),
    },
  },
})
```

## Data Fetching

There are multiple ways to fetch data in your application. You can use TanStack Query to fetch data from a server. But you can also use the `loader` functionality built into TanStack Router to load the data for a route before it's rendered.

For example:

```tsx
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/people')({
  loader: async () => {
    const response = await fetch('https://swapi.dev/api/people')
    return response.json()
  },
  component: PeopleComponent,
})

function PeopleComponent() {
  const data = Route.useLoaderData()
  return (
    <ul>
      {data.results.map((person) => (
        <li key={person.name}>{person.name}</li>
      ))}
    </ul>
  )
}
```

Loaders simplify your data fetching logic dramatically. Check out more information in the [Loader documentation](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading#loader-parameters).

## CMS page preview

Editor v2 builds its own prose-page template with `@govtech-bb/react`, `@govtech-bb/frontend` and `govbbmarkd`. Landing serves no renderer bundle to the editor. Both applications use the shared Markdown renderer and form-link transformations. Editor v2 previews and api_v2 pages show raw HTML as text. The static build and its older form-builder preview still use the legacy HTML sanitiser. See [the editor preview guide](../editor_v2/docs/SITE-PREVIEW.md).

## Analytics (Umami and journey events)

The landing app sends pageview and click events to two places, each only when configured:

- [Umami Cloud](https://umami.is/), and
- the forms API's first-party `POST /journey` endpoint. This runs alongside Umami while it is being replaced.

### Enabling

- **Umami:** set `VITE_UMAMI_WEBSITE_ID` (and optionally `VITE_UMAMI_SRC`) in the deploy environment.
- **Journey events:** set `VITE_JOURNEY_URL` to the API's `/journey` URL. Only set it for an environment whose WAF has the per-IP rule for `/journey`. Vite builds it into the app, so a change needs a rebuild.

See `apps/landing/.env.example` for the contract. When a variable is unset (including in local `dev`), nothing is sent to that destination, keeping dev traffic out of the dataset.

### How it works

- **Script injection** happens at SSR time in `src/routes/__root.tsx`, gated on the env var. The script takes its settings from `UMAMI_SCRIPT_ATTRIBUTES` in `@govtech-bb/analytics`: `data-auto-track="false"` so Umami doesn't double-count alongside our manual tracking, and `data-exclude-search="true"` so Umami records URLs without the query string, which can carry water alert tokens and search text.
- **Pageviews** fire from `router.subscribe('onRendered', ...)` in `src/router.tsx`: one event on the first render and one each time the resolved address changes. It is `onRendered`, not `onResolved`, because `onResolved` only fires when the router goes from pending to idle. That never happens on the first, server-rendered page, or on a click whose data the `intent` preload already fetched, so most page views were missed. `src/router.test.ts` guards this. Each page view and event tells Umami the current path (never the query string) and the previous path as the referrer: with auto-track off, its tracker never updates the URL it read at load (#3586).
- **Click and form-lifecycle events** are tagged via `data-umami-event="..."` attributes (and `data-umami-event-*` for properties) on the relevant elements, plus `trackEvent()` calls from React effects where the event is about state transition (form submit / success / error). Umami does not read these attributes itself: its click handler is off with auto-track, and turning it on would cancel each link click and reload the page. A document click listener (`installClickListener` from `@govtech-bb/analytics`) sends every `data-umami-event` click through `trackEvent`, so it reaches Umami and journey events alike.
- **Tell us submits** come from the Tally iframe on `/tell-us`, which our click listener can't see. While that page is open, `installTallySubmitListener` (`src/lib/tally-submit.ts`) listens for Tally's `Tally.FormSubmitted` message and sends `tell-us-submit` with no data. It only accepts messages from `https://tally.so`; if the form ever moves to a custom Tally domain, change `TALLY_ORIGIN` or the count drops to zero.
- A typed helper at `src/lib/analytics.ts` (`trackEvent`, `trackPageview`, `deriveStartEventName`, re-exported from `@govtech-bb/analytics`) sends to each configured destination. It no-ops for Umami when the script isn't loaded, and for journey events when `VITE_JOURNEY_URL` is unset, so component code doesn't need defensive checks.
- **The journey sender** (`packages/analytics/src/journey.ts`) queues events and sends them in batches with `navigator.sendBeacon`, falling back to a keepalive `fetch`. It sends after 5 seconds, at 25 events, or when the page is hidden. Batches stay under 7 KB because the WAF blocks bodies over 8 KB.

### Event-naming conventions

Every event, with its data and where it fires, is listed in the [event catalogue](../../docs/analytics/event-catalogue.md). Add a row there when you add an event: a test fails on a `data-umami-event` value without one.

| Pattern              | Example                                                        | Used for                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<surface>-<action>` | `footer-home`, `footer-terms`, `feedback-submit`             | Fixed UI elements                                                                                                                                                |
| `service-click`      | `service-click` with `slug: business-trade/apply-for-food-business-licence` | Clicks on the `/services` list. One name for every service, slug as data: per-service names ran past Umami's 50-character limit and were cut off. |
| `start-click`        | `start-click` with `formId: get-birth-certificate`, `from: /registry/birth-certificate` | Click on a Start now button rendered from a page's `form_id` frontmatter. Keyed on the form actually started, not the page slug — see _Start now buttons_ below. The form id is data, not part of the name, because some ids pushed the name past Umami's 50-character limit. |

Filter `service-click` by its `slug` property in Umami to see one service.

## Start now buttons (cross-app links to the forms app)

Service pages that have a corresponding form in the forms API can render a
**Start now** button that links the user into the forms app at
`/forms/<form_id>`. The wiring is driven by the forms API itself — there
is no hand-maintained mapping file in this repo.

The full architectural rationale is in
[ADR-0011](../../docs/decisions/0011-build-time-manifest-for-cross-app-link-availability.md).

### Authoring

In the markdown for a start page (e.g. `src/content/get-birth-certificate/start.md`):

1. Declare `form_id` in frontmatter. The value must match a `formId` in
   the forms API.
   ```yaml
   ---
   title: 'Get a copy of a birth certificate'
   form_id: get-birth-certificate
   ---
   ```
2. Place a Start button anywhere in the body where it should render. No
   `href`, no scheme — the renderer fills it in.
   ```md
   :::action{target="form"}
   Start now
   :::
   ```
   On a service page whose button leads to its own `/start` page, add that
   address: `:::action{target="form" href="/<category>/<service>/start"}`.
   It is hidden whenever the `/start` page or the form is. See
   [content-markdown.md](../../docs/content-markdown.md) for the other
   destinations.

You can have zero, one, or several Start buttons per page. Don't write the
old `<a data-start-link>` HTML marker: a content test refuses it (#4150).

### How it resolves

```
build:   apps/landing/scripts/fetch-form-manifest.mjs
         → fetch ${VITE_FORMS_API_URL}/form-definitions
         → write src/content/available-forms.gen.ts (gitignored)
              export const AVAILABLE_FORMS: ReadonlySet<string>

render:  MarkdownContent reads `form_id` from frontmatter
         → renders the Start button  only if form_id ∈ AVAILABLE_FORMS
         → button href = ${VITE_FORMS_URL}/forms/${form_id}
         → click event = "start-click" with formId = <form_id>
```

- **Build-time fetch** runs as the `predev` and `prebuild` lifecycle
  script. Every dev start and CI build pulls a fresh manifest. If the
  forms API is unreachable, the build fails — better than silently
  shipping a landing site with no Start now buttons.
- **Frontmatter without API match** — the button is suppressed
  silently in production. In dev, a `console.warn` flags it so authors
  catch typos during review.
- **Start button without `form_id`** in frontmatter — same: silent in
  prod, warn in dev.

### Environment variables

Both are documented in `.env.example`:

| Variable             | When used            | Purpose                                                                                                                                                                                                                             |
| -------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_FORMS_API_URL` | server (build-baked) | Forms API base. Server-side: resolves `/form-definitions` for Start buttons and POSTs the `/feedback` form. Baked into the Nitro runtime config at build (see `vite.config.ts`). Default: `https://forms.api.sandbox.alpha.gov.bb`. |
| `VITE_FORMS_URL`     | render time          | Base URL used in resolved button hrefs. Default: `https://forms.sandbox.alpha.gov.bb`.                                                                                                                                              |

Set these per environment in the deploy console (Amplify) to point
sandbox at the sandbox API and prod at the prod API.

### Adding a new Start now button

1. Find the form ID via
   `curl ${VITE_FORMS_API_URL}/form-definitions` — copy the `formId`
   value verbatim.
2. Add `form_id: <that-id>` to the page's frontmatter.
3. Add a `:::action{target="form"}` block with the label `Start now` (or
   `Apply online`, etc.) wherever it should appear in the body.
4. Restart `pnpm dev` (or rely on `predev` to regenerate the
   manifest); the button should render.

### Removing or renaming a form on the API side

No landing-app change required. The next build's `predev` fetch will
either drop the form from the manifest (in which case the Start now
button silently disappears) or pick up the new ID (in which case any
content still pointing at the old ID also silently disappears, with a
dev warning).

## Feature flagging: the content rollout gate (`visibility`)

Pages can be hidden from the public while still being reviewable. The
`visibility` frontmatter field has **two viewer levels** plus `draft` (the
default is `public`):

| Level     | Seen by the public? | Seen by a `preview` token? |
| --------- | ------------------- | -------------------------- |
| `public`  | ✅                  | ✅                         |
| `preview` | ❌                  | ✅                         |
| `draft`   | ❌                  | ❌                         |

`public < preview`: a `preview` reviewer also sees `public`. A `draft` page is
visible to no site viewer; it is editor-only once content lives in api_v2.

```yaml
---
title: 'Register as a private CSEC candidate'
category: education
visibility: preview # or: draft (hidden from everyone)
---
```

A gated (`preview` or `draft`) page 404s for anyone below its level, is dropped
from search and category listings for them, and carries `robots: noindex`.
Because a category's visibility is **derived** from its pages (a category is
shown only if it has at least one service the viewer can see), flagging every
page in a category also hides the category itself — `/education` disappears from
the homepage and 404s when there are no education services left at the viewer's
level. Gating a service's `index.md` cascades to its `/start` and `/form`
sub-pages too.

> [!IMPORTANT]
> Like `preview`, `draft` is a **rollout gate, not a confidentiality
> boundary** — the content still ships in the client bundle and is downloadable
> by anyone who inspects it (see
> `docs/decisions/0028-content-preview-is-a-rollout-gate-not-a-confidentiality-boundary.md`).

### Viewing a gated page

The `preview` level is unlocked by a token matching a server-only env var
(never `VITE_`-prefixed, so it is not shipped to the browser):

- `?preview=<PREVIEW_SECRET>` grants the `preview` level.

1. Visit **any** URL with the token appended, e.g.
   `https://sandbox.alpha.gov.bb/education?preview=THE_PREVIEW_SECRET`.
2. On a match the server sets an httpOnly `preview` cookie holding only the
   granted **level** (never the secret) and redirects to the same path with the
   token stripped (so the secret never lingers in the URL or browser history).
   From then on the whole session sees content at that level — hidden pages
   render, and hidden categories reappear in listings and search.

A wrong token is simply stripped from the URL, leaving any existing grant
intact.

### Reviewing a change to a live page

With the grant, a live page that has a change not published yet (a draft or
submitted revision in api_v2) shows the changed page at its live address, under
a banner that says the change is not published and gives its status (#4333).
The public still gets the live page. A content page served to a reviewer (the
document and the page read a client navigation makes) carries
`Cache-Control: private, no-store`, and landing's api_v2 page cache never holds
a reviewer's read, so no shared cache can give a reviewer's page to the public.

### Exiting

Visit `?preview=exit` on any URL. This clears the cookie and
redirects **home** — not back to the current page, which may be gated and would
otherwise 404 once the grant is gone.

`?preview=exit-page` clears the cookie too but redirects back to the same page,
keeping its other query. The review banner on a page with a change links to it
when the public can see that page (#4369): api_v2 gives the public the page
(its visibility says, or for a change that moves the page or sets its
visibility, a public read), and for a `/start` step the public can open its
live form. Otherwise the banner links to `?preview=exit`.

### Environment variables

| Variable         | When used | Purpose                                                                                                                |
| ---------------- | --------- | ---------------------------------------------------------------------------------------------------------------------- |
| `PREVIEW_SECRET` | run time  | The token reviewers append as `?preview=<value>` to unlock `preview`. Server-only. When unset, no preview token works. |

Set it per environment in the deploy console (Amplify) — or, locally, in
`apps/landing/.env`:

```bash
PREVIEW_SECRET=some-local-preview-secret
pnpm dev
# then visit http://localhost:3000/...?preview=some-local-preview-secret
```

The implementation lives in `src/lib/preview.ts` (token check, cookie, redirect)
and is resolved once per request in `src/routes/__root.tsx`. The level
comparison and per-page gating live in `src/content/registry.ts`.

## Chat handoff (HomeHero)

The chat app lives in [govtech-bb/govbb-chatbot](https://github.com/govtech-bb/govbb-chatbot).
The homepage hero's Ask Assistant mode (`HomeHero`) probes the chat app's
`/api/health/public`, and disables Send and points people to Search while
it is offline. On submit it redirects to the chat app with the user's
question prefilled via `?q=` so chat auto-sends on mount.

### Environment variable

| Variable        | When used  | Purpose                                                                                   |
| --------------- | ---------- | ----------------------------------------------------------------------------------------- |
| `VITE_CHAT_URL` | build time | Base URL of the deployed chat app. Used for both the health probe and the submit handoff. |

`src/lib/chat-url.ts` defaults to `https://chat.sandbox.alpha.gov.bb`
in dev only when `VITE_CHAT_URL` is unset; a production build fails fast
without it (#1366).

To override (e.g. run landing locally against a localhost chat instance,
or point a build at a different chat deploy), set `VITE_CHAT_URL`
explicitly:

- **Local**: add `VITE_CHAT_URL=http://localhost:3001` to
  `apps/landing/.env.local`.
- **Amplify**: App settings → Environment variables → add
  `VITE_CHAT_URL=<url>`. **Then trigger a rebuild** — the value is baked
  at build time, not read at runtime (Amplify Hosting Compute doesn't
  reliably pass env to the SSR Lambda at runtime, so the whole repo bakes
  config at build).

### Why build-time, not runtime

The SSR bundle runs in a Lambda where `process.env.*` reads are not
reliably populated by Amplify. Landing's `src/config/env.ts` validates these
build-time values. To change this URL, set the variable, rebuild, and deploy.

## Application tracker links (cross-app)

The homepage's **Featured** column and the **Track my application** item in the
header nav both link out to the application tracker, which is a separate app
(`govtech-bb/cms-application-tracker`) on its own domain.

### Environment variable

| Variable           | When used  | Purpose                                       |
| ------------------ | ---------- | --------------------------------------------- |
| `VITE_TRACKER_URL` | build time | Base URL of the deployed application tracker. |

`src/lib/tracker-url.ts` defaults to `https://tracking.alpha.gov.bb` when
`VITE_TRACKER_URL` is unset, so deploys work with no Amplify Console config.

Note this defaults to **production**, where the chat and forms URLs default to
sandbox. That is because production is currently the only tracker host that
exists — `tracking.sandbox.alpha.gov.bb` and `tracking.staging.alpha.gov.bb` have
no DNS record — so a sandbox default would put a dead link in the primary
navigation of every page. Sandbox and staging therefore link to production
tracking for now. The value is a navigation target rather than a data source, so
crossing environments costs a reader nothing.

Set `VITE_TRACKER_URL` once a per-environment tracker exists, or to point local
dev at one on `localhost`:

- **Local**: add `VITE_TRACKER_URL=http://localhost:3400` to
  `apps/landing/.env.local`, and start the tracker on that port:

  ```bash
  # in the cms-application-tracker checkout
  pnpm -C apps/web exec vite dev --port 3400
  ```

  Any free port works; it must not be **3000**, which this app's own dev server
  uses. The tracker's `pnpm dev` also defaults to 3000, and passing
  `-- --port <n>` does **not** override it — its script already carries
  `--port 3000`, Vite honours the first flag and quietly auto-increments to the
  next free port when 3000 is taken, so you end up pointing at the wrong app or
  at nothing. Invoke `vite` directly, as above.
- **Amplify**: App settings → Environment variables → add
  `VITE_TRACKER_URL=<url>`. **Then trigger a rebuild** — the value is baked at
  build time, not read at runtime.

# Demo files

Files prefixed with `demo` can be safely deleted. They are there to provide a starting point for you to play around with the features you've installed.

# Learn More

You can learn more about all of the offerings from TanStack in the [TanStack documentation](https://tanstack.com).

For TanStack Start specific documentation, visit [TanStack Start](https://tanstack.com/start).
