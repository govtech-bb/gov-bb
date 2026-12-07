# Form Recipes — How They Ship and How the API Serves Them

**Status:** Active
**Owners:** `apps/api` (runtime serving)
**Related:**
[Issue #145](https://github.com/govtech-bb/gov-bb/issues/145),
[Issue #1196](https://github.com/govtech-bb/gov-bb/issues/1196) (versioning removed),
[Decision 0017](decisions/0017-runtime-recipes-load-from-files-not-form_definitions-table.md),
[Decision 0097](decisions/0097-recipe-versioning-removed-one-flat-file-per-form.md)

> **Recipe versioning was removed (#1196).** Each form is now a single mutable
> file `recipes/{formId}.json`; publishing overwrites it and the PR diff *is* the
> record of change (git is the version history). The Phase 2 decommission (PR C)
> deleted the legacy versioned `recipes/{formId}/{version}.json` directories and
> the version-resolution fallback entirely — a form resolves to its one canonical
> recipe, with no version dimension anywhere in the runtime.

---

## TL;DR

- Recipes ship as JSON files committed to the repo at
  `apps/api/src/forms/form-definitions/recipes/{formId}.json` (one flat file per
  form).
- The API serves them from disk. A recipe change is a PR that edits the file →
  review → merge → deploy → the recipe is live. With `RECIPE_SOURCE=api_v2`,
  the API instead serves api_v2's stored recipes and reads them again every
  minute, so a recipe api_v2 holds goes live without a restart (#3214).
- The `RECIPE_SOURCE` env var defaults to `files`. `shadow` and `api_v2` read
  api_v2's stored recipes (see [Environment configuration](#recipe_source)).

---

## Where recipes live

```
apps/api/src/forms/form-definitions/recipes/
  ├── vehicle-colour-change-request.json   ← canonical (served)
  ├── passport-renewal.json                ← canonical (served)
  └── …
```

- One flat file per `formId`, named `{formId}.json`. The filename must match
  `recipe.formId` (`validate-recipes` checks this). The file carries no
  `version` field.
- The recipe JSON conforms to `serviceContractRecipeSchema` from
  `@govtech-bb/form-types` (where `version` is now optional).
- `findAll()` returns one entry per `formId` from the flat file; `findByFormId({
  formId })` resolves it. There is no version parameter and no fallback.

In the runner container these files end up at
`/app/dist/src/forms/form-definitions/recipes/`, copied by the Dockerfile
alongside the compiled API. (The pattern mirrors how `apps/api/src/email/templates/`
`.hbs` files are copied — tsc doesn't bundle non-`.ts` assets.)

---

## Lifecycle: from author to runtime

1. **A developer edits the recipe file** (see the `form-design` skill) and
   opens a PR. The PR diff is the record of change.
2. **Reviewer approves and merges the PR.** The recipe file is now on `main`.
3. **API picks it up on next boot.** `RecipeFileLoaderService.onModuleInit`
   loads each flat `{formId}.json` into the in-memory recipe map. **There is no
   hot reload** — file changes require a server restart to take effect.
4. **End-user requests `GET /form-definitions` or
   `GET /form-definitions/{formId}`** and the API returns the hydrated
   contract from that in-memory map.

The on-disk path is referenced by the API loader
(`recipe-file-loader.service.ts`, `DEFAULT_RECIPES_ROOT`) and the API
Dockerfile's runner-stage `COPY` — keep them in sync if you ever move it.

---

## Environment configuration

### `RECIPE_SOURCE`

| Value | Behavior |
|---|---|
| `files` *(default)* | Serve from disk via `RecipeFileLoaderService`. |
| `shadow` | Serve from disk, and once a minute compare the files with api_v2's stored recipes. `GET /monitoring/recipes` reports what differs (#3214). |
| `api_v2` | Serve api_v2's stored recipes, read again once a minute, without a restart. The files serve until the first good read; a failed read keeps what is served (#3214). |
| any other value | **Ignored.** A warning is logged and the API serves `files`. |

`shadow` and `api_v2` also need `FORM_RECIPES_URL` and `FORM_RECIPES_SECRET`;
see [v2-environment-variables.md](v2-environment-variables.md). Setting
`RECIPE_SOURCE` back to `files` is the rollback.

### Switching staging to `api_v2` (#3217)

Both APIs' settings live in alpha-infra. An apply only registers a new task
definition, so after each one roll the service onto it:
`aws ecs update-service --cluster simple-service-builder-staging --service ssb-api-staging --task-definition ssb-api-staging`
for api v1, and the same with `api-v2-staging` for api_v2.
Re-running the latest Deploy Staging run repeats the import, its check and
the forms smoke tests without deploying anything new.

1. Set the GitHub secret `MONITORING_API_TOKEN_STAGING` and the variable
   `FORM_RECIPES_IMPORT_STAGING=true`, then re-run Deploy Staging. Its
   "Import form recipes into api_v2" job fills the table. api v1 is still in
   `files` mode, so its check has nothing to check yet.
2. alpha-infra gives both APIs one generated `FORM_RECIPES_SECRET`, and api
   v1 `FORM_RECIPES_URL` and `RECIPE_SOURCE=shadow`. Roll api_v2, then api
   v1, and re-run Deploy Staging. The import job now fails if any stored
   recipe differs from api v1's file.
3. alpha-infra sets `RECIPE_SOURCE=api_v2`. Roll api v1, run "Check api v1's
   form recipes" with `staging` and `api_v2`, then re-run Deploy Staging for
   the smoke tests.

**Rollback.** alpha-infra sets `RECIPE_SOURCE=files`, and api v1 is rolled.
api v1 then makes no request to api_v2 and serves the recipe files in its
image. Run "Check api v1's form recipes" with `staging` and `files`, then
re-run Deploy Staging for the smoke tests. The import can stay on: in `files`
mode it changes nothing api v1 serves.

### Switching sandbox to `api_v2` (#4293)

Deploy Sandbox has the same "Import form recipes into api_v2" job (#4322),
off until the repository variable `FORM_RECIPES_IMPORT_SANDBOX` is `true`.
It runs with the api_v2 deploy role, `api-v2-github-actions-sandbox`, so
alpha-infra must first let that role call `ecs:RunTask` on the
`api-v2-sandbox` task definition. Roll the services with
`aws ecs update-service --cluster modular-forms-sandbox --service modular-forms-api-sandbox --task-definition modular-forms-api-sandbox`
for api v1, and the same with `api-v2-sandbox` for api_v2.

Then follow the staging steps above, with the sandbox names: the secret
`MONITORING_API_TOKEN_SANDBOX`, the variable `FORM_RECIPES_IMPORT_SANDBOX`,
Deploy Sandbox in place of Deploy Staging, and `sandbox` in place of
`staging` when you run "Check api v1's form recipes". The import job's own
check accepts any mode, so only that run confirms api v1 is in the mode you
set. Once the import is on, a successful import also starts Deploy Sandbox's
forms smoke tests, so a re-run tests the forms even when it builds neither
forms nor landing. The first import also fills editor_v2's Forms screen,
which lists what the `forms` table holds.

---

## Local development

### You're iterating on a recipe you already have committed

Nothing special. `pnpm dev:api` boots with `RECIPE_SOURCE=files`, loads
everything under `apps/api/src/forms/form-definitions/recipes/`. Edit the
JSON, restart the API.

---

## Verification (smoke tests)

After deploying — or after first build of the runner image — walk through:

1. **Build the runner image.**
   ```bash
   docker build -f apps/api/Dockerfile .
   ```
2. **Boot the container with defaults.** Expect a log line like:
   ```
   Loaded N forms (M recipe files) from /app/dist/src/forms/form-definitions/recipes
   ```
   `N=0` is valid if nothing has been published yet — it means the loader is
   working but the tree is empty.
3. **Hit the list endpoint.**
   ```bash
   curl http://localhost:3001/form-definitions
   ```
   Returns one entry per `formId` present on disk.
4. **Hit a specific form.**
   ```bash
   curl http://localhost:3001/form-definitions/vehicle-colour-change-request
   ```
   Returns the hydrated `ServiceContract`. `404` means the JSON file isn't
   present — check
   `/app/dist/src/forms/form-definitions/recipes/vehicle-colour-change-request/`
   inside the container.

---

## Common operations

### Publish a form (new or existing)

Add or edit the flat `{formId}.json` in a PR. Publishing an existing form
**overwrites** it in place — there is no version to bump. After merge and
deploy the API serves it.

### Retire a form

Remove the flat `apps/api/src/forms/form-definitions/recipes/{formId}.json`
in a PR. After merge and restart, the loader won't surface it.

### Edit a recipe directly

Editing the flat file by hand (via PR) is the normal path — the file *is* the
canonical recipe and the PR diff is the audit trail. Restart the API on merge.

### Recover from a malformed recipe at boot

The loader is strict: a recipe that fails schema validation throws at
startup with `Recipe {path}: ... failed validation: ...` — the API will not
boot. Fix the JSON or revert the bad commit.

### Force a recipe path mismatch error

`validate-recipes` checks that `recipe.formId` matches the flat filename. A
mismatch fails the CI gate. Treat it as a build-time issue; it should never
reach production.
