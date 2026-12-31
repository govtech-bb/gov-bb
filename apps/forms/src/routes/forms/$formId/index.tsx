import {
  createFileRoute,
  notFound,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { canDropPreviewToken } from "../../../lib/preview-url";
import {
  evaluateFormView,
  buildRepeatPages,
  nextRepeatCount,
  restoreRepeatCounts,
  repeatStepConcactenator,
  contractQueryOptions,
  formMetaQueryOptions,
} from "@forms/lib";
import {
  FormRenderer,
  FormError,
  ApplicationClosed,
  NotFound,
} from "@forms/components";
import { ErrorPage } from "../../../components/error-page";
import { isFormClosed } from "@govtech-bb/form-types";
import {
  formSearchParamSchema,
  type FormSearchParams,
} from "../../../types/form-search-param.type";
import { useForm, useStore, revalidateLogic } from "@tanstack/react-form";
import type { FormValues, FormMeta, SubmissionState } from "@forms/types";
import React from "react";
import { v4 as uuidv4 } from "uuid";
import {
  clearFormState,
  getFormData,
  storeFormData,
  getRepeatCounts,
  storeRepeatCounts,
  unmarkStepsCompleted,
  storeSubmissionState,
  getSubmissionState,
  clearSubmissionState,
  persistFormStartTime,
  getFormStartTime,
  clearFormStartTime,
} from "../../../lib/session-storage";
import { elapsedSeconds } from "../../../lib/submit-duration";
import { buildApplicantAnswers } from "../../../lib/applicant-answers";
import {
  formatDataForSubmission,
  postFormSubmission,
  FormFetchError,
  FormValidationError,
} from "@forms/form-api";
import { trackEvent } from "../../../lib/analytics";
import { LANDING_URL } from "../../../config/landing";
import {
  findStaleDefinitionStep,
  resolveServerFieldErrors,
} from "../../../lib/server-field-errors";
import { resolveConditionalMarkdown } from "@govtech-bb/form-conditions";
import { formCategory, rememberFormCategory } from "../../../lib/form-category";
import { browserInfo } from "../../../lib/browser-info";
import {
  resolveSubmissionOutcome,
  applyPaymentReturn,
} from "../../../lib/submission-outcome";

export const Route = createFileRoute("/forms/$formId/")({
  component: RouteComponent,
  errorComponent: FormError,
  validateSearch: (search): FormSearchParams =>
    formSearchParamSchema.parse(search),
  beforeLoad: ({ location }) => {
    // Old builder links must never open the live, submittable form.
    if (Object.hasOwn(location.search, "draft")) {
      throw notFound({ data: "expired-draft" });
    }
  },
  notFoundComponent: ({ data }) =>
    data === "expired-draft" ? (
      <ErrorPage
        title="This form preview has expired"
        intro="This link was for a draft that is no longer available."
        suggestions={[
          "To review the form, ask the sender for a new preview link.",
          "To apply, look up the service in the directory.",
        ]}
        primary={{ label: "Browse services", href: `${LANDING_URL}/services` }}
      />
    ) : (
      <NotFound />
    ),
  /**
   * Two-tier caching loader:
   *
   * 1. Tier 1 — Fetch (or serve from cache) the ClientServiceContract.
   *    Cache key: ["service-contract", formId, preview | null]
   *    This gives us the current `version` without building the form first.
   *    The preview token (from `?preview=`) is forwarded here so an operator
   *    can preview a non-public form.
   *
   * 2. Version check — The formMetaQueryOptions key includes the version.
   *    If a FormMeta for this exact (formId, version) pair is already in the
   *    TanStack Query cache, ensureQueryData returns it immediately (sub-ms).
   *    If the version has changed (or this is the first load), the queryFn
   *    runs buildForm() and the result is stored under the new key.
   *
   *    Cache key: ["form-schema", formId, version, preview | null]
   *
   * On navigation back to this route, the first call resolves from the
   * in-memory cache; the contract re-validates after 60 s in the background
   * so version bumps are caught on the next full navigation.
   */
  loader: async ({ params, context, deps }): Promise<FormMeta> => {
    const { queryClient } = context;

    // Tier 1: get the contract (from cache or server).
    const clientContract = await queryClient.ensureQueryData(
      contractQueryOptions(params.formId, deps.preview),
    );
    // Analytics events tag the form with the category the API sends (#3250).
    rememberFormCategory(clientContract.formId, clientContract.category);

    // Tier 2: get or build the FormMeta for this specific (version, preview) pair.
    const formMeta = await queryClient.ensureQueryData(
      formMetaQueryOptions(params.formId, clientContract, deps.preview),
    );

    // A feedback form (one declaring `referring-service`, e.g. the exit survey)
    // is only reachable from another form's "Give feedback" link, which sets
    // `?source=`. Later steps may drop it from the URL, so the value saved
    // earlier in the session also counts. Anyone landing on it directly has no
    // service to give feedback about, so send them home.
    const fieldId = findReferringServiceFieldId(formMeta);
    if (fieldId && !deps.source && !getFormData(formMeta.formId)?.[fieldId]) {
      throw redirect({ href: LANDING_URL });
    }

    return formMeta;
  },
  loaderDeps: ({ search }: { search: FormSearchParams }) => ({
    preview: search.preview,
    source: search.source,
  }),
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData
          ? `Government Services | ${loaderData.formTitle}`
          : "Government Services",
      },
    ],
  }),
});

function RouteComponent() {
  const formMeta = Route.useLoaderData();
  const { preview } = Route.useSearch();
  const { closingDateTime } = formMeta;
  // #1936: a form past its closing datetime shows the closed page instead of the
  // renderer. Previewing an unpublished recipe (?preview=) bypasses the gate so
  // an operator can still review a closed form. This gate is a wrapper so the
  // form view's hooks are never called conditionally (rules-of-hooks).
  if (
    !preview &&
    closingDateTime &&
    isFormClosed(closingDateTime, new Date())
  ) {
    return (
      <ApplicationClosed
        formId={formMeta.formId}
        serviceTitle={formMeta.formTitle}
        closingDateTime={closingDateTime}
        contactDetails={formMeta.contactDetails}
      />
    );
  }
  return <FormView key={formMeta.formId} />;
}

function FormView() {
  const formMeta = Route.useLoaderData();
  const { step, preview, source, payment, returnTo } = Route.useSearch();
  const navigate = useNavigate({ from: "/forms/$formId/" });
  // Rehydrate the committed submission outcome on a confirmation-step reload so
  // the renderer doesn't bounce the citizen off it (submissionState is React
  // state and is otherwise lost on refresh). A lazy initialiser — not an effect
  // — so the value is present on the first render, before the renderer's
  // "no submissionState → redirect" effect runs. On any other step this is a
  // fresh session: ignore (and later clear) any stale persisted outcome.
  //
  // When the citizen returns from EzPay (`?payment=success|failed` set by the
  // API's redirect handler), fold that outcome into the rehydrated state so the
  // confirmation flips to the paid receipt / failure panel. sessionStorage
  // survives the same-tab round-trip to EzPay and back, so the stored state
  // (reference, amount, …) is still present to merge into.
  const [submissionState, setSubmissionState] = React.useState<
    SubmissionState | undefined
  >(() => {
    if (step !== "submission-confirmation") return undefined;
    const stored = getSubmissionState(formMeta.formId) ?? undefined;
    return stored ? applyPaymentReturn(stored, payment) : stored;
  });

  // A page load that finds this form already started in the tab (a refresh,
  // or the reload after the form changed, #3901) is the same application:
  // keep the first start time, so `duration_seconds` covers all of it, and
  // count no second start. A successful submit clears the start time. The
  // receipt starts nothing: the next application in the tab starts its own
  // timer on its first form step.
  React.useEffect(() => {
    if (step === "submission-confirmation") return;
    if (getFormStartTime(formMeta.formId) !== null) return;
    trackEvent("form-start", {
      form: formMeta.formId,
      category: formCategory(formMeta.formId),
      ...browserInfo(),
    });
    persistFormStartTime(formMeta.formId);
  }, [formMeta.formId, step]);

  // Secret hygiene: once a `?preview=` token has unlocked the form, drop it from
  // the URL (matching landing) so the secret doesn't linger in history. Only
  // where the shared cookie can persist (forms and API same-site) — the API
  // minted it on the first credentialed fetch, so the loader re-runs with a
  // cookie-only fetch and stays unlocked. On cross-site Amplify previews the
  // cookie is inert, so we keep the token or the refetch would 404 (#1646 P3).
  React.useEffect(() => {
    if (!preview) return;
    if (!canDropPreviewToken(window.location.hostname)) return;
    navigate({
      search: (prev) => ({ ...prev, preview: undefined }),
      replace: true,
    });
  }, [preview, navigate]);

  // Mount-only: a fresh load on any step other than the confirmation means we
  // are not viewing a committed outcome, so discard any submissionState left in
  // storage by an earlier submission this session — it must not resurface as a
  // stale confirmation. In-app navigation to the confirmation step does not
  // remount, so the freshly-set state is unaffected.
  React.useEffect(() => {
    if (step !== "submission-confirmation") {
      clearSubmissionState(formMeta.formId);
    }
    // Intentionally mount-only: reads the initial step; deps left empty.
  }, []);

  // Persist the committed outcome so a refresh on the confirmation step can
  // rehydrate it (see the submissionState initialiser above).
  React.useEffect(() => {
    if (submissionState) {
      storeSubmissionState(formMeta.formId, submissionState);
    }
  }, [formMeta.formId, submissionState]);

  // The stored outcome now carries the applicant's answers, so the printed
  // copy survives a refresh (#2587) — but it would otherwise sit in the tab
  // until it is closed. On a shared or kiosk device the next person can press
  // Back onto this step and print someone else's submission. Following a link
  // off the confirmation says the applicant is finished with it, so drop the
  // answers from storage then — the receipt itself (reference, paymentUrl,
  // amount) is kept, so a pending payment's return from EzPay is unaffected,
  // and the page in front of them keeps rendering from React state. A
  // same-page anchor (the skip link) is not an exit. Best-effort only: a
  // browser serving Back from its bfcache never reloads the page, so this
  // never fires, and an applicant who walks away without clicking anything
  // doesn't trigger it either.
  React.useEffect(() => {
    if (step !== "submission-confirmation" || !submissionState) return;

    const handleExit = (event: MouseEvent) => {
      // Only a plain, unmodified left click actually leaves the page — a
      // Ctrl/Cmd-click opens a new tab and leaves this one in place, and a
      // handler upstream may already have taken this click (e.g. the Continue
      // to payment button's own onClick).
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const anchor = (event.target as Element | null)?.closest?.("a");
      const href = anchor?.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      // Compare the raw attribute, not the browser-normalised `anchor.href`
      // (lower-cased host, default port dropped, trailing slash added to a
      // bare origin) — `paymentUrl` is stored and rendered verbatim.
      if (href === submissionState.paymentUrl) return;
      storeSubmissionState(formMeta.formId, {
        ...submissionState,
        sections: undefined,
      });
    };

    document.addEventListener("click", handleExit);
    return () => document.removeEventListener("click", handleExit);
  }, [step, submissionState, formMeta.formId]);

  // Restore pages only when opening the application, not while editing answers.
  const [draftAnswers] = React.useState<FormValues>(
    () => getFormData(formMeta.formId) ?? {},
  );
  const [repeatCounts, setRepeatCounts] = React.useState(() =>
    restoreRepeatCounts(
      formMeta.steps,
      draftAnswers,
      getRepeatCounts(formMeta.formId),
    ),
  );
  const { steps, repeatSettings } = React.useMemo(
    () => buildRepeatPages(formMeta.steps, repeatCounts),
    [formMeta.steps, repeatCounts],
  );

  // The Idempotency-Key last sent, and the answers sent with it. The API
  // answers a key it already holds with the record it saved first, whatever
  // the new answers are (#4424). So answers edited after Back, or after a
  // failed submit, go under a new key; the same answers sent again keep the
  // key, so a retry cannot save them twice.
  const lastSentRef = React.useRef<{ key: string; payload: string }>(undefined);

  // When a citizen arrives via another form's "Give feedback" link, the URL
  // carries `?source=<originating-formId>`. Seed it into the conventional
  // `referring-service` field (declared by feedback recipes such as the exit
  // survey) so the submission records which form the feedback is about. By
  // convention rather than hard-coding a step id: any recipe that declares a
  // `referring-service` field captures it; forms that don't are unaffected.
  const referringServiceFieldId = source
    ? findReferringServiceFieldId(formMeta)
    : undefined;
  const sourceDefaults =
    source && referringServiceFieldId
      ? { [referringServiceFieldId]: source }
      : {};

  // Drop obsolete draft keys only after recovering the repeated pages (#4459).
  const [savedAnswers] = React.useState(() => {
    const fieldIds = new Set(steps.flatMap((s) => s.fields.map((f) => f.id)));
    return Object.fromEntries(
      Object.entries(draftAnswers).filter(([id]) => fieldIds.has(id)),
    );
  });

  const form = useForm({
    // Reward early, punish late: hold validation until a submit attempt
    // (each step's Continue triggers validateField(…, "submit")), then
    // revalidate on change so errors clear as the user fixes them.
    validationLogic: revalidateLogic({
      mode: "submit",
      modeAfterSubmission: "change",
    }),
    defaultValues: {
      ...(formMeta.defaultValues as FormValues),
      ...savedAnswers,
      // Spread last so the URL-provided source wins over any stale persisted
      // value for the (read-only) referring-service field.
      ...sourceDefaults,
    },
    onSubmit: async ({ value }) => {
      const values = value as FormValues;
      // Use the answers TanStack actually submits, even if the screen has
      // not rendered the last edit yet. Keep this view across the request.
      const submitted = evaluateFormView(steps, values);
      const { hiddenFields, visibleRepeats, datePartsById } =
        submitted.submissionFields(repeatSettings);
      const formattedData = formatDataForSubmission(
        values,
        visibleRepeats,
        hiddenFields,
        datePartsById,
      );
      // A failed submission: the general failure panel, or with a stale step
      // the form-changed panel. Both start from this state.
      const failed: SubmissionState = {
        submissionSuccess: false,
        hasPayment: false,
        referenceNumber: "",
        date: "",
        serviceName: formMeta.formId,
      };
      const payload = JSON.stringify(formattedData);
      const lastSent = lastSentRef.current;
      const idempotencyKey = !lastSent
        ? formMeta.idempotencyKey
        : lastSent.payload === payload
          ? lastSent.key
          : uuidv4();
      lastSentRef.current = { key: idempotencyKey, payload };
      let response;
      try {
        response = await postFormSubmission(
          { ...formMeta, idempotencyKey },
          formattedData,
          preview,
        );
      } catch (error) {
        // The server told us which answers it rejected (422 + meta.errors).
        // Put those messages back on the fields they name and return the
        // citizen to the step holding the first one, so they can see and fix
        // it — rather than the generic failure panel and a retry that would
        // fail identically (#1257). A bundle nothing maps to (a step a
        // condition hides, a repeatable step's per-instance shape) falls
        // through to the panel: no feedback at all is worse than imprecise
        // feedback.
        if (error instanceof FormValidationError) {
          // A bundle that names a step or a field this copy of the form does
          // not have: the browser kept an old definition (#3886). The citizen
          // cannot fix a field the form does not show, so tell them the form
          // changed and offer a reload (#3901). Checked against the contract's
          // steps, keyed as the API keys the bundle: every step, not only the
          // visible ones (a field a condition hides is not a missing field),
          // and a repeatable step with all its fields, before the split
          // across a shared page and one page per instance. Only a 422 is
          // the API's verdict on the answers: makeFetch also throws this
          // error for any other status that carries `meta.errors`.
          const staleStepId =
            error.status === 422
              ? findStaleDefinitionStep(error.errors, formMeta.steps)
              : undefined;
          if (staleStepId) {
            trackEvent("form-submit-error", {
              form: formMeta.formId,
              category: formCategory(formMeta.formId),
              errors: "stale-definition",
            });
            setSubmissionState({
              ...failed,
              staleDefinitionStepId: staleStepId,
            });
            return;
          }
          const { byFieldId, stepId } = resolveServerFieldErrors(
            error.errors,
            submitted.visibleSteps,
          );
          if (stepId) {
            for (const [fieldId, messages] of Object.entries(byFieldId)) {
              form.setFieldMeta(fieldId, (prev) => ({
                ...prev,
                isValid: false,
                errors: messages,
                errorMap: { ...prev?.errorMap, onServer: messages[0] },
              }));
            }
            trackEvent("form-submit-error", {
              form: formMeta.formId,
              category: formCategory(formMeta.formId),
              errors: "validation",
            });
            void navigate({
              search: (prev: Record<string, unknown>) => ({
                ...prev,
                step: stepId,
              }),
            });
            return;
          }
        }
        // `network` only when no readable response came back (makeFetch's
        // status 0: offline, or a gateway error the browser blocked). Anything
        // else is `server`: an HTTP error status (5xx, 429), a 422 that maps
        // to no visible step, or any other thrown error (#3835).
        trackEvent("form-submit-error", {
          form: formMeta.formId,
          category: formCategory(formMeta.formId),
          errors:
            error instanceof FormFetchError && error.status === 0
              ? "network"
              : "server",
        });
        // Commit a failed state so the confirmation step shows the
        // "Something went wrong" panel with a retry, instead of leaving the
        // citizen frozen with no feedback. No response means no reference data.
        setSubmissionState(failed);
        return;
      }

      // Fill the confirmation body's per-answer passages (#2068) NOW, while the
      // answers are still in the form store: `clearFormState` below drops the
      // draft on success, so a refresh on the confirmation step would otherwise
      // have no values to branch on and would fall back to the neutral passage
      // while the applicant's email showed the real one. Persisted with the rest
      // of the outcome, so it survives the reload.
      const confirmationStep = submitted.steps.find(
        (step) => step.stepId === "submission-confirmation",
      );
      const resolvedMarkdown = confirmationStep
        ? resolveConditionalMarkdown(confirmationStep, submitted.visibleValues)
        : undefined;

      const { subState, event } = resolveSubmissionOutcome(
        response,
        resolvedMarkdown,
        buildApplicantAnswers(submitted),
      );
      if (subState) {
        setSubmissionState(subState);
      }
      if (event?.name === "form-submit-success") {
        // Submission saved server-side — drop the local draft so the next visit
        // starts fresh. Gated on the success event (not submissionSuccess) so
        // the payment-init error path keeps the answers for its Try again flow.
        clearFormState(formMeta.formId);
        trackEvent("form-submit", {
          form: formMeta.formId,
          category: formCategory(formMeta.formId),
          duration_seconds: elapsedSeconds(getFormStartTime(formMeta.formId)),
        });
        clearFormStartTime(formMeta.formId);
      } else if (event) {
        trackEvent("form-submit-error", {
          form: formMeta.formId,
          category: formCategory(formMeta.formId),
          errors: event.reason ?? event.name,
        });
      }
    },
  });

  const formValues = useStore(
    form.store,
    (state) => state.values,
  ) as FormValues;

  // Persists form data on accidental refresh or navigation
  React.useEffect(() => {
    storeFormData(formMeta.formId, formValues);
  }, [formMeta.formId, formValues]);

  const view = React.useMemo(
    () => evaluateFormView(steps, formValues),
    [steps, formValues],
  );

  function onRepeatChange(stepId: string, answer: "yes" | "no") {
    const base = stepId.split(repeatStepConcactenator)[0];
    const config = repeatSettings[base];
    const count = nextRepeatCount(config, stepId, answer);
    // Without a page change, let the guard read the latest path after validation.
    if (count === config.orderedStepIds.length) return;

    // Removed IDs can be reused. Neither their answers nor their completion
    // records may survive a reload or a Change from review (#432, #2812).
    const removed = config.orderedStepIds.slice(count);
    if (removed.length) {
      const ids = new Set(removed);
      for (const page of steps) {
        if (!ids.has(page.stepId)) continue;
        for (const field of page.fields) form.deleteField(field.id);
      }
      unmarkStepsCompleted(formMeta.formId, removed);
    }

    // Continue needs the next page list before React commits the new count.
    const counts = { ...repeatCounts, [base]: count };
    storeRepeatCounts(formMeta.formId, counts);
    setRepeatCounts(counts);
    const next = buildRepeatPages(formMeta.steps, counts);
    return evaluateFormView(next.steps, form.state.values).visibleSteps;
  }

  return (
    <FormRenderer
      form={form}
      formMeta={formMeta}
      stepId={step ?? ""}
      view={view}
      onRepeatChange={onRepeatChange}
      submissionState={submissionState}
      previewToken={preview}
      returnToReview={returnTo === "check-your-answers"}
    />
  );
}

function findReferringServiceFieldId(formMeta: FormMeta): string | undefined {
  return formMeta.steps
    .flatMap((formStep) => formStep.fields)
    .find((field) => field.fieldId === "referring-service")?.id;
}
