# 0129 — Deployed content databases are loaded once, then written only by the editor

**Date:** 2026-10-13
**Status:** Accepted (amended 2026-11-02 — once per environment, #3238; amended 2026-11-24 — `sync-estate` before cutover, #3711; amended 2026-12-16 — `resave-legacy-html` after cutover, #4313; amended 2026-12-29 — the editor-only rule is prod's, #4346)

## Context

`apps/api_v2` holds the page estate in `content_pages`, `categories` and
`search_chunks`, with every write recorded in the append-only
`change_events`. The pages started life as markdown under
`apps/landing/src/content/`, and `pnpm seed-data` converts that markdown into
the committed snapshot `src/seed-data/estate.json`.

Until #2978 the only way that snapshot reached a database was `seed()` at
boot when `SEED=true`. The seed is additive (`on conflict do nothing`), so a
boot with `SEED=true` puts back any page an editor deleted. The sandbox task
definition set `SEED=true` in production mode, so sandbox did exactly that on
every deploy. The issue also asked whether the load should be a migration
applied on merge; it should not, for the reasons recorded there (every test
database would receive the estate, the schema history would carry a stale
copy of the content, and a replay or a fresh environment would bring deleted
pages back).

The question underneath all of this is what the source of truth for content
is once a deployed database exists.

## Decision

**A deployed `api_v2` database receives the markdown estate exactly once,
through an explicit command. After that, the editor is the only writer.**

1. **One explicit command, never a boot flag or a migration.** The load is
   `node dist/src/import-estate.js`, compiled into the image and run by hand
   inside the live container. Nothing under `src/migrations/` loads content,
   and `SEED=true` is a local development convenience that no deployed
   environment sets.
2. **The command refuses a database that already has content.** Rows in
   `content_pages` mean the database is now the source of truth; the command
   exits non-zero and writes nothing. `--force "<reason>"` is a _replace_
   (truncate the three content tables and import, in one transaction), not a
   re-add, and it is only for a database whose history shows no editor
   writes. `change_events` is never truncated, so a replace is itself on the
   record.
3. **Every import names its origin.** The snapshot records `source`, the
   last commit that touched the markdown, and the import writes its history
   entries as `import:<source>`. The ledger of "when did this run, from which
   markdown" is the database's own history, not a wiki page.
4. **The markdown freezes at the prod import.** Until then it stays editable
   and the snapshot is regenerated before each environment's import. After
   it, content changes go through the editor only; there is no sync from
   markdown back into a database.

## Consequences

- A proposal to re-run the import to "pick up" markdown edits, to add a
  content migration, or to set `SEED` in staging or prod is a change to this
  decision, not an operational shortcut.
- Sandbox no longer sets `SEED` (alpha-infra#748), its import was rehearsed
  on 22 Oct 2026 (#3095), and production mode refuses to boot with `SEED`
  set (#3052, PR #3153).
- Recovering from a bad import on a database editors have written to is
  point-in-time recovery or fixing forward in the editor, never a forced
  re-import.
- The runbook lives in `apps/api_v2/README.md` under "Importing the estate
  (once per environment)".

## Amendment (2026-11-02) — the import runs once per environment (#3238)

"Once" is once per database. Sandbox, staging and prod each import the
snapshot on the deploying branch at the deployed commit, which CI keeps
current. A re-import before any editor has written is the forced replace of
point 2; after one has, it is fix-forward. "Has an editor written" is the
runbook's three-part check (a non-`system` history actor, a pending revision,
or on sandbox a category edit from before migration `007`), not the actor
histogram alone. The pending-revision part reads the `revisions` count the
import reports (#3188).

Two corrections to the decision text, stated here rather than edited in
place:

- **Point 2:** `--force` _deletes_ (not truncates) every row of
  `search_chunks`, `page_revisions`, `content_pages` and `categories`, so the
  history records each replaced page and category as `deleted` by `system`. `change_events`
  is still never emptied, and since migration `017` it rejects `TRUNCATE` as
  well as row deletes.
- **Point 3:** the snapshot no longer records `source`, and history is not
  written as `import:<source>`. Since migration `007` (#3340) every imported
  row's history is by `system`, and since #3396 `source` is a sha1 of the
  parsed snapshot (`ESTATE_SOURCE`), printed in the import's JSON line with
  the `--force` reason. The ledger is that JSON line, pasted on the import
  issue, plus the database's history.

Visibility at import is the frontmatter plus that environment's
`service_status` overlay (#3188), so `estate.json` stays
environment-neutral. The freeze in point 4 is switched on with the repository
variable `CONTENT_FREEZE=true` (#3236), before the prod deploy whose snapshot
is imported.

## Amendment (2026-11-24) — `sync-estate` before cutover (#3711)

Point 4 says there is no sync from markdown into a database. That stays true
after an environment's cutover. Before it, the snapshot keeps changing while
the database, once imported, does not, and the forced replace of point 2
deletes editors' work. So one scripted sync is allowed, with these limits:

- **Before cutover only.** `pnpm --filter @govtech-bb/api-v2 sync-estate`
  runs from an operator's machine, before the environment's landing switch
  (#3311 for sandbox, #3227 for staging). After cutover, the database is the
  source of truth and a difference from the snapshot is editors' work.
- **Through the editor API, as a person.** It writes only with
  `PUT /pages/:id`, `POST /pages/:id/revision/submit` and `POST /pages`,
  signed in with the operator's editor
  session, so every change is recorded against the operator. A change to a
  public page is a pending revision that an approver other than the
  operator publishes (ADR 0134). It never deletes a page.
- **Never over an editor's work.** It changes only a page whose history
  has no actor but `system` and that has no pending revision. Any other page
  is reported as a conflict and left as it is. A url with no page has no
  history to read, so it can't tell a new snapshot page from one an editor
  deleted or moved; the operator checks each page it would create with the
  editors before applying.
- **From the check.** Its input is `check-import --json` (#3710), from the
  same `estate.json`. A dry run is the default.

The runbook is "Drift before cutover" in `apps/api_v2/README.md`.

## Amendment (2026-12-16) — `resave-legacy-html` after cutover (#4313)

Landing will escape raw HTML in page bodies (#3609), so every deployed
database must first hold none. On 16 Dec 2026 sandbox, past its cutover,
had raw HTML in 93 pages: Start markers, `<br>`, and StormReady's
highlights and muted text. The editor now saves each of them as Markdown,
but only after a real edit to the body, so the fix was to re-save each page
by hand. A forced re-import is ruled out by point 2: editors have written to
sandbox.

So one more scripted writer is allowed, after cutover too, with these
limits:

- **The database's own content, not the snapshot.** `pnpm --filter
  @govtech-bb/editor-v2 resave-legacy-html` reads each page's working copy
  from api_v2 and changes only a body that holds raw HTML. It converts that
  body with the editor's own code, as a save after a real edit writes it.
  Nothing comes from `estate.json`, so point 4 still holds: there is no sync
  from markdown into a database.
- **Through the editor API, as a person.** As `sync-estate` does, it writes
  only with `PUT /pages/:id` and `POST /pages/:id/revision/submit`, signed in
  with the operator's editor session. A change to a public page is a pending
  revision that an approver other than the operator publishes (ADR 0134).
  It never creates or deletes a page.
- **Never over a change under review.** A page whose revision is submitted
  is left as it is. A dry run is the default.

The runbook is "Re-saving the pages it lists" in `apps/api_v2/README.md`.

## Amendment (2026-12-29) — the editor-only rule is prod's (#4346)

Sandbox and staging landing read api_v2, but prod does not yet, and the team
still publishes content by merging markdown PRs. Under the rule above, a
merged change reaches prod with the release and never reaches sandbox or
staging unless someone makes it again in both editors. By 9 Dec 2026, 12
pages there were behind `main` (#4152), and the StormReady checklist page,
added to `estate.json` that day, was missing from both (#4346).

So, for pages and categories, "loaded once, then written only by the editor"
applies to **prod's database only**, from prod's cutover to api_v2 (#3228).
Until then the markdown is their source of truth in sandbox and staging:

- **A command writes the merged markdown to both.** `import-pages` (#4554)
  is to run on deploy (#4555): sandbox on merge, and staging once sandbox's
  deploy is green. CI already keeps `estate.json` current on every PR, and
  the image carries it.
- **The markdown wins.** A page or category that differs is replaced,
  including one changed in that environment's editor. So a category renamed
  or reordered there goes back to the markdown's on the next import. A
  replaced page's pending change is removed. PR review takes the place of
  the approver (ADR 0134) for these writes. They are recorded as `system`.
  A page that an editor there deleted or moved, but the markdown still has,
  is created again at its old address with the markdown's visibility. The
  Context gives this as a problem with `SEED=true`; here it is accepted.
- **A page already there keeps its visibility.** The import applied
  `service_status` to it (ADR 0110), so the frontmatter's level can be out
  of date, and writing it would unpublish pages. The command reports each
  difference.
- **It never deletes a page or category itself.** One that only the database
  has, such as the old address of a page that a PR moved, is reported.
- **Visibility changes and page removals wait for an approver** (#4570). When
  the markdown has changed a page's visibility, or dropped a page, since the
  last import, the command submits that as a pending revision by `system`.
  Nothing changes on the site until an approver publishes it, and one they
  reject is not sent again unless the markdown changes again. The first
  import only records what the markdown says. Differences older than it,
  pages made in that environment's editor, and categories are only reported,
  and a person settles them in the editor. Until #4570 is built, that is so
  for every visibility change and removal. What people do in the editor
  keeps ADR 0134's rules: an approver's visibility change or deletion takes
  effect at once.
- **It leaves the rest of the database alone.** Collection records and form
  recipes are not touched, and their own rules still apply. Nor are
  redirects, with one exception: a redirect at the address of a page the
  import makes public is removed, because it would hide that page.
- **It refuses in prod**, where `CONTENT_COPIED_FROM` is never set. Prod's
  database is loaded once (#3230), as decided above.

**It is not on yet.** It starts in each environment when that environment's
repository variable is turned on (#4555). Until then, a merged change still
has to be made again in that environment's editor.

**What this changes in the decision.** `import-pages` is a separate command.
In sandbox and staging, until prod's cutover, it is exempt from:

- point 1's "run by hand inside the live container": it runs on deploy;
- point 2's refusal of a database that already has content;
- point 4's "no sync from markdown back into a database", and the first
  Consequence, which this amendment is the change to.

The other commands keep their rules. `import-estate` still refuses a
database with content, and `sync-estate` still runs only before an
environment's cutover, with all the limits of the 24 Nov amendment.

**It ends at prod's cutover.** After the markdown freeze and prod's import,
the command and its jobs are removed (#4556). Then ADR 0147's copy from
prod, if accepted, keeps both environments up to date. The two must not
overlap: a deploy would replace the copied content with old markdown. So
the removal comes before the first copy from prod is applied (#4384). If ADR
0147 is not accepted, the editor-only rule applies to sandbox and staging
again once the command is removed.

Rejected:

- **Repeat each change by hand in both editors** (option 1 of #4346). It was
  the rule until now, and changes were missed (#4152).
- **Only create missing pages** (option 2). Most content changes are edits
  to pages that exist.
- **Freeze the markdown now** (option 3). Prod still serves it.
- **Skip a page an editor changed, and report it.** It keeps work done in
  those editors, but the environments then drift from `main` page by page,
  which is the problem to fix. Until prod's cutover, a change meant to last
  has to be made in the markdown.
