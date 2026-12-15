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
Nothing in **these forms'** email path reads the `catchment_contact` table (the
per-polyclinic inbox) any more, and `mda_contact.mda_email` was never in their
path — they route by catchment, not `config.mdaEmail` (the path the certificate
and other `config.mdaEmail` forms still use). (That catchment notification was
the #3962 citizen-PII leak: `catchment_contact` was seeded with the shared test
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
(#2329). A new catchment form needs no code change: its recipe's
`programmeCode` is enough. Codes must keep the `<FORM>_<CATCHMENT>` shape:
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

The programme audit (#3986) compares every code a recipe can send with the
programmes in its ministry's CaMS. For a fixed form that is its
`mapping.programmeCode`. For a catchment form it is the seven composed codes.
It reads CaMS's `GET /api/programmes` at the destination the ministry key
resolves to. It covers the recipes api v1 is serving (from files or from
api_v2), and it refreshes at most once a minute.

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
    { "ministryKey": "youth", "reason": "…" }
  ]
}
```

What to do for each `kind`:

- **`missing`**: that ministry's CaMS has no programme with this code. Create
  the programme in that CaMS, or fix the recipe's `programmeCode` (or the
  suffix) if the code is wrong.
- **`test_mismatch`**: a code that starts `E2E_` must be an `is_test`
  programme, and any other code must not be one (ADR 0087, #3533 amendment).
  Fix the programme's test flag in CaMS, or fix the code.
- **`team_archived`**: the programme belongs to an archived team in CaMS. Move
  the programme to an active team, or move the form to another programme.

`unreachable` lists a ministry whose CaMS the audit could not read. Its codes
are not checked, so they do not appear in `problems`. A `404` from CaMS means
that CaMS does not have `GET /api/programmes` deployed yet
(govtech-bb/case-management#851).

Sandbox and staging deploys fail when `problems` is not empty (#3987). An
unreachable CaMS does not fail them. Production deploys only report the
results in the job summary.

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

## Related

- Decision record: `docs/decisions/0112-per-mda-webhook-destinations.md`
- Processor: `apps/api/src/forms/submissions/processors/webhook.processor.ts`
- Resolver: `apps/api/src/forms/webhook-destinations/`
- Recipe lint (CI gate): `scripts/webhook-recipe-guards.ts` (via `pnpm validate-recipes`)
- Catchment routing data (MOH): `apps/api/src/catchment/polyclinic-routing.ts`
- Catchment/config email degrade: `EmailProcessor.resolveCatchmentRecipient` / `resolveConfigRecipient`
