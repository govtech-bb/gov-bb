import {
  hydrateForm,
  collectUnknownRefs,
  collectGenericRequiredMessages,
  collectMissingDeclarantNameFields,
} from "./resolution";
import { UnknownRefError } from "./errors";
import { getCatalog, getRegistryItem } from "./catalog";
import type { RegistryCatalog } from "./catalog";
import type { ServiceContractRecipe, Primitive } from "@govtech-bb/form-types";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS } from "@govtech-bb/registry";

// ─── helpers ─────────────────────────────────────────────────────────────────

function makeRecipe(
  overrides: Partial<ServiceContractRecipe> = {},
): ServiceContractRecipe {
  return {
    formId: "form-001",
    title: "Test Form",
    version: "1.0.0",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    steps: [],
    ...overrides,
  };
}

// ─── collectUnknownRefs ────────────────────────────────────────────────────────

describe("collectUnknownRefs", () => {
  let catalog: RegistryCatalog;

  beforeEach(() => {
    catalog = getCatalog();
  });

  it("returns [] when every ref resolves", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-text" },
            { ref: "blocks/personal-information" },
          ],
        },
      ],
    });

    expect(collectUnknownRefs(recipe, catalog)).toEqual([]);
  });

  // Regression (#515): the retired builtin catalog used to resolve refs like
  // `components/text` / `blocks/name` that exist in no runtime registry, so a
  // recipe authored against them passed the builder but died at the API. They
  // must now resolve nowhere — flagged as unknown, same as the live runtime.
  it("flags a retired builtin ref that the live registry cannot resolve", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/text" }, { ref: "blocks/name" }],
        },
      ],
    });

    expect(getRegistryItem("components/text", catalog)).toBeUndefined();
    expect(getRegistryItem("blocks/name", catalog)).toBeUndefined();
    expect(collectUnknownRefs(recipe, catalog)).toEqual([
      { ref: "components/text", path: "steps[step-1].elements[0].ref" },
      { ref: "blocks/name", path: "steps[step-1].elements[1].ref" },
    ]);
  });

  it("reports an unknown ref with its recipe path", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/unknown-widget" },
            { ref: "components/generic-text" },
          ],
        },
      ],
    });

    expect(collectUnknownRefs(recipe, catalog)).toEqual([
      {
        ref: "components/unknown-widget",
        path: "steps[step-1].elements[0].ref",
      },
    ]);
  });

  it("collects every unknown ref across all steps in one pass", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-text" },
            { ref: "components/nope-one" },
          ],
        },
        {
          stepId: "step-2",
          title: "Step 2",
          elements: [{ ref: "blocks/nope-two" }],
        },
      ],
    });

    expect(collectUnknownRefs(recipe, catalog)).toEqual([
      { ref: "components/nope-one", path: "steps[step-1].elements[1].ref" },
      { ref: "blocks/nope-two", path: "steps[step-2].elements[0].ref" },
    ]);
  });

  it("resolves a custom ref present in catalog.custom (does not report it)", () => {
    const customCatalog: RegistryCatalog = {
      ...getCatalog(),
      custom: [
        {
          ref: "components/custom-my-widget",
          displayName: "My Widget",
          namespace: "custom",
          type: "my-widget",
          definition: {
            fieldId: "my-widget",
            label: "My Widget",
            htmlType: "text",
          },
        },
      ],
    };

    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/custom-my-widget" }],
        },
      ],
    });

    expect(collectUnknownRefs(recipe, customCatalog)).toEqual([]);
  });
});

// ─── hydrateForm ──────────────────────────────────────────────────────────────

describe("hydrateForm", () => {
  let catalog: RegistryCatalog;

  beforeEach(() => {
    catalog = getCatalog();
  });

  // Guard the deep clone: applyFieldOverrides shallow-spreads, so hydrated
  // elements must not alias the module-level REGISTRY_* singletons — otherwise a
  // single in-place mutation of a served element corrupts every later request.
  it("returns elements detached from the builtin registry (no singleton aliasing)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/account-name" }],
        },
      ],
    });

    const el = hydrateForm(recipe, catalog).steps[0].elements[0] as Primitive;
    const builtin = REGISTRY_COMPONENTS["components/account-name"] as Primitive;

    expect(el).toEqual(expect.objectContaining({ fieldId: builtin.fieldId }));
    // Structurally equal, but a distinct object — mutating `el` can't touch the singleton.
    expect(el.validations).not.toBe(builtin.validations);
  });

  it("preserves formId, title, and version", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe, catalog);

    expect(contract.formId).toBe("form-001");
    expect(contract.title).toBe("Test Form");
    expect(contract.version).toBe("1.0.0");
  });

  it("omits description when not present in recipe", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe, catalog);

    expect(contract.description).toBeUndefined();
  });

  it("forwards description when present in recipe", () => {
    const recipe = makeRecipe({ description: "A government form" });
    const contract = hydrateForm(recipe, catalog);

    expect(contract.description).toBe("A government form");
  });

  it("produces empty steps when recipe has no steps", () => {
    const recipe = makeRecipe({ steps: [] });
    const contract = hydrateForm(recipe, catalog);

    expect(contract.steps).toEqual([]);
  });

  it("expands a component ref to its primitive", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/generic-text" }],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements).toHaveLength(1);
    const field = contract.steps[0].elements[0];
    expect(field.fieldId).toBe("generic-text");
    expect(field.htmlType).toBe("text");
    expect(field.label).toBe("Text");
  });

  it("applies overrides on a component field (label override)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: { label: "Full Name" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].label).toBe("Full Name");
    expect(contract.steps[0].elements[0].fieldId).toBe("generic-text");
  });

  it("applies overrides on a component field (hint override)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-email",
              overrides: { hint: "Use work email" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].hint).toBe("Use work email");
  });

  it("keeps a conditionalHint override from the parsed recipe to the served field (#3637)", () => {
    const conditionalHint = [
      {
        targetStepId: "applying-with",
        targetFieldId: "applying-with",
        operator: "equal" as const,
        value: "with-another-person",
        hint: "Include land or property you own on your own or with someone else.",
      },
    ];
    // Parse first, as the recipe loader does: `fieldOverridesSchema` picks its
    // keys, so a key missing from that pick is stripped here.
    const recipe = serviceContractRecipeSchema.parse(
      makeRecipe({
        steps: [
          {
            stepId: "step-1",
            title: "Step 1",
            elements: [
              {
                ref: "components/generic-text",
                overrides: { conditionalHint },
              },
            ],
          },
        ],
      }),
    );

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].conditionalHint).toEqual(
      conditionalHint,
    );
  });

  it("carries a content block's variant/content/summary overrides onto the resolved primitive (#2873)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/content",
              overrides: {
                variant: "details",
                summary: "What you will need",
                content: "Bring your **National ID**.",
              },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0]).toMatchObject({
      htmlType: "content",
      variant: "details",
      summary: "What you will need",
      content: "Bring your **National ID**.",
    });
  });

  it("applies isDisabled override on a component field", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-text", overrides: { isDisabled: true } },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].isDisabled).toBe(true);
  });

  it("deep-merges validations.required override on a component field", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: { validations: { required: { error: "Required" } } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    // The override's `required` object replaces the base rule wholesale (the
    // deep-merge stops at the rule level), so only the supplied error remains.
    expect(contract.steps[0].elements[0].validations?.required).toEqual({
      error: "Required",
    });
  });

  // Regression (#487): a field that is required in the registry must be made
  // optional by a `required: { value: false }` override — otherwise the merge
  // falls back to the base `{ value: true }` and the field is always required.
  it("un-requires a base-required component via a required:{value:false} override", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/last-name",
              overrides: { validations: { required: { value: false } } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    const base = getRegistryItem("components/last-name", catalog);
    // Sanity: the base really is required, so the override is doing the work.
    expect(
      base && "primitive" in base
        ? base.primitive.validations?.required?.value
        : undefined,
    ).toBe(true);
    expect(contract.steps[0].elements[0].validations?.required?.value).toBe(
      false,
    );
  });

  // Regression (#789): an override touching one `ui` key must not clobber the
  // registry's other `ui` keys — overriding only `hideLabel` on National ID
  // used to silently discard the registry's `width: "short"`.
  it("deep-merges a partial ui override with the registry's ui defaults", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/national-id-number",
              overrides: { ui: { hideLabel: true } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].ui).toEqual({
      width: "short",
      hideLabel: true,
    });
  });

  it("lets a ui.width override win over the registry's ui.width default", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/national-id-number",
              overrides: { ui: { width: "long" } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].ui).toEqual({ width: "long" });
  });

  it("keeps the registry ui when the override has no ui key", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/national-id-number",
              overrides: { label: "ID number" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].elements[0].ui).toEqual({ width: "short" });
  });

  it("expands a block ref to all child primitives", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "blocks/personal-information" }],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    // personal-information expands to its 8 registry children, in order.
    expect(contract.steps[0].elements).toHaveLength(8);
    expect(contract.steps[0].elements[0].fieldId).toBe("title");
    expect(contract.steps[0].elements[1].fieldId).toBe("first-name");
    expect(contract.steps[0].elements[3].fieldId).toBe("last-name");
  });

  it("applies per-child overrides on a block field", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "blocks/personal-information",
              overrides: {
                "first-name": { label: "Given Name" },
                "last-name": { label: "Family Name", isDisabled: true },
              },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    const elements = contract.steps[0].elements;
    const firstName = elements.find((e) => e.fieldId === "first-name");
    const lastName = elements.find((e) => e.fieldId === "last-name");

    expect(firstName?.label).toBe("Given Name");

    expect(lastName?.label).toBe("Family Name");
    expect(lastName?.isDisabled).toBe(true);
  });

  it("leaves un-overridden children at their original values in a block", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "blocks/personal-information",
              overrides: {
                "first-name": { label: "Given Name" },
                // last-name: no override
              },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    const lastName = contract.steps[0].elements.find(
      (e) => e.fieldId === "last-name",
    );
    expect(lastName?.label).toBe("Last name");
  });

  it("throws UnknownRefError pointing at an unknown ref's recipe path", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/unknown-widget" },
            { ref: "components/generic-text" },
          ],
        },
      ],
    });

    expect(() => hydrateForm(recipe, catalog)).toThrow(UnknownRefError);

    try {
      hydrateForm(recipe, catalog);
      throw new Error("expected hydrateForm to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownRefError);
      expect((err as UnknownRefError).unknownRefs).toEqual([
        {
          ref: "components/unknown-widget",
          path: "steps[step-1].elements[0].ref",
        },
      ]);
    }
  });

  it("collects every unknown ref across all steps before throwing", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-text" },
            { ref: "components/nope-one" },
          ],
        },
        {
          stepId: "step-2",
          title: "Step 2",
          elements: [{ ref: "blocks/nope-two" }],
        },
      ],
    });

    try {
      hydrateForm(recipe, catalog);
      throw new Error("expected hydrateForm to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownRefError);
      expect((err as UnknownRefError).unknownRefs).toEqual([
        { ref: "components/nope-one", path: "steps[step-1].elements[1].ref" },
        { ref: "blocks/nope-two", path: "steps[step-2].elements[0].ref" },
      ]);
    }
  });

  it("expands a custom component ref when it exists in catalog.custom", () => {
    const customCatalog: RegistryCatalog = {
      ...getCatalog(),
      custom: [
        {
          ref: "components/custom-my-widget",
          displayName: "My Widget",
          namespace: "custom",
          type: "my-widget",
          definition: {
            fieldId: "my-widget",
            label: "My Widget",
            htmlType: "text",
          },
        },
      ],
    };

    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/custom-my-widget" }],
        },
      ],
    });

    const contract = hydrateForm(recipe, customCatalog);
    expect(contract.steps[0].elements).toHaveLength(1);
    expect(contract.steps[0].elements[0].fieldId).toBe("my-widget");
    expect(contract.steps[0].elements[0].label).toBe("My Widget");
  });

  it("applies overrides on a custom component ref", () => {
    const customCatalog: RegistryCatalog = {
      ...getCatalog(),
      custom: [
        {
          ref: "components/custom-my-widget",
          displayName: "My Widget",
          namespace: "custom",
          type: "my-widget",
          definition: {
            fieldId: "my-widget",
            label: "My Widget",
            htmlType: "text",
          },
        },
      ],
    };

    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/custom-my-widget",
              overrides: { label: "Custom Label" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, customCatalog);
    expect(contract.steps[0].elements[0].label).toBe("Custom Label");
  });

  it("forwards step description when present", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          description: "Fill in your details",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].description).toBe("Fill in your details");
  });

  it("omits step description when absent", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].description).toBeUndefined();
  });

  it("preserves step behaviours in output", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [],
          behaviours: [
            {
              type: "stepConditionalOn",
              targetFieldId: "status",
              targetStepId: "step-0",
              operator: "equal",
              value: "active",
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].behaviours).toEqual([
      {
        type: "stepConditionalOn",
        targetFieldId: "status",
        targetStepId: "step-0",
        operator: "equal",
        value: "active",
      },
    ]);
  });

  it("flattens a block after a component in the same step", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-email" },
            { ref: "blocks/personal-information" },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    // the leading component, then the block's 8 children, all flattened.
    expect(contract.steps[0].elements).toHaveLength(9);
    expect(contract.steps[0].elements[0].fieldId).toBe("generic-email");
    expect(contract.steps[0].elements[1].fieldId).toBe("title");
    expect(contract.steps[0].elements[2].fieldId).toBe("first-name");
  });

  it("carries contactDetails through to the hydrated contract (issue #452)", () => {
    const contactDetails = {
      title: "Ministry of Health",
      telephoneNumber: "+1 246 555 0100",
      email: "health@gov.bb",
      address: {
        line1: "Jemmotts Lane",
        city: "Bridgetown",
      },
    };
    const recipe = makeRecipe({ contactDetails });
    const contract = hydrateForm(recipe, catalog);

    expect(contract.contactDetails).toEqual(contactDetails);
  });

  it("omits contactDetails when not present in recipe", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe, catalog);

    expect(contract.contactDetails).toBeUndefined();
  });

  // ─── API-parity fields (hydration consolidation, #2024) ───────────────────
  // These lock the behaviours previously unique to the API's hydrateForm so the
  // single shared implementation stays prod-faithful.

  it("preserves the recipe's createdAt/updatedAt rather than regenerating them", () => {
    const recipe = makeRecipe({
      createdAt: "2025-03-04T09:00:00Z",
      updatedAt: "2025-06-11T14:30:00Z",
    });
    const contract = hydrateForm(recipe, catalog);

    expect(contract.createdAt).toBe("2025-03-04T09:00:00Z");
    expect(contract.updatedAt).toBe("2025-06-11T14:30:00Z");
  });

  it("carries a step's conditionalTitle through to the hydrated step (#871)", () => {
    const conditionalTitle = [
      {
        targetStepId: "applying-for-yourself",
        targetFieldId: "applying-for-yourself",
        operator: "equal" as const,
        value: "yes",
        title: "Provide your birth details",
      },
    ];
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "birth-details",
          title: "Provide the person's birth details",
          conditionalTitle,
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].conditionalTitle).toEqual(conditionalTitle);
  });

  it("omits step conditionalTitle when absent", () => {
    const recipe = makeRecipe({
      steps: [{ stepId: "step-1", title: "Step 1", elements: [] }],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].conditionalTitle).toBeUndefined();
  });

  it("carries a step's declarantName and declarantLabel through to the hydrated step", () => {
    const declarantName = [
      {
        stepId: "guardian-details",
        first: "guardian-first-name",
        last: "guardian-last-name",
      },
    ];
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "declaration",
          title: "Confirm and submit",
          declarantName,
          declarantLabel: "Your name:",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].declarantName).toEqual(declarantName);
    expect(contract.steps[0].declarantLabel).toBe("Your name:");
  });

  it("carries a step's markdownContent through to the hydrated step", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Done",
          markdownContent: "## What you need to know\n\nContact us.",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].markdownContent).toBe(
      "## What you need to know\n\nContact us.",
    );
  });

  it("omits step markdownContent when absent", () => {
    const recipe = makeRecipe({
      steps: [{ stepId: "step-1", title: "Step 1", elements: [] }],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].markdownContent).toBeUndefined();
  });

  it("carries a step's conditionalMarkdown through to the hydrated step (#2068)", () => {
    const conditionalMarkdown = [
      {
        token: "inspection",
        default: "An officer may arrange an inspection.",
        variants: [
          {
            targetStepId: "food-safety",
            targetFieldId: "has-food-licence",
            operator: "equal" as const,
            value: "no",
            content: "An officer will inspect your set-up.",
          },
        ],
      },
    ];
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          markdownContent: "Lead.\n\n{inspection}",
          conditionalMarkdown,
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].conditionalMarkdown).toEqual(conditionalMarkdown);
  });

  it("omits step conditionalMarkdown when absent", () => {
    const recipe = makeRecipe({
      steps: [{ stepId: "step-1", title: "Step 1", elements: [] }],
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.steps[0].conditionalMarkdown).toBeUndefined();
  });

  it("lifts meta.closingDateTime onto the served contract (#1936)", () => {
    const recipe = makeRecipe({
      meta: {
        visibility: "public",
        closingDateTime: "2026-07-09T23:59:00-04:00",
      },
    });

    const contract = hydrateForm(recipe, catalog);
    expect(contract.closingDateTime).toBe("2026-07-09T23:59:00-04:00");
  });

  it("omits closingDateTime when the recipe sets none", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe, catalog);

    expect(contract.closingDateTime).toBeUndefined();
  });

  it("carries catchmentRouting through to the served contract", () => {
    const recipe = {
      formId: "f",
      title: "T",
      steps: [],
      createdAt: "2026-07-28T00:00:00Z",
      updatedAt: "2026-07-28T00:00:00Z",
      catchmentRouting: {
        coordinatesField: "event-details.event-address-coordinates",
        parishField: "event-details.event-parish",
      },
    };
    const contract = hydrateForm(recipe as never, {} as never);
    expect(contract.catchmentRouting?.parishField).toBe(
      "event-details.event-parish",
    );
  });

  it("omits catchmentRouting when the recipe has none", () => {
    const recipe = {
      formId: "f",
      title: "T",
      steps: [],
      createdAt: "2026-07-28T00:00:00Z",
      updatedAt: "2026-07-28T00:00:00Z",
    };
    expect(
      hydrateForm(recipe as never, {} as never).catchmentRouting,
    ).toBeUndefined();
  });

  // Custom components come from the custom_components table and can hold a
  // single field or a whole block. The API resolver this replaced expanded a
  // custom block (a definition with `blockId`) into its fields; the shared
  // path has to as well, or it serves the block object as one broken field.
  describe("custom components", () => {
    const customCatalog = (definition: Record<string, unknown>) => ({
      ...getCatalog(),
      custom: [
        {
          ref: "components/acme/widget",
          displayName: "acme/widget",
          namespace: "acme",
          type: "widget",
          definition,
        },
      ],
    });
    const recipeWith = (overrides?: Record<string, unknown>) =>
      makeRecipe({
        steps: [
          {
            stepId: "step-1",
            title: "Step 1",
            elements: [{ ref: "components/acme/widget", overrides }],
          },
        ],
      });

    it("hydrates a custom field as one element with its overrides", () => {
      const steps = hydrateForm(
        recipeWith({ label: "Widget code" }),
        customCatalog({ fieldId: "widget", label: "Widget", htmlType: "text" }),
      ).steps;
      expect(steps[0].elements).toEqual([
        expect.objectContaining({ fieldId: "widget", label: "Widget code" }),
      ]);
    });

    it("expands a custom block into its fields, with overrides keyed by fieldId", () => {
      const steps = hydrateForm(
        recipeWith({ "widget-name": { label: "Name of widget" } }),
        customCatalog({
          blockId: "widget-details",
          blockDescription: "Widget details",
          blockVersion: "1.0.0",
          elements: [
            { fieldId: "widget-name", label: "Name", htmlType: "text" },
            { fieldId: "widget-size", label: "Size", htmlType: "text" },
          ],
        }),
      ).steps;
      expect(steps[0].elements).toEqual([
        expect.objectContaining({
          fieldId: "widget-name",
          label: "Name of widget",
        }),
        expect.objectContaining({ fieldId: "widget-size", label: "Size" }),
      ]);
    });
  });
});

// ─── collectGenericRequiredMessages ──────────────────────────────────────────
// #2714: the Deploy-gate half of #2227. `pnpm validate-recipes` guards the
// recipes committed to the trunk; this guards what the Form Builder deploys,
// against the *full* catalog, so a custom DB component's defaults are checked
// too. Both read `requiredMessageDefect`, so neither can drift on the rule.

describe("collectGenericRequiredMessages", () => {
  let catalog: RegistryCatalog;

  beforeEach(() => {
    catalog = getCatalog();
  });

  it("returns [] when every required field names itself", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: {
                fieldId: "employer-name",
                label: "Employer name",
                validations: {
                  required: { value: true, error: "Employer name is required" },
                },
              },
            },
          ],
        },
      ],
    });

    expect(collectGenericRequiredMessages(recipe, catalog)).toEqual([]);
  });

  it("flags a generic primitive left on its inherited message", () => {
    // components/generic-text ships "This field is required" as its base, so a
    // recipe that only overrides fieldId + label inherits the defect.
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "employment",
          title: "Employment",
          elements: [
            {
              ref: "components/generic-text",
              overrides: { fieldId: "employer-name", label: "Employer name" },
            },
          ],
        },
      ],
    });

    expect(collectGenericRequiredMessages(recipe, catalog)).toEqual([
      {
        path: "steps[employment].elements[0]",
        fieldId: "employer-name",
        defect: "generic",
      },
    ]);
  });

  it("flags an override that replaced a good base message with a bare rule", () => {
    // `validations` merge per rule key, so `required: { value: true }` over
    // components/last-name discards "Last name is required" entirely.
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "about-you",
          title: "About you",
          elements: [
            {
              ref: "components/last-name",
              overrides: { validations: { required: { value: true } } },
            },
          ],
        },
      ],
    });

    expect(collectGenericRequiredMessages(recipe, catalog)).toEqual([
      {
        path: "steps[about-you].elements[0]",
        fieldId: "last-name",
        defect: "missing",
      },
    ]);
  });

  it("checks each child of a block separately", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "blocks/personal-information" }],
        },
      ],
    });

    const issues = collectGenericRequiredMessages(recipe, catalog);
    // The block's own children ship naming messages; nothing to report. If this
    // ever fails, the block regressed — not this collector.
    expect(issues).toEqual([]);
  });

  it("reports a block child that an override left with no message", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "blocks/personal-information",
              overrides: {
                "first-name": { validations: { required: { value: true } } },
              },
            },
          ],
        },
      ],
    });

    expect(collectGenericRequiredMessages(recipe, catalog)).toEqual([
      {
        path: "steps[step-1].elements[0]",
        fieldId: "first-name",
        defect: "missing",
      },
    ]);
  });

  it("passes an optional field with no message", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: {
                fieldId: "nickname",
                label: "Nickname",
                validations: { required: { value: false } },
              },
            },
          ],
        },
      ],
    });

    expect(collectGenericRequiredMessages(recipe, catalog)).toEqual([]);
  });

  it("skips a ref that does not resolve", () => {
    // Unresolved refs are collectUnknownRefs' job — and that layer runs first.
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/this-does-not-exist" }],
        },
      ],
    });

    expect(collectGenericRequiredMessages(recipe, catalog)).toEqual([]);
  });
});

// ─── collectMissingDeclarantNameFields ───────────────────────────────────────

describe("collectMissingDeclarantNameFields", () => {
  let catalog: RegistryCatalog;

  beforeEach(() => {
    catalog = getCatalog();
  });

  function recipeWithDeclarant(
    declarantName: NonNullable<
      ServiceContractRecipe["steps"][number]["declarantName"]
    >,
  ): ServiceContractRecipe {
    return makeRecipe({
      steps: [
        {
          stepId: "guardian-details",
          title: "Guardian details",
          elements: [
            {
              ref: "components/first-name",
              overrides: { fieldId: "guardian-first-name" },
            },
            {
              ref: "components/last-name",
              overrides: { fieldId: "guardian-last-name" },
            },
          ],
        },
        {
          // A block's children, at their default ids.
          stepId: "applicant-details",
          title: "Applicant details",
          elements: [{ ref: "blocks/personal-information" }],
        },
        {
          stepId: "declaration",
          title: "Declaration",
          declarantName,
          elements: [],
        },
      ],
    });
  }

  it("returns [] when every source field exists, through overrides and blocks", () => {
    const recipe = recipeWithDeclarant([
      {
        stepId: "guardian-details",
        first: "guardian-first-name",
        last: "guardian-last-name",
      },
      {
        stepId: "applicant-details",
        first: "first-name",
        middle: "middle-name",
        last: "last-name",
      },
    ]);

    expect(collectMissingDeclarantNameFields(recipe, catalog)).toEqual([]);
  });

  it("names the step, the entry and the missing field id", () => {
    const recipe = recipeWithDeclarant([
      {
        stepId: "guardian-details",
        first: "guardian-first-name",
        middle: "guardian-middle-names",
        last: "guardian-surname",
      },
    ]);

    expect(collectMissingDeclarantNameFields(recipe, catalog)).toEqual([
      {
        path: "steps[declaration].declarantName[0]",
        message:
          'declarantName[0] on step "declaration": "middle" field "guardian-middle-names" is not on step "guardian-details". Put it back, or ask a developer to update declarantName.',
      },
      {
        path: "steps[declaration].declarantName[0]",
        message:
          'declarantName[0] on step "declaration": "last" field "guardian-surname" is not on step "guardian-details". Put it back, or ask a developer to update declarantName.',
      },
    ]);
  });

  it("skips a source step with a ref the catalog can't resolve", () => {
    // validate-recipes has no DB custom components, so the name fields may
    // come from one it can't see.
    const recipe = recipeWithDeclarant([
      {
        stepId: "guardian-details",
        first: "custom-first",
        last: "custom-last",
      },
    ]);
    recipe.steps[0].elements.push({ ref: "components/gov/name" });

    expect(collectMissingDeclarantNameFields(recipe, catalog)).toEqual([]);
  });

  it("flags a source step that does not exist", () => {
    const recipe = recipeWithDeclarant([
      { stepId: "parent-details", first: "first-name", last: "last-name" },
    ]);

    expect(collectMissingDeclarantNameFields(recipe, catalog)).toEqual([
      {
        path: "steps[declaration].declarantName[0]",
        message:
          'declarantName[0] on step "declaration": step "parent-details" does not exist. Put it back, or ask a developer to update declarantName.',
      },
    ]);
  });
});
