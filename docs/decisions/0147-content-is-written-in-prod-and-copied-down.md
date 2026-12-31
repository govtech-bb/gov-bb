# 0147. Content is written in prod and copied down to staging and sandbox

**Date:** 2026-12-16
**Status:** Proposed
**Related:** [ADR 0129](./0129-deployed-content-databases-are-loaded-once-then-written-only-by-the-editor.md)
(each database is loaded once, then written only by the editor),
[ADR 0134](./0134-api-v2-roles-live-in-an-api-v2-table.md) (roles, and no
self-approval), [ADR 0142](./0142-form-recipes-live-in-the-api-v2-database.md)
(form recipes, out of scope here),
[ADR 0110](./0110-service-status-overrides-static-visibility.md) (each
environment's own visibility levels, which a copy replaces)

## Context

ADR 0129 makes each environment's `api_v2` database the source of truth for
its own content once the markdown is imported. That leaves three databases
that editors can write to and nothing that keeps them alike. A page fixed in
staging has to be fixed again in prod by hand, and staging stops looking like
prod within days, which makes it a poor place to test a release.

The markdown never had this problem, because it travelled up the deploy
branches with the code. Content in a database does not travel with the code,
so it needs its own rule.

What a second environment used to give editors, a place to prepare a change
and have it checked before the public sees it, `api_v2` already gives inside
one environment: a change to a public page is a pending revision, an approver
other than its author publishes it (ADR 0134), and the page can be previewed
first.

## Decision

**Code moves up, content moves down. Real content is written only in prod's
editor, and staging and sandbox hold a copy of prod's content that the next
copy replaces.**

1. **Prod is where content is written.** Editors draft, submit, preview and
   publish in prod. Staging and sandbox editors are for testing changes to
   the editor and to `api_v2`, with real content to test against.
2. **Two commands, compiled into the image.** `export-content` runs in prod
   and only reads. It writes a snapshot of the live content. `import-content`
   runs in staging or sandbox and makes that database match the snapshot.
3. **What travels.** Categories, live pages, redirects and collection
   records, and the definition of any collection the target does not have
   (since #3681 a collection can be made in prod's editor, so no code
   defines it). Rows are matched by what an editor would call them (a page's
   url, a category's slug, a record's key), so a page that did not change
   keeps its id and writes no history. A page's visibility level travels
   with it: after a copy every page in the target is at prod's level,
   whatever level the target was loaded with (ADR 0110). A service switched
   on in staging or sandbox ahead of prod goes back to preview there at the
   next copy. Staging and sandbox are for testing, so they are to show
   preview pages as well as public ones without a token, in listings and
   search too. That is not built: until it is, a preview page there is
   opened with the preview token.
4. **What never travels.** People, sessions, roles, the history, and pending
   revisions. A pending revision in prod may be an announcement nobody has
   made yet. The field list of a collection the target already has arrives
   with the code, as it does today.
5. **The copy replaces the target's content.** It creates what is missing,
   updates what differs, deletes what the snapshot lacks and removes the
   target's pending revisions, in one transaction. A rejected revision goes
   with them: left behind, the editor would show it again once the draft
   that replaced it was removed. A collection the snapshot lacks is removed
   with its records, unless the target build's seed defines it, so going
   back to an earlier snapshot undoes a collection a later one brought.
   Editors' record and collection writes wait until the copy commits. One kind of content is
   left alone: a page or record that is in the target build's seed data and
   that prod has never had. Code reaches staging before prod, so a new
   tool's page can be on staging while prod has no such page yet; deleting
   it would break the tool in the place it is meant to be tested. The
   snapshot carries a hashed list of the pages and records in prod's own
   build seed that prod's history has seen and no longer shows, so a seed
   page prod deleted, moved or holds as a draft is still removed. Only seed
   names are listed, because a target only ever looks up a name in its own
   seed: nothing an editor wrote in prod is named, hashed or not. One case
   is given up: a url an editor made by hand in prod and later removed,
   which a later build then adds to the seed, is kept in the target.
   Hashing keeps a held-back page's content, and a plain list of names, out
   of the snapshot. It does not hide a seed url that can be guessed: the
   hash is unsalted, because the target has to compute the same key from
   its own seed, so anyone who can read the bucket can confirm that a seed
   page they guess is gone from prod. The report names what was kept. A copy that would delete
   more than a tenth of the target's pages refuses unless it is allowed to. Deleting a page takes its
   revision history with it, so a page the copy removes loses that history
   in the target. The history records each
   change as `system`, and the command prints one JSON line that is the
   record of the run. A dry run is available. It reports on the target as
   it was when it ran: `--expect` ties a copy to the snapshot the dry run
   read, not to the target, so anything saved in the target between the
   two is replaced without the dry run having shown it.
6. **One variable marks a copy.** `CONTENT_COPIED_FROM=prod` is set in
   staging and sandbox and never in prod. `import-content` refuses to run
   without it, and refuses a snapshot from anywhere else, so a copy cannot
   land on prod by mistake. `export-content` refuses to run where it is set.
   This guards against mistakes, not against a person who can start tasks
   in prod with their own command and settings, or reach its database: they
   can write to prod without these commands. Making the export task unable
   to write at all needs a read-only database user for it, which is not
   built. The
   editor reads it from `GET /editor/me` and tells everyone that what they
   save there will be replaced.
7. **The schema still moves up.** Migrations and collection field lists
   arrive with the code. The target is always at the same release as the
   source or a later one, and the target's field list decides whether a
   record fits. A record that does not fit is left as it was and the rest
   of the copy is applied; the command then exits with an error, so the
   run raises an alarm and the stale record is seen. Neither command migrates: the API does that when it starts,
   and a copy refuses to run against a database that is behind its build.

## Consequences

- ADR 0129's "the editor is the only writer" now holds for prod only. In
  staging and sandbox the copy is a second writer, by design.
- Anything saved in staging or sandbox is lost at the next copy. The editor
  says so on every screen there.
- Prod's database becomes the only copy of the content that matters. Its
  backups need to reflect that (alpha-infra: longer retention and a copy
  held outside the account).
- No page is sure to stay public in sandbox. A prod editor who moves or
  unpublishes a page changes sandbox at the next copy, so a deploy check
  there cannot name one page. The sandbox deploy's smoke test takes its
  page from `GET /catalog`.
- The snapshot is also a readable, dated backup of the live content.
- "Last updated" on a copied page is the time of the copy when the page's
  content changed, because the database sets that date itself.

## How this fits with issue #4346

Issue #4346 asks how a page added to `estate.json` after an environment's
cutover reaches that environment. This decision does not answer it: a copy
brings a page down only once prod has it. What the copy does is avoid making
that problem worse. A page that reached staging or sandbox by any of #4346's
options is kept by the copy until prod has it too, and from then on prod's
version wins. If #4346 settles on a create-only sync, the two compose: the
sync adds what the code needs, and the copy leaves it in place.

## Open questions

- **Draft and preview pages.** The command copies every live page unless
  told otherwise. `--no-drafts` leaves out drafts, and `--public-only` also
  leaves out preview pages. The deployed export task passes `--no-drafts`:
  a draft is a page nobody has announced, so it stays in prod, while preview
  is a rollout gate and not a confidentiality boundary (ADR 0028), and in
  the estate today more pages are preview than public. Whether staging
  should get drafts too is switched on in alpha-infra if the team wants it.
- **How the snapshot crosses accounts.** Prod's task writes the snapshot to
  a bucket in prod (`--out s3://...`) that staging's and sandbox's tasks may
  only read (`--from s3://...`), and that nothing but the export task may
  write. The import trusts what it is pointed at: `--from` takes any file,
  https address or bucket address, so whoever can start the import in
  staging or sandbox can apply any snapshot that says it is from prod. That
  is accepted for environments whose content is a disposable copy.
- **How often.** On demand first, then on a schedule once the team has
  watched a few runs.
- **Form recipes.** ADR 0142 moves recipes into the same database, and a
  recipe holds who a submission is emailed to. They are not copied. When
  editors can save recipes in prod, copying them needs its own decision
  about recipients, webhooks and payment settings.
- **Categories and collection records are live the moment they are saved.**
  They have no review step in prod, unlike pages.

## Alternatives considered

- **Write in staging and push selected changes up to prod.** Ids differ
  between databases, a change made in prod in the meantime is overwritten,
  and somebody still has to decide what is ready. Teams that try this
  usually stop.
- **Copy the database with `pg_dump` or a snapshot restore.** It would carry
  people, sessions and roles into staging, replace the history, and need
  the two environments to be on the same migration.
- **Delete everything and re-import, as `import-estate --force` does.** Every
  copy would give every page a new id and write two history entries per
  page, so a nightly copy would bury the history in noise.
- **Keep three independent databases and edit each by hand.** This is what
  happens with no decision.
