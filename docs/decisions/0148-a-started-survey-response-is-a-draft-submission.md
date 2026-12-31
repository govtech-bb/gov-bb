# 0148. A started survey response is a draft row in form_submissions

**Date:** 2026-12-29
**Status:** Proposed
**Related:** #4013 (story), #4022, #4023 (the counts),
[ADR 0087](./0087-smoke-submissions-produce-zero-side-effects-every-consumer-gates.md)
(smoke submissions)

## Context

The satisfaction survey counted a person only if they finished it.
`POST /submissions` takes a whole form at once, checks every required
question, and emails the survey's inbox each time. #4013 needs the first
answer saved the moment it is given, and counted even if nothing follows. The
other answers, when they come, have to join the same response, or one person
is counted twice.

The survey also has to say which tool it is about, where until now the
service was always a form ID. And because it asks for no name or email,
nothing marks the team's own test answers.

## Decision

**The first answer is saved as one `exit-survey` row in `form_submissions`
with the status `draft`. The rest of the answers complete that same row,
once.**

1. **Two routes of their own.** `POST /survey-responses` saves the first
   answer and sends nothing. `POST /survey-responses/:id/complete` checks the
   whole survey through `SubmissionPipelineService.run`, sets the row to
   `submitted` and sends the survey's one email. `POST /submissions` still
   takes the whole survey at once. The new routes have their own rate limits,
   so survey clicks never use up an office's allowance for applications.
2. **`form_submissions` now holds rows that are not finished submissions, so
   every reader must filter by status unless it wants them.** `draft` existed
   but was unused, so this needs no migration. Today's readers are safe:

   | Reader | Why |
   | --- | --- |
   | Mission 6 counts | Applications read only `submitted`, `processing` and `complete`. The survey counts also read `draft`, on purpose (#4023) |
   | Status lookup | A row with no `submitted_at` answers `not_found` |
   | Payments | Find a row by its payment, and a survey has none |
   | Upload clean-up | Looks for upload keys, and a survey has none |
   | `/submissions` replay | Finds a row by idempotency key. A started survey's begins with `survey:`, and `/submissions` refuses those |

3. **Started responses are kept.** Most people answer only the first
   question, so these rows are the figure. The 7-day clean-up is for
   `form_drafts`, a separate table. A response counts in the month of its
   first answer (`created_at`).
4. **A tool is stored as `tool:<id>`**, checked against `TOOLS` in
   `@govtech-bb/umami-analytics`. A form ID can't contain `:`, so the two
   can't be confused. A new tool has to be in that list before the survey can
   be about it.
5. **The answers accepted are the ones in the survey's recipe**, so there is
   no second list to keep in step.
6. **Completing needs a token.** The first answer returns 32 random bytes and
   the row keeps only their SHA-256 hash, in `meta`. A wrong token and an
   unknown ID get the same 404. The stored first answer wins over whatever is
   sent later. The browser keeps the token in session storage only, because
   people use these services on shared devices.
7. **A retry gets a new token.** Only the hash is stored, so the first token
   can't be sent again. A retry with the same `Idempotency-Key` keeps the
   stored answer and replaces the token. Two requests can cross, so the
   token a browser received last may not be the one stored last. If a token is
   refused with a 404, the client sends the first answer again with the same
   key and uses the token that returns. Because the key can fetch a working
   token, it must be a random (v4) UUID, and the row keeps only its hash.
8. **A test answer is stored as `meta.test`**, set by `test: true` or by the
   smoke token. `test: true` needs no proof: it can only take an answer out of
   the counts. It still sends the email, so a check on the live site shows
   that the email works. The smoke token, sent when completing, stops the
   email, as in ADR 0087.
9. **The row has a reference code** because the column requires one. It is
   made like any other. The browser never gets it; the team's email shows it, as it
   does today.

## Alternatives considered

- **Form drafts** (`/form-drafts`): deleted after 7 days without activity, in
  a table the counts don't read, under an ID the browser chooses.
- **Two linked rows:** the counts would have to match them up, and could
  count one person twice.
- **An analytics event for the first answer:** the figures would come from
  two places that can disagree.
- **A new status, such as `started`:** clearer to read, but it needs a
  migration for a value that means what `draft` already does.
- **A token worked out from a server secret,** so that a retry returns the
  same one: a secret to set and rotate in every environment, to save the
  client a rare extra request.

## Consequences

- Anything new that reads `form_submissions` (an export, an admin list) has to
  decide what to do with `draft`. The enum says so where it is defined.
- `GET /monitoring/mission6` counts a `draft` as a response that isn't
  completed, leaves out `meta.test`, and gives a tool under its plain ID with
  `serviceType: "tool"` (#4023). A tool later removed from `TOOLS` is counted
  with no service.
- Reversing this means removing the two routes. The `draft` rows can stay:
  the counts are the only reader that will want them.
