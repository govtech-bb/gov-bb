# Webhook destinations — operations runbook

How to provision, rotate, and diagnose the per-MDA case-management (CMS) webhook
destinations (#1920/#2020). For **why** it works this way, see the decision
record: [`docs/decisions/0112-per-mda-webhook-destinations.md`](decisions/0112-per-mda-webhook-destinations.md).

## Model in one paragraph

A form that syncs to a CMS carries a `webhook` processor with **only a `mapping`**
(no URL/secret) in its recipe. At dispatch the API resolves the destination by
walking `form_config → mda_contact.ministry_key`, then looking that ministry key
up in the **`MDA_WEBHOOK_DESTINATIONS`** JSON secret. A miss (unmapped MDA, or a
ministry key with no JSON entry) **fails loud** → SQS retry → DLQ. Nothing is
read from AWS at runtime — the JSON arrives in `process.env` at container start.

```
formId ─▶ form_config.mdaContactId ─▶ mda_contact.ministry_key ─▶ MDA_WEBHOOK_DESTINATIONS[key] = { url, secret }
```

## The secret

`MDA_WEBHOOK_DESTINATIONS` is one AWS Secrets Manager secret, delivered to the
API as an env var via the ECS task-def `secrets` block. Shape — a JSON object
keyed by ministry:

```json
{
  "youth":     { "url": "https://cms.youth.gov.bb/api/intake",     "secret": "…" },
  "education": { "url": "https://cms.education.gov.bb/api/intake", "secret": "…" },
  "health":    { "url": "https://cms.health.gov.bb/api/intake",    "secret": "…" }
}
```

The parser is an N-ministry map, so adding a ministry is a secret edit plus the DB
link below — never a code change.

- `url` — the MDA's CMS endpoint (must be **https** and externally resolvable;
  the dispatch SSRF guard rejects non-https / internal hosts).
- `secret` — sent as the `X-API-Key` header.
- Keys must match the `ministry_key` values seeded on `mda_contact`.

## Provisioning a new MDA (engineers/ops, per environment)

Provision **before** the recipe/deploy ships — fail-loud will DLQ a form whose
destination is missing.

1. **Seed the ministry key** on the MDA's `mda_contact` row (the same row that
   serves its notification email):
   ```sql
   UPDATE mda_contact SET ministry_key = 'youth' WHERE id = '<contact-id>';
   ```
   Ensure every mapped form points at that contact
   (`form_config.mda_contact_id`), in **each** environment.
2. **Add the destination** to `MDA_WEBHOOK_DESTINATIONS` in Secrets Manager for
   that environment — add a `"youth": { "url", "secret" }` entry.
3. **Deploy** (or force a new task) so the container picks up the new secret.
4. **Verify** — `GET /monitoring/webhook-destinations` (see below) reports `ok:
   true` with the ministry listed under `configuredMinistries`.

## Ministry of Health (`health`) — the per-catchment destination

MOH is the first destination that breaks two assumptions the rest of this
runbook makes. Its Environmental Health forms (every recipe with a
`catchmentRouting` block, such as `apply-for-temporary-restaurant-permit` and
`request-an-environmental-health-officer`) route by **polyclinic catchment**.
So the `programme_code` a form sends is not fixed. The API chooses it for each
submission from the catchment of the location in the form: the address
coordinates (point-in-polygon), or else the parish.

**These forms no longer send an MDA notification email — CaMS is the only route
(#3962).** The per-polyclinic `catchment.mdaEmail` notification was removed from
the environmental-health recipes, so a submission reaches the serving
polyclinic's Environmental Health department **only through the CaMS webhook**.
The `catchment_contact` table (the per-polyclinic inbox) has since been dropped
entirely (#3967), and `mda_contact.mda_email` was never in these forms' path —
they route by catchment, not `config.mdaEmail` (the path the certificate and
other `config.mdaEmail` forms still use). (That catchment notification was the
#3962 citizen-PII leak: `catchment_contact` was seeded with the shared test
address, so an unupdated row *resolved* to it and the email was sent there.)

The `mda_contact` row still has to exist, for two reasons unrelated to email:

- the **ministry-key walk** this runbook describes (`resolveMinistryKey`) — no
  row, no `ministry_key`, no webhook destination;
- `resolveDepartmentName`, which names the department in the citizen
  confirmation email.

Don't "clean up" that row because its email looks unused.

**Routing itself still runs** — it chooses the webhook's per-polyclinic
`programme_code` and the polyclinic named on the confirmation page and applicant
email — but it no longer drives any email to a polyclinic, so the old "non-prod
must never email a real polyclinic" concern no longer applies to these forms.

**The form is `visibility: "draft"`.** Staging therefore needs
`ALLOW_PREVIEW_SUBMISSIONS` to accept a submission (ADR 0113); without it a
submission 404s, then hits the ADR 0075 "unpublished preview cannot be submitted"
400. Do **not** flip the recipe to `public` as a workaround — the post-deploy
smoke matrix only lists `visibility: public` forms, and a non-public form in that
matrix 404s and breaks the deploy gate (#1842).

### Programme codes are composed

The API composes each catchment code from two parts:

```
programme_code = <recipe mapping.programmeCode> + "_" + CATCHMENT_SUFFIX[<serving catchment>]
```

These files hold the parts:

- **The form part** is the recipe's webhook `mapping.programmeCode`. Each form
  has its own, so one polyclinic has a different CaMS queue for each form.
- **The catchment part** is `CATCHMENT_SUFFIX` in
  [`apps/api/src/catchment/polyclinic-routing.ts`](../apps/api/src/catchment/polyclinic-routing.ts).
  All catchment forms share it.
- **The redirect** is `SERVING_CATCHMENT` in the same file. It applies before
  the suffix is looked up. Frederick Miller has no Environmental Health
  Department of its own, so its catchment goes to St. Philip. The code, the
  polyclinic named on the confirmation page and the polyclinic named in the
  applicant email are all St. Philip's. So the eight GeoJSON catchments give
  **seven** codes for each form.
- `CatchmentRoutingService` in
  [`apps/api/src/catchment/catchment-routing.service.ts`](../apps/api/src/catchment/catchment-routing.service.ts)
  joins the parts (`programmeCodeFor`).

There is no longer a table of codes for each form. It was removed in #2336
(#2329). A new catchment form needs no routing change: its recipe's
`programmeCode` is enough. But a checked-in catchment recipe must also have its
seven expected codes in `EXPECTED` in
[`apps/api/src/catchment/catchment-routing.service.spec.ts`](../apps/api/src/catchment/catchment-routing.service.spec.ts).
A test there fails until every catchment recipe is in that table. Codes must
keep the `<FORM>_<CATCHMENT>` shape:
CaMS reads the form and the polyclinic from the code to move a case to the same
form at another polyclinic. It kept that when it closed
govtech-bb/case-management#826 as not planned.

**Worked example.** `request-an-environmental-health-officer` has
`mapping.programmeCode: "ENV_HEALTH_OFFICER"`.

| Event location (catchment) | Serving catchment | Suffix | Composed code |
|---|---|---|---|
| Sir Winston Scott Polyclinic | Sir Winston Scott Polyclinic | `WINSTON_SCOTT` | `ENV_HEALTH_OFFICER_WINSTON_SCOTT` |
| Frederick Miller Polyclinic | St. Philip Polyclinic (redirected) | `ST_PHILIP` | `ENV_HEALTH_OFFICER_ST_PHILIP` |

The codes are **CaMS-issued**. The ministry's CaMS must have a programme with
exactly each composed code, or the webhook sends a code CaMS does not know and
the submission dead-letters. So a rename starts in CaMS. (The temporary
restaurant codes changed from `TEMP_RESTAURANT_LICENCE_*` to
`TEMP_RESTAURANT_PERMIT_*` in #2514, when the service became a permit.)

The API checks its own parts at boot:

- `CATCHMENT_SUFFIX` must have a key for every serving catchment and no other
  key. A missing key, a typo or a key left behind for a redirected catchment
  **throws at boot**, by design. Keys must match the GeoJSON `properties.name`
  values.
- A recipe with `catchmentRouting` but no mapped webhook `programmeCode` is
  refused when it loads, and by `pnpm validate-recipes`.

The boot checks do not ask CaMS. For that, use the programme audit below.

### Checking that an environment's CaMS has every code

The programme audit (#3986) compares the codes that the served recipes can send
with the programmes in each ministry's CaMS. It reads CaMS's
`GET /api/programmes` at the destination that the ministry key resolves to. It
checks the recipes that api v1 serves now (from files or from api_v2).

It checks these codes:

- **A fixed form:** each mapped webhook's `mapping.programmeCode`.
- **A catchment form:** the seven composed codes, one for each serving
  catchment. If the API finds no catchment for a submission, the webhook sends
  the bare `mapping.programmeCode` (`programmeCodeOverride ?? mapping.programmeCode`
  in `apps/api/src/forms/submissions/processors/webhook-mapping.ts`). The audit
  does not check that bare code.

The audit runs after boot, after api v1 installs a new recipe set from api_v2,
and on a monitoring request when the last result is one minute old or older.
After a new set is installed, a monitoring request waits for the audit of that
set. It does not get the result for the old set.

Call the monitoring endpoint with the monitoring admin token
(`MONITORING_API_TOKEN`):

```bash
curl -s -H "Authorization: Bearer $MONITORING_API_TOKEN" \
  https://<api-host>/monitoring/webhook-destinations
```

The result is in `data.programmes`. It is separate from the destinations audit
fields in `data` (see [Deploy-time audit](#deploy-time-audit)), so
`data.programmes.ok` and `data.ok` are two different checks.

```jsonc
{
  "checkedAt": "2026-12-15T12:00:00.000Z",
  "failedAt": null,
  "ok": false,
  "problems": [
    {
      "formId": "request-an-environmental-health-officer",
      "ministryKey": "health",
      "code": "ENV_HEALTH_OFFICER_ST_PHILIP",
      "kind": "missing" // or "test_mismatch" or "team_archived"
    }
  ],
  "unreachable": [
    { "ministryKey": "youth", "reason": "GET /api/programmes not deployed" }
  ]
}
```

Read the fields in this order:

1. **`checkedAt`** is the time the last successful audit read the recipes. It
   must not be `null`, and it must be after the change you want to check.
   `null` means that no audit has completed yet.
2. **`failedAt`** must be `null`. A time means that the latest audit failed
   (api v1 could not read the forms' ministries). The other fields are then
   from an earlier audit, maybe of an earlier recipe set, so they are not
   current. Ask again after one minute.
3. **`unreachable`** lists what the audit could not check, with a `ministryKey`
   and a `reason`. The codes of those forms are not checked, so they are not in
   `problems`. Not every entry is a CaMS failure:
   - `no destination in MDA_WEBHOOK_DESTINATIONS`: the ministry has no entry in
     the secret. For example, production has no `health` entry yet (#2211), so
     no `health` code is checked there.
   - `form "<id>" has no ministry key (form_config → mda_contact)`, with
     `ministryKey: ""`: the form has no `form_config` row or no `mda_contact`
     link.
   - A destination URL that is not https, points to an internal address or
     does not resolve.
   - A CaMS that did not answer, timed out after 5 s, refused the key or sent
     an unexpected answer. `GET /api/programmes not deployed` (a `404`) means
     that CaMS does not have that endpoint yet
     (govtech-bb/case-management#851).
4. **`ok`** is `true` when `problems` is empty. It does not mean that every
   code was checked.

The audit is a full pass only when `checkedAt` is recent, `failedAt` is `null`,
and both `problems` and `unreachable` are empty. With entries in `unreachable`,
`ok: true` means only that the audit found no problems among the codes it could
check.

What to do for each `kind`:

- **`missing`**: that ministry's CaMS has no programme with this code. Create
  the programme in that CaMS, or fix the recipe's `programmeCode` (or the
  suffix) if the code is wrong.
- **`test_mismatch`**: a code that starts `E2E_` must be an `is_test`
  programme, and any other code must not be one (ADR 0087, #3533 amendment).
  Fix the programme's test flag in CaMS, or fix the code.
- **`team_archived`**: the programme belongs to an archived team in CaMS. Move
  the programme to an active team, or move the form to another programme.

**Changing the code fixes new submissions only.** A queued submission keeps
the code it was sent with: the queue message holds the recipe's processors and
the resolved catchment code from the time of submission
(`SqsProducerService.enqueue`), and a retry or redrive uses them again
(`SqsConsumerService.toEvent`). So before you redrive the DLQ, make sure CaMS
accepts the old code (for example, it has an active programme with that code
and the right test flag). If it does not, the messages need a corrected replay.

Sandbox and staging deploys fail when `problems` is not empty (#3987). An
unreachable CaMS does not fail them. They also fail, as "not checked", when
they get no usable audit:

- the monitoring token secret is not set, or api v1 refuses it (`401` or
  `403`);
- the audit is not in the expected shape;
- no current audit comes within the wait (300 s by default). An audit is
  current when `checkedAt` is a time after the check started and `failedAt`
  is `null`. Until then the check asks again, also through an older api v1
  release, another HTTP error or no answer.

Staging skips the check when its recipe import failed. Production deploys only
report the results, as warnings in the job summary, and never fail.

### Environment status

| | staging | production |
|---|---|---|
| `health` in `MDA_WEBHOOK_DESTINATIONS` | provisioned | **outstanding** (#2211) |
| `mda_contact` row + `form_config` link | provisioned | **outstanding** (#2211) |
| `POLYCLINIC_EMAILS` | test inbox, by design | real inboxes pending (#2211) |
| `MDA_REQUIRE_RECIPIENT` | unset (override active) | must be set |
| CMS programme codes | check with the programme audit (above) | same — codes do not differ by env |

The codes are the same in every environment: the form part is in the recipe
and the suffixes are in code. If prod ever needs different codes, neither is the
right home for them, and the DB-backed routing table (design spec §11, deferred
on purpose) comes back on the table.

Staging provisioning history: #2150. Prod cutover: #2211.

## Rotating a URL or secret

Task-def secrets freeze at container start, so **rotation requires a redeploy**:

1. Edit the `MDA_WEBHOOK_DESTINATIONS` secret (change that ministry's `url` /
   `secret`).
2. Redeploy / force a new task.
3. Confirm via the audit endpoint.

(If zero-deploy rotation is ever required, the same JSON can be read through the
`aws-secrets` runtime-fetch pattern — see decision doc §2.4/§5.)

## Diagnosing

### Deploy-time audit
At boot the API logs, and `GET /monitoring/webhook-destinations` returns:

```jsonc
{
  "issues": [],                 // JSON parse/validation problems (no secret values)
  "missingMinistries": [],      // ministry_key on an mda_contact but absent from the JSON
  "configuredMinistries": ["youth", "education", "health"],
  "ok": true
}
```

`missingMinistries` non-empty ⇒ a provisioning gap: submissions to those MDAs'
forms will DLQ until the JSON entry is added. (Admin-token gated; carries no
secret values.)

### A form's submissions are dead-lettering
- Check the audit for a missing ministry.
- Confirm the form's `form_config` row references the right `mda_contact`, and
  that contact has the expected `ministry_key`.
- Confirm the JSON entry's `url` is https + reachable.
- Once fixed (and redeployed, if the secret changed), **redrive the DLQ** — the
  case `code` is the submission reference and delivery is idempotent
  (`X-Idempotency-Key`), so replays are safe.
- If the cause was a programme code, a redrive sends the old code again. See
  [Checking that an environment's CaMS has every code](#checking-that-an-environments-cams-has-every-code)
  before you redrive.

## Related

- Decision record: `docs/decisions/0112-per-mda-webhook-destinations.md`
- Processor: `apps/api/src/forms/submissions/processors/webhook.processor.ts`
- Resolver: `apps/api/src/forms/webhook-destinations/`
- Recipe lint (CI gate): `scripts/webhook-recipe-guards.ts` (via `pnpm validate-recipes`)
- Catchment routing data (MOH): `apps/api/src/catchment/polyclinic-routing.ts`
- Config email degrade: `EmailProcessor.resolveConfigRecipient` (the `catchment` email recipient was retired in #3967)
