# 0144. Tests check behaviour at the cheapest layer that can see it

**Date:** 2026-12-15
**Status:** Proposed
**Related:** [#4278](https://github.com/govtech-bb/gov-bb/issues/4278) (this
decision), [#4277](https://github.com/govtech-bb/gov-bb/issues/4277) (the
story), [#4295](https://github.com/govtech-bb/gov-bb/issues/4295) (msw in
editor_v2), [ADR 0047](./0047-live-smoke-tests-run-post-deploy-not-per-pr.md),
[ADR 0050](./0050-per-pr-preview-smoke-tests-gate-the-frontend.md),
[ADR 0086](./0086-red-deploy-smoke-is-triage-not-a-spec-update.md),
[ADR 0142](./0142-form-recipes-live-in-the-api-v2-database.md)
**Will supersede**, when it is accepted and #4279 changes the coverage gates:
[0001](./0001-coverage-thresholds-track-actuals-not-targets.md),
[0004](./0004-90pct-coverage-target-and-exemptions.md)

## Context

No ADR says which tests to write. ADRs 0001 and 0004 set coverage numbers,
and CLAUDE.md tells agents to write a test for each fix. Agents co-authored
539 of the 779 PRs that merged to `main` between 15 Sep and 15 Dec 2026.

In those 779 PRs:

- 499 (64%) edited a test file that was already there.
- Tests grew by 172k lines, and only 24k lines were removed.
- The repo now has about as many lines of tests as of source code (about
  243k and 240k). In `apps/api` the unit tests are twice the size of the
  source.

Most of these edits add tests, and that is not a problem by itself. The
problem is the tests that change when behaviour does not:

- **Tests that know how the code works.** 93 test files `vi.mock` the repo's
  own modules: landing 31, forms 10, feature_flagging 2, and the frozen
  form_builder apps 50. A test like that breaks when the code moves, even if
  the behaviour does not change. #3979 changed how forms decides what is
  visible, with no change in behaviour, and it rewrote about 480 test lines
  in 18 spec files.
- **Tests that encode one form's content.** 40 hand-written smoke specs (13k
  lines) and 14 recipe specs (3.4k lines) each encode one form's step ids,
  field ids and routes. A content review rewrites them: one review changed
  454 lines of the lodging-barracks smoke (#3045). Under ADR 0142, editors
  change forms in editor_v2 with no PR, so a test in the repo cannot follow
  the change.
- **Coverage gates on lines and functions.** `apps/api` fails CI below 98%
  of lines and 95% of functions. Each new line needs a test, whether or not
  the test checks a decision the code makes.
- **Very large test files.** `apps/api_v2/src/app.test.ts` (1,949 lines)
  changed in 37 PRs, and `apps/editor_v2/tests/workspace/remote-page-pane.test.tsx`
  (2,584 lines) changed in 28. PRs conflict in them often.

The v2 apps already show a better approach. api_v2 tests its routes over
HTTP against a real Postgres. editor_v2 renders its screens and mocks only
the network, and it has no mocks of its own modules.

## Decision

**A test checks behaviour that a user or a caller can see, at the cheapest
layer that can see it. A test changes only when that behaviour changes.**

### What each layer tests

| Layer | What it tests | Replace only | Examples |
| --- | --- | --- | --- |
| Unit | Pure logic through its exported functions: conditions, validation, expressions, parsing, mapping | Nothing | `packages/form-conditions`, `packages/expressions` |
| Integration | A route over HTTP with a real database, or a screen rendered with its real modules | The edges: network (with msw, rule 2), clock, AWS, third-party SDKs, browser APIs that jsdom lacks | `apps/api_v2` route tests, `apps/editor_v2` screen tests |
| Live smoke | A person can start each gated form from landing and submit it, on the deployed site | Only the metered geocoder, which `mockGeocoder` answers (#2679). Nothing else (ADRs 0047, 0050, 0087) | `forms-smoke.yml` |
| Repo checks | A rule that every recipe, ADR or workflow must follow | Nothing | `scripts/*-guards.ts`, `scripts/validate-recipes.ts` for committed recipe files (ADR 0043) |

Most tests are unit tests. Fewer are integration tests, and the fewest are
live smokes.

### Rules

1. **Do not mock the repo's own modules.** Replace only the edges in the
   table. If a module is hard to test without mocking its neighbours, test
   it one layer up, or move its logic into a pure function and unit-test
   that.
2. **Fake HTTP with msw, and fail on a request no test expected.** In
   frontend tests, the network edge is msw, not a replaced `fetch`
   (`vi.stubGlobal` or `vi.spyOn`). A setup file starts one msw server for
   every test. A request that no handler expected fails the test, even if
   the app catches the error. govbb-chatbot uses this pattern
   (`test/support/network-guard.ts`). Shared handlers fake each API that
   the app calls, and a test overrides one with `server.use(...)` for its
   own state, such as an error, a conflict or a lost response. Where the
   API has an OpenAPI spec, type the handlers from it (`openapi-msw`). Then
   a fake response that no longer matches the API fails the type check.
   This works only if CI type-checks the test files. editor_v2's
   `test:types` does. `apps/forms/tsconfig.json` excludes its spec and test
   files, and apps/forms has no `test:types`. An app like that adds its test
   files to a type check in CI before it types its handlers. #4295 sets this
   up in editor_v2, whose client is already typed from api_v2's
   `openapi.json`.
3. **A refactor changes no tests.** A PR that keeps behaviour and has to
   change a test has found a test that checks the implementation. That PR
   rewrites the test to check behaviour, and says so in its description.
4. **Do not write tests that repeat content.** Do not assert page copy,
   labels, recipe JSON or field lists, unless the text is itself the
   behaviour, such as an error message that tells the user what to fix.
   A rule that every form must follow goes in the repo checks, once, for
   all forms. For committed recipe files, that check goes in the always-run
   `validate-recipes` job, not in an affected-gated spec (ADR 0043). Do not
   add new per-form recipe specs. The 14 that exist read the recipe files.
   A spec that checks a form's conditional rules stays until an independent
   check of the same rules replaces it (see Consequences).
5. **The deploy gate's smoke is generated from the form's served contract.**
   It walks one happy path and submits (#4280). Keep a hand-written smoke
   only when the generated smoke cannot complete the form, such as a payment
   step. When a hand-written per-form smoke next needs a change, replace it
   with the generated smoke. If the hand-written smoke checks the form's
   conditional rules, do not replace it until an independent check of those
   rules exists (see Consequences). A red smoke is still triage, not an
   automatic spec update (ADR 0086).
6. **Coverage gates track branch coverage only.** Each project keeps a
   `branches` floor 1 to 2 points below its measured value, and raises the
   floor when coverage rises, as ADR 0001 says. Line, statement and function
   thresholds are removed (#4279). The 90% target in ADR 0004 goes, and so do
   its exemptions.
7. **Write a test when behaviour is new or a bug is fixed.** A bug fix keeps
   a test that fails without the fix. A change that adds no behaviour, such
   as a rename, a copy change, config or a refactor, adds no test.
8. **Delete tests with what they cover.** When a feature goes, its tests go
   in the same PR.
9. **One test file for each feature or route group.** Do not grow one file
   for a whole app. #4281 and #4282 split the two largest files.

### How to write a test

- **End-to-end tests only for the main journeys.** Each main journey keeps
  one happy path through its real entry point: a person submits a form (the
  deploy-gate smoke, rule 5), and an editor saves a page, submits it for
  review and publishes it in editor_v2. Test all other behaviour at the
  cheapest layer that can see it. If a PR cannot test a change at the layer
  it needs, the PR says what it tested and what is not tested. Process
  checks, such as api_v2 starting and shutting down
  (`apps/api_v2/e2e/boot.spec.ts`, `lifecycle.spec.ts`), are not journeys.
  They stay as separate tests.
- **Assert what can be observed.** Assert returned values and errors, stored
  state, emitted events and sent emails, and rendered content, accessible
  state and focus. After a rejected operation, also check that the stored
  state did not change. For example, after a rejected save, reopen the draft
  and check that the saved values are the same.
- **Keep tests reliable.**
  - Each test sets up its own state. It passes alone and in any order.
  - Wait for the event or the visible state that shows that an operation is
    complete. Do not use fixed delays, and do not poll call counts.
  - Keep required assertions unconditional. If an operation must fail,
    assert the failure directly, so that an unexpected success fails the
    test.
  - Do not hide a failure with retries, longer timeouts, skipped tests or
    weaker assertions.
- **Pass test implementations in.** Give a test implementation through a
  constructor or a function parameter (in NestJS, a provider override), not
  through a replaced module. Keep test-only branches, flags and exports out
  of production code. The exceptions are the production features that the
  live smokes need, such as the smoke submission token (ADR 0087) and the
  preview-submission allowlist.
- **A fake keeps the contract of the real implementation.** Run the same
  contract tests against a shared fake and the real implementation, so that
  the fake cannot drift. A one-off fake stays in its test file.
- **Use a real local database when queries matter**, such as queries,
  constraints, serialization and transactions. api_v2 does this. apps/api has
  no harness for it yet (#4156).
- **Use property-based tests where generated inputs can find failures that a
  few examples miss**: parsing, serialization and round trips, state
  transitions, ordering and idempotency, and complex validation rules.
  Candidates are `packages/expressions`, `packages/form-conditions`, the
  canonical recipe serialization (ADR 0119), and editor_v2's markdown and
  `legacy-ssb` conversions. `packages/govbbmarkd` already uses fast-check.
  When a generated case finds a bug, keep its smallest form as an example.
- **When you replace an implementation that must keep its behaviour, run
  the old and the new on the same inputs.** `RECIPE_SOURCE=shadow` (ADR 0142)
  and landing's `api-v2-render-parity.test.tsx` do this.

Existing tests that break these rules are fixed when a PR touches them, not
in a separate rewrite. The form_builder apps are frozen (ADR 0143) and are
left as they are until #3222 removes them.

## Consequences

- There are fewer new tests, and a PR changes a test only when it changes
  behaviour. A test change in a refactor PR is a signal for review.
- Line coverage in `apps/api` can fall after #4279. That is expected. Branch
  coverage stays gated.
- Per-form MDA rules, such as "ask for the Planning number only for a new
  licence", are conditions in the served contract. A smoke generated from
  that contract walks one path and cannot see a condition that is wrong. It
  does not replace the tests that check these rules. The existing tests
  that check a form's conditional rules and the removal of stale answers,
  such as `apply-for-offensive-waste-licence.spec.ts` and the Planning
  number checks in its hand-written smoke, stay until an independent check
  of the same rules replaces them. This ADR does not choose that check.
- The checks every form needs stay in the repo checks. #3221 must keep them
  running against the recipes that api_v2 stores.
- The knowledge in the hand-written smokes, such as masked inputs, selects
  and show/hide toggles, moves into the generated smoke's driver once, for
  each field type. The driver also keeps the geocoder interception, so that
  a smoke never calls the metered provider.
- Tests that replace `fetch` switch to msw when a PR touches them. editor_v2
  has 21 such files, and the other apps have 17.
- CLAUDE.md has a "What to test" section with these rules, so agents follow
  them by default.
- When this ADR is accepted, ADRs 0001 and 0004 are marked Superseded by
  0144 (#4279).
