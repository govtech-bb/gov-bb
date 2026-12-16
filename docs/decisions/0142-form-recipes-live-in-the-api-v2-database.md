# 0142. Form recipes live in the api_v2 database

**Date:** 2026-12-07
**Status:** Proposed
**Related:** [#3156](https://github.com/govtech-bb/gov-bb/issues/3156) (the
epic), [#3233](https://github.com/govtech-bb/gov-bb/issues/3233) (submissions,
out of scope), [ADR 0129](./0129-deployed-content-databases-are-loaded-once-then-written-only-by-the-editor.md)
(the same rule for pages), [ADR 0134](./0134-api-v2-roles-live-in-an-api-v2-table.md)
(approvers), [ADR 0135](./0135-page-history-returns-and-a-restore-is-a-new-change.md)
(restore), [ADR 0143](./0143-editor-v2-replaces-the-form-builder-apps-which-are-frozen-now.md)
(the form builder apps)
**Will supersede**, when recipes switch in every environment (#3217) and the
recipe files are removed (#3221):
[0017](./0017-runtime-recipes-load-from-files-not-form_definitions-table.md),
[0026](./0026-unpublished-recipe-preview-is-secret-gated-per-request.md),
[0043](./0043-repo-recipe-integrity-guards-must-be-always-run.md),
[0091](./0091-recipe-publish-github-flow-is-shared-and-env-identified.md),
[0097](./0097-recipe-versioning-removed-one-flat-file-per-form.md),
[0119](./0119-recipe-files-have-one-canonical-serialization.md)

## Context

Each form's recipe is a file, `apps/api/src/forms/form-definitions/recipes/{formId}.json`
(ADR 0097). api v1 (`apps/api`) loads the files when it starts (ADR 0017). The
form builder publishes a change by opening a pull request (ADRs 0091, 0118,
0125). So a change to a form needs a pull request, a review, a merge and a
deploy to each environment.

#3156 moves the recipes into api_v2, so that editors change forms in
editor_v2 and a change needs no deploy. Submissions stay on api v1 until
#3233. So api v1 keeps the recipe contract (`ServiceContractRecipe`) and
everything it does after it reads a recipe.

These parts are on `main` already. None of them is switched on in staging or
prod:

- **A `forms` table in api_v2** (#3973): one row per form, with the recipe,
  `recipe_sha256` and an edit version. Every change goes into
  `change_events` under the entity kind `form`.
- **`import-forms`** (#3973) makes the table match the recipe files in the
  image. It adds, updates and removes rows. It is meant to run after each
  release, but no deploy workflow runs it yet. Only the CI check below runs
  it (`.github/scripts/form-recipes-chain.sh`).
- **`GET /form-recipes`** (#3976) gives every stored recipe to api v1. It
  needs `FORM_RECIPES_SECRET`, and it answers 401 to any other caller.
- **`RECIPE_SOURCE`** in api v1 (#3977): `files`, `shadow` (serve the files
  and report how api_v2 differs) or `api_v2` (serve api_v2's recipes).
- **A CI check** (#3978) that every recipe resolves the same from api_v2 as
  from its file.

No ADR records the decision these parts implement. Without one, ADRs 0017
and 0097 still read as the rule for where a recipe lives.

## Decision

**When an environment's switch is on, the api_v2 `forms` table is the one
source of truth for a form's recipe in that environment. The table has one
writer at a time: `import-forms` until editors can save recipes, then
editor_v2 in prod and a nightly copy of prod's recipes in staging and
sandbox. A second approver publishes each recipe change.**

1. **A recipe is stored as the text api v1 reads.** The column is `json`,
   not `jsonb`, because `jsonb` sorts an object's keys again, and api v1 runs
   a field's validation rules in key order. In #3973, 14 of the 95 recipes
   would have validated in a different order. `recipe_sha256` is the hash of
   the stored text, and a check constraint refuses a row whose hash does not
   match its text. Every writer produces the text with `serializeRecipe()`
   from `@govtech-bb/form-types`, as ADR 0119 requires of the files today.
   So a recipe has one byte form wherever it is stored.
2. **Each environment has one writer at a time.** Until editors can save
   recipes in an environment (#3215), the files are the only way to change a
   recipe. So `import-forms` makes the table match the files after each
   release there, in a switched environment too. From the time editors can
   save in prod, the import does not run in any environment again. It
   deletes every row that has no file, so it would delete a form created
   in editor_v2, and its copies. #4041 removes the import, and then #3221 removes the files.
   Editors save recipes in prod only, and editor_v2 is then the only writer
   in prod. In staging and sandbox, the only writer is then a nightly copy
   of prod's published recipes, and editor_v2 does not save recipes there.
   The copy does not include form config, which each environment keeps
   for itself (ADR 0059).
3. **Only api v1 reads the table.** It reads every recipe through
   `GET /form-recipes` with `FORM_RECIPES_SECRET`, once a minute. A recipe is
   never served to an anonymous caller, because it holds who a submission is
   emailed to. When api_v2 cannot answer, api v1 keeps the recipes it is
   serving: the files at a cold start, and the last complete set from api_v2
   after that. api v1 does not install a set that has a recipe it would
   refuse.
4. **The switch is made one environment at a time, with a way back.**
   `RECIPE_SOURCE` goes from `files` to `shadow` to `api_v2`. Before
   `shadow`, `import-forms` runs in that environment, by hand until a deploy
   workflow runs it. In `shadow` mode, an environment that was never
   imported reports every form as missing. Until the files are removed, the
   way back is `RECIPE_SOURCE=files`.
5. **api v1 keeps what it does after it reads a recipe.** This includes
   hydration, the visibility gate, tombstones (ADR 0021), processors and
   payment config from `form_config` (ADR 0059). The recipe contract does not
   change. The ADRs that govern it (for example 0020, 0036, 0064 and 0128)
   apply to recipes in api_v2 too.
6. **The record of a change is `change_events`, not a pull request diff.**
7. **A second approver publishes a recipe change.** An editor's save goes
   into a draft revision of the form, in a `form_revisions` table, and the
   live `forms` row does not change. The editor submits the revision. An
   approver who did not save to it publishes it, or rejects it, as for a
   page (ADR 0134). An approver who saved to a revision cannot publish it.
   A form has at most one open revision. Rejected and published revisions
   are kept. A revision stores its recipe as `json` with its
   `recipe_sha256`, as `forms` does (Decision 1). A recipe change can
   change who a submission is emailed to, so it gets at least the control a
   page change gets. The import and the nightly copy (Decision 2) do not go
   through review: the import writes what a reviewed pull request merged,
   and the copy writes what prod already published.
8. **A recipe is restored from its history.** The `forms` history trigger
   stores the recipe in the snapshot as a JSON string, not as an object,
   with `snapshot_version` 2. `jsonb` keeps a string exactly, so the
   snapshot keeps the text and its key order. The snapshot also has
   `recipe_sha256`. A restore copies that text, and the check constraint
   refuses a text that does not match the hash. A restore follows ADR 0135:
   it is a new change, it goes into a draft revision as any save does, and
   another approver publishes it. An entry with an older snapshot gets 409
   `not_restorable`. The new trigger is in place before `import-forms`
   first runs in prod, so every prod entry can be restored.
9. **A draft recipe is previewed in the forms app.** editor_v2 asks api_v2
   for a preview link to one revision. The link carries a short-lived token
   that api_v2 signs and that names that revision only. api v1 checks the
   token on each request, and reads the revision from api_v2 with the token
   and `FORM_RECIPES_SECRET`. It then does to the draft what it does to a
   live recipe (Decision 5), so the preview shows what citizens will get.
   The preview keeps the rules of ADR 0026: an unset secret turns preview
   off, the compare is constant-time, the response is `no-store`, and the
   preview writes nothing. A submission from a preview runs no processors,
   so nobody is emailed and no case is made. A preview inside editor_v2 can
   help while an editor works, but an approver checks the forms app
   preview before publishing.

## Alternatives considered

- **Keep the files, and let editor_v2 open pull requests, as the form
  builder does.** Each change would still need a merge and a deploy, and
  removing that step is the purpose of #3156.
- **Store the recipe as `jsonb`.** It sorts keys again, so some recipes
  would validate in a different order (see Decision 1).
- **Let api_v2 serve recipes to the forms app directly.** api v1 would still
  need each recipe to process submissions. Two readers would split the
  visibility gate and processor resolution between two services.
- **One import, then refuse, as for pages (ADR 0129).** The files change on
  each release until editors can save, so the table would be out of date
  after the next recipe change.
- **Keep the import running after editors can save, with a guard that
  refuses to overwrite a recipe an editor changed.** The guard would not
  protect a form created in editor_v2, which has no file, so the import
  would delete it. Stopping the import (Decision 2) leaves one writer.
- **Let an approver publish their own recipe change.** This is faster, but
  one person could then change where submissions are emailed with nobody
  else seeing it. Pages already refuse this (ADR 0134).
- **Restore by running the `jsonb` snapshot through `serializeRecipe()`.**
  It puts keys the schema names back in schema order, but not the keys an
  author chooses, such as a field's `validations`. Their order is the order
  api v1 runs the rules in, and `jsonb` has lost it.
- **Make key order not matter, then store `jsonb` everywhere.** api v1 would
  run validations in a fixed order, or `validations` would become a list.
  This changes which error 14 forms show, and it changes the recipe schema.
  Storing the text in the snapshot (Decision 8) changes neither.
- **Preview only inside editor_v2, as for pages.** A page preview only
  renders markdown. A form preview also needs what api v1 does to a recipe:
  hydration, the visibility gate and payment config. A preview built only
  in editor_v2 could show something citizens do not get.
- **Preview with one shared secret, as ADR 0026 does today.** Anyone with
  the secret could read every draft, and a draft can hold email addresses
  that nobody has approved yet. A short-lived token for one revision limits
  what a leaked link shows.

## Consequences

- A published change reaches citizens within about a minute, with no
  deploy.
- A recipe change no longer goes through a pull request. It goes through
  review in editor_v2 instead (Decision 7). The checks that run on a recipe
  file in CI (`validate-recipes`, ADRs 0043 and 0128) must run when
  editor_v2 saves a recipe, before api_v2 stores it.
- api_v2 needs a `form_revisions` table, a submit, publish and reject flow
  for forms, a new `forms` history trigger (Decision 8), a restore endpoint,
  a preview link and a draft read for api v1 (Decision 9). All of these come
  before the switch in prod (#3217).
- A recipe change made in prod reaches staging and sandbox the next night,
  not before. A change cannot be tried in staging before it goes to prod.
  The forms app preview (Decision 9) takes that place.
- Once editors save recipes in an environment, the files no longer hold
  their changes. `RECIPE_SOURCE=files`, and api v1's cold-start fallback to
  the files, then serve recipes without those changes.
- A change to a recipe file marks api_v2 as affected in nx, so its CI and
  deploys run until #3221 (#3973).
- When this ADR is accepted and #3221 is done, the six ADRs listed under
  "Will supersede" become Superseded by this ADR. `apps/form_builder` and
  `apps/form_builder_api` are removed (ADR 0143, #3222). Their ADRs end
  when #3222 removes the apps, not with this ADR (ADR 0136).

## Open questions

These are about the nightly copy (Decision 2). They must have answers
before the copy first runs:

- **Which processors belong to the recipe, and which to form config?** A
  value that differs between environments, such as a payment code or a
  ministry's email address, must come from form config. The copy would
  otherwise write prod's value into staging and sandbox.
- **What does the copy do when a recipe change breaks an environment's
  config?** Form config can name question ids, for example in a payment
  amount or a case management mapping. A prod change that renames a
  question can break the config in staging or sandbox.
- **What does a form that is new in prod do in staging and sandbox?** It
  arrives with no form config row there. Today a form with no processors
  takes no payment, so a paid form would be free.
- **Where does form config live?** `form_config` is in api v1's database,
  but editor_v2 talks to api_v2.
