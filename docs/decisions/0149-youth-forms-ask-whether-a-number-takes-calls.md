# 0149. Youth forms ask whether a number takes calls; they don't check it

**Date:** 2026-12-30
**Status:** Accepted
**Related:** [#4525](https://github.com/govtech-bb/gov-bb/issues/4525) (this
change), [#4493](https://github.com/govtech-bb/gov-bb/issues/4493) (the
options), [#4201](https://github.com/govtech-bb/gov-bb/issues/4201) (the
emergency number hint)

## Context

Division of Youth Affairs officers call an applicant first. Some numbers only
work on WhatsApp. When a call fails, the officer can't tell whether to call
again, use WhatsApp or give up.

The phone check proves only that a number has a valid format. We looked at two
ways to learn more, a number lookup service and a code sent by SMS. Neither
shows that someone takes regular calls on the number, and both add a supplier,
a cost and a way for an applicant to get stuck.

## Decision

**Ask the applicant.** After the main contact number, the form asks "Can we
call this number?", with the answers `yes` and `whatsapp-only`.

- The question is optional and never blocks anyone. Officers treat a blank
  answer as "call first".
- "No, WhatsApp only" shows a short message asking for a number that takes
  calls, if the applicant has one.
- It is asked once, about the person the form treats as the main contact: the
  applicant, a parent for a younger applicant, or in Cultural Training the
  guardian who is registering someone else, whatever that person's age. Each
  form keeps its own rule. "Other" and emergency numbers don't get the
  question.
- Get Hired takes up to three numbers, so it asks "Can we call the first
  number?", and its message asks for a number that takes calls to go first.
- Every main number also gets the hint "Make sure this number can receive phone
  calls.", except on Pathways. Its own hint already says we will call.
- We don't look numbers up or send codes to check them.

## Consequences

- The answer is what the applicant told us, not proof. It can be wrong or go
  out of date.
- On a form that sends submissions to officers, they see the answer beside the
  number. A blank answer is left out, not shown as empty.
- A form that asks this later uses the same two values, so answers can be
  compared across forms.
- The question's age condition repeats the form's own rule for who the main
  contact is. If that rule changes, change both.
