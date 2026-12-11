import {
  serializeRecipeDraft,
  deserializeRecipe,
  foldLegacyNextSteps,
} from "./serialization";
import { getCatalog } from "./catalog";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import type {
  ContactDetails,
  Processor,
  ServiceContractRecipe,
} from "@govtech-bb/form-types";
import type { RegistryCatalog } from "./catalog";
import type { RecipeDraft, RecipeFieldDraft } from "./types";

// ─── helpers ────────────────────────────────────────────────────────────────

function makeBaseDraft(overrides: Partial<RecipeDraft> = {}): RecipeDraft {
  return {
    formId: "form-001",
    title: "Test Form",
    steps: [],
    ...overrides,
  };
}

// Stamps a deterministic id on a field-draft fixture so tests needn't supply one.
let __idCounter = 0;
function f<T extends Omit<RecipeFieldDraft, "id">>(draft: T): RecipeFieldDraft {
  return { ...draft, id: `test-field-${++__idCounter}` };
}

// ─── serializeRecipeDraft / deserializeRecipe round-trip ───────────────────

describe("serializeRecipeDraft + deserializeRecipe round-trip", () => {
  it("preserves formId and title", () => {
    const draft = makeBaseDraft();
    const recipe = serializeRecipeDraft(draft);
    const result = deserializeRecipe(recipe);

    expect(result.formId).toBe(draft.formId);
    expect(result.title).toBe(draft.title);
  });

  it("omits description when not present on draft", () => {
    const draft = makeBaseDraft();
    const recipe = serializeRecipeDraft(draft);

    expect(recipe.description).toBeUndefined();
    const result = deserializeRecipe(recipe);
    expect(result.description).toBeUndefined();
  });

  it("preserves description on the draft when present", () => {
    const draft = makeBaseDraft({ description: "A useful form" });
    const recipe = serializeRecipeDraft(draft);

    expect(recipe.description).toBe("A useful form");
    const result = deserializeRecipe(recipe);
    expect(result.description).toBe("A useful form");
  });

  it("omits meta when not present on draft (legacy draft → public)", () => {
    const draft = makeBaseDraft();
    const recipe = serializeRecipeDraft(draft);

    expect(recipe.meta).toBeUndefined();
    expect(Object.keys(recipe)).not.toContain("meta");
    const result = deserializeRecipe(recipe);
    expect(result.meta).toBeUndefined();
    expect(Object.keys(result)).not.toContain("meta");
  });

  it("preserves meta.visibility on the draft when present", () => {
    const draft = makeBaseDraft({ meta: { visibility: "draft" } });
    const recipe = serializeRecipeDraft(draft);

    expect(recipe.meta).toEqual({ visibility: "draft" });
    const result = deserializeRecipe(recipe);
    expect(result.meta).toEqual({ visibility: "draft" });
  });

  it("round-trips each visibility level and validates against the recipe schema", () => {
    for (const visibility of ["public", "preview", "draft"] as const) {
      const draft = makeBaseDraft({ meta: { visibility } });
      const recipe = serializeRecipeDraft(draft);
      // The serialized recipe must be a valid ServiceContractRecipe.
      expect(serviceContractRecipeSchema.safeParse(recipe).success).toBe(true);
      expect(deserializeRecipe(recipe).meta).toEqual({ visibility });
    }
  });

  // Regression guard for #2376/#2377: a Deploy of a catchment-routed form was
  // silently stripping this block, which unroutes the form — no
  // `catchment.mdaEmail` recipient and no per-polyclinic programme code.
  it("preserves catchmentRouting through a full open → deploy cycle", () => {
    const catchmentRouting = {
      coordinatesField: "about-restaurant.restaurant-address-coordinates",
      parishField: "about-restaurant.restaurant-parish",
    };
    const draft = makeBaseDraft({ catchmentRouting });
    const recipe = serializeRecipeDraft(draft);

    expect(recipe.catchmentRouting).toEqual(catchmentRouting);
    expect(serviceContractRecipeSchema.safeParse(recipe).success).toBe(true);
    // The path that actually broke: open an existing recipe, then deploy it.
    expect(
      serializeRecipeDraft(deserializeRecipe(recipe)).catchmentRouting,
    ).toEqual(catchmentRouting);
  });

  it("omits catchmentRouting when the recipe has none", () => {
    const recipe = serializeRecipeDraft(makeBaseDraft());

    expect(Object.keys(recipe)).not.toContain("catchmentRouting");
    expect(Object.keys(deserializeRecipe(recipe))).not.toContain(
      "catchmentRouting",
    );
  });

  it("does not assert exact createdAt/updatedAt — only that they are strings", () => {
    const draft = makeBaseDraft();
    const recipe = serializeRecipeDraft(draft);

    expect(typeof recipe.createdAt).toBe("string");
    expect(typeof recipe.updatedAt).toBe("string");
  });

  it("a recipe with no processors round-trips with the key absent (no spurious [] or undefined)", () => {
    // deserialize a recipe that has no processors → draft must not carry the key
    const recipe = serializeRecipeDraft(makeBaseDraft());
    expect(Object.keys(recipe)).not.toContain("processors");

    const draft = deserializeRecipe(recipe);
    expect(Object.keys(draft)).not.toContain("processors");

    // serialize that draft again → still no processors key on the wire
    const reserialized = serializeRecipeDraft(draft);
    expect(reserialized.processors).toBeUndefined();
    expect(Object.keys(reserialized)).not.toContain("processors");
  });

  it("empty steps array survives round-trip", () => {
    const draft = makeBaseDraft({ steps: [] });
    const recipe = serializeRecipeDraft(draft);
    const result = deserializeRecipe(recipe);

    expect(result.steps).toEqual([]);
  });

  it("component field (kind: 'component') survives round-trip without overrides", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-text",
              overrides: {},
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].elements[0].ref).toBe("components/generic-text");
    expect(recipe.steps[0].elements[0].overrides).toBeUndefined();

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].fields[0].kind).toBe("component");
    expect(result.steps[0].fields[0].ref).toBe("components/generic-text");
    expect(result.steps[0].fields[0].overrides).toEqual({});
  });

  it("component field with overrides (label, hint, isDisabled, validations.required) survives round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-email",
              overrides: {
                label: "Your Email",
                hint: "Work address preferred",
                isDisabled: true,
                validations: { required: { error: "This field is required" } },
              },
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const element = recipe.steps[0].elements[0];
    expect(element.ref).toBe("components/generic-email");
    expect(element.overrides).toEqual({
      label: "Your Email",
      hint: "Work address preferred",
      isDisabled: true,
      validations: { required: { error: "This field is required" } },
    });

    const result = deserializeRecipe(recipe);
    const field = result.steps[0].fields[0];
    expect(field.kind).toBe("component");
    expect(field.overrides).toEqual({
      label: "Your Email",
      hint: "Work address preferred",
      isDisabled: true,
      validations: { required: { error: "This field is required" } },
    });
  });

  it("content block overrides (variant, content, summary) survive round-trip (#2873)", () => {
    // The edit panel writes these three keys; both directions copy overrides
    // wholesale, so what the panel saved is what reopening the builder shows.
    const overrides = {
      fieldId: "before-you-start",
      variant: "details" as const,
      summary: "What you will need",
      content: "Bring your **National ID** and proof of address.",
    };
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({ kind: "component", ref: "components/content", overrides }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].elements[0].overrides).toEqual(overrides);
    expect(serviceContractRecipeSchema.safeParse(recipe).success).toBe(true);

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].fields[0].overrides).toEqual(overrides);
  });

  it("address-lookup geocodeTargets survive round-trip (#2886)", () => {
    const overrides = {
      fieldId: "business-address-line-1",
      geocodeTargets: {
        line2FieldId: "business-address-line-2",
        parishFieldId: "business-address-parish",
        coordinatesFieldId: "business-address-coordinates",
      },
    };
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/address-lookup",
              overrides,
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].elements[0].overrides).toEqual(overrides);
    expect(serviceContractRecipeSchema.safeParse(recipe).success).toBe(true);

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].fields[0].overrides).toEqual(overrides);
  });

  it("checkbox-accordion groups survive round-trip (#2887)", () => {
    const overrides = {
      fieldId: "food-served",
      groups: [
        {
          label: "Meat and poultry",
          higherRisk: true,
          options: [{ label: "Chicken", value: "chicken" }],
        },
        {
          label: "Drinks",
          options: [{ label: "Juice", value: "juice", disabled: true }],
        },
      ],
    };
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-checkbox-accordion",
              overrides,
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].elements[0].overrides).toEqual(overrides);
    expect(serviceContractRecipeSchema.safeParse(recipe).success).toBe(true);

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].fields[0].overrides).toEqual(overrides);
  });

  it("block field (kind: 'block') survives round-trip without child overrides", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "block",
              ref: "blocks/personal-information",
              overrides: {},
              childOverrides: {},
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const element = recipe.steps[0].elements[0];
    expect(element.ref).toBe("blocks/personal-information");
    expect(element.overrides).toBeUndefined();

    const result = deserializeRecipe(recipe);
    const field = result.steps[0].fields[0];
    expect(field.kind).toBe("block");
    expect(field.ref).toBe("blocks/personal-information");
    expect(field.childOverrides).toEqual({});
    expect(field.overrides).toEqual({});
  });

  it("block field with child overrides survives round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "block",
              ref: "blocks/personal-information",
              overrides: {},
              childOverrides: {
                "first-name": { label: "Given Name" },
                "last-name": { label: "Family Name", isDisabled: true },
              },
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const element = recipe.steps[0].elements[0];
    expect(element.overrides).toEqual({
      "first-name": { label: "Given Name" },
      "last-name": { label: "Family Name", isDisabled: true },
    });

    const result = deserializeRecipe(recipe);
    const field = result.steps[0].fields[0];
    expect(field.kind).toBe("block");
    expect(field.childOverrides).toEqual({
      "first-name": { label: "Given Name" },
      "last-name": { label: "Family Name", isDisabled: true },
    });
  });

  it("custom field requires catalog to detect kind — without catalog it becomes 'component'", () => {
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

    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "custom",
              ref: "components/custom-my-widget",
              overrides: {},
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].elements[0].ref).toBe("components/custom-my-widget");

    // Without catalog: kind falls back to "component"
    const resultWithoutCatalog = deserializeRecipe(recipe);
    expect(resultWithoutCatalog.steps[0].fields[0].kind).toBe("component");

    // With catalog: kind is correctly detected as "custom"
    const resultWithCatalog = deserializeRecipe(recipe, customCatalog);
    expect(resultWithCatalog.steps[0].fields[0].kind).toBe("custom");
    expect(resultWithCatalog.steps[0].fields[0].ref).toBe(
      "components/custom-my-widget",
    );
  });

  it("description on a step survives round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          description: "Fill in your personal details",
          fields: [],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].description).toBe("Fill in your personal details");

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].description).toBe("Fill in your personal details");
  });

  it("absent description on a step is not forwarded", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].description).toBeUndefined();

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].description).toBeUndefined();
  });

  it("markdownContent on a confirmation step survives round-trip (#1292)", () => {
    const md = "## What happens next\n\n- We will review your application.";
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          fields: [],
          behaviours: [],
          markdownContent: md,
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].markdownContent).toBe(md);

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].markdownContent).toBe(md);
  });

  it("folds a legacy nextSteps step into markdownContent on load, and republishes it as markdownContent (#2442)", () => {
    // Pre-migration builder state: `nextSteps`, no `markdownContent`.
    const recipe = {
      formId: "form-001",
      title: "Test Form",
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          elements: [],
          behaviours: [],
          nextSteps: [
            {
              title: "What happens next",
              content: "We will be in touch.",
              items: ["Check your email", "Keep your reference number"],
            },
          ],
        },
      ],
    } as unknown as ServiceContractRecipe;

    const draft = deserializeRecipe(recipe);
    expect(draft.steps[0].markdownContent).toBe(
      "## What happens next\n\nWe will be in touch.\n\n- Check your email\n- Keep your reference number",
    );

    // Republish writes markdownContent, never the retired nextSteps.
    const republished = serializeRecipeDraft(draft);
    expect(republished.steps[0].markdownContent).toContain("What happens next");
    expect(Object.keys(republished.steps[0])).not.toContain("nextSteps");
  });

  it("prefers an existing markdownContent over a legacy nextSteps (#2442)", () => {
    const recipe = {
      formId: "form-001",
      title: "Test Form",
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          elements: [],
          behaviours: [],
          markdownContent: "## Already migrated",
          nextSteps: [{ title: "Stale", content: "ignore me" }],
        },
      ],
    } as unknown as ServiceContractRecipe;

    expect(deserializeRecipe(recipe).steps[0].markdownContent).toBe(
      "## Already migrated",
    );
  });

  it("foldLegacyNextSteps rewrites a raw stored row before it is parsed (#2442)", () => {
    // Guards the server read path (resolveStoredRecipeSource): an old draft row
    // parsed by draftRecipeSchema would otherwise throw on the retired key.
    const row = {
      formId: "form-001",
      title: "Test Form",
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Done",
          elements: [],
          nextSteps: [
            { title: "What happens next", content: "We will be in touch." },
          ],
        },
        {
          stepId: "keep",
          title: "Keep",
          elements: [],
          markdownContent: "## Keep me",
        },
      ],
    };

    const folded = foldLegacyNextSteps(row);
    expect(folded.steps[0]).not.toHaveProperty("nextSteps");
    expect(
      (folded.steps[0] as { markdownContent?: string }).markdownContent,
    ).toBe("## What happens next\n\nWe will be in touch.");
    // An existing markdownContent is left untouched.
    expect(
      (folded.steps[1] as { markdownContent?: string }).markdownContent,
    ).toBe("## Keep me");
  });

  it("absent markdownContent on a step is not forwarded (#1292)", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          fields: [],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].markdownContent).toBeUndefined();
    expect(Object.keys(recipe.steps[0])).not.toContain("markdownContent");

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].markdownContent).toBeUndefined();
  });

  it("conditionalMarkdown on a confirmation step survives round-trip (#2068)", () => {
    // No builder editor for it yet, so it must be carried through untouched —
    // otherwise a republish strips the segments and the served body renders
    // its `{token}`s unfilled.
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
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          fields: [],
          behaviours: [],
          markdownContent: "Lead.\n\n{inspection}",
          conditionalMarkdown,
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].conditionalMarkdown).toEqual(conditionalMarkdown);

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].conditionalMarkdown).toEqual(conditionalMarkdown);
  });

  it("declarantName and declarantLabel on a declaration step survive round-trip", () => {
    const declarantName = [
      {
        stepId: "guardian-details",
        first: "guardian-first-name",
        middle: "guardian-middle-names",
        last: "guardian-last-name",
      },
      {
        stepId: "applicant-details",
        first: "applicant-first-name",
        last: "applicant-last-name",
      },
    ];
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "declaration",
          title: "Confirm and submit your application",
          fields: [],
          behaviours: [],
          declarantName,
          declarantLabel: "Your name:",
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].declarantName).toEqual(declarantName);
    expect(recipe.steps[0].declarantLabel).toBe("Your name:");

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].declarantName).toEqual(declarantName);
    expect(result.steps[0].declarantLabel).toBe("Your name:");
  });

  it("absent conditionalMarkdown on a step is not forwarded (#2068)", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          fields: [],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    expect(Object.keys(recipe.steps[0])).not.toContain("conditionalMarkdown");

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].conditionalMarkdown).toBeUndefined();
  });

  it("behaviours on steps survive round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [],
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

    const recipe = serializeRecipeDraft(draft);
    expect(recipe.steps[0].behaviours).toEqual([
      {
        type: "stepConditionalOn",
        targetFieldId: "status",
        targetStepId: "step-0",
        operator: "equal",
        value: "active",
      },
    ]);

    const result = deserializeRecipe(recipe);
    expect(result.steps[0].behaviours).toEqual([
      {
        type: "stepConditionalOn",
        targetFieldId: "status",
        targetStepId: "step-0",
        operator: "equal",
        value: "active",
      },
    ]);
  });

  it("empty behaviours array on step survives round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const result = deserializeRecipe(recipe);
    expect(result.steps[0].behaviours).toEqual([]);
  });

  it("multiple steps with mixed fields survive round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Personal",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-text",
              overrides: { label: "Full Name" },
            }),
            f({
              kind: "block",
              ref: "blocks/personal-information",
              overrides: {},
              childOverrides: {},
            }),
          ],
          behaviours: [],
        },
        {
          stepId: "step-2",
          title: "Contact",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-email",
              overrides: {},
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const result = deserializeRecipe(recipe);

    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].fields[0].ref).toBe("components/generic-text");
    expect(result.steps[0].fields[0].overrides).toEqual({ label: "Full Name" });
    expect(result.steps[0].fields[1].kind).toBe("block");
    expect(result.steps[1].fields[0].ref).toBe("components/generic-email");
  });

  it("deserializeRecipe stamps a unique editor-only id on every field", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-text",
              overrides: {},
            }),
            f({
              kind: "component",
              ref: "components/generic-text",
              overrides: {},
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const result = deserializeRecipe(recipe);

    const [a, b] = result.steps[0].fields;
    expect(typeof a.id).toBe("string");
    expect(typeof b.id).toBe("string");
    expect(a.id).not.toBe(b.id);
  });

  it("serializeRecipeDraft does not emit the editor-only id on the wire", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-text",
              overrides: {},
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const element = recipe.steps[0].elements[0] as Record<string, unknown>;
    expect(element.id).toBeUndefined();
    expect(Object.keys(element)).not.toContain("id");
  });

  it("field-level overrides with only validations.required survive round-trip", () => {
    const draft = makeBaseDraft({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          fields: [
            f({
              kind: "component",
              ref: "components/generic-text",
              overrides: { validations: { required: {} } },
            }),
          ],
          behaviours: [],
        },
      ],
    });

    const recipe = serializeRecipeDraft(draft);
    const result = deserializeRecipe(recipe);

    expect(result.steps[0].fields[0].overrides).toEqual({
      validations: { required: {} },
    });
  });
});

// ─── processors round-trip (data-loss fix, issue #255) ─────────────────────

describe("processors round-trip through deserialize/serialize", () => {
  // The three processors with the richest config. Webhook includes its
  // defaulted fields explicitly so the array is a clean identity through both
  // the builder round-trip and serviceContractRecipeSchema parsing.
  const processorsFixture: Processor[] = [
    {
      type: "email",
      config: {
        recipientField: "applicant.email",
        subject: "Your application has been received",
      },
    },
    {
      type: "payment",
      config: {
        provider: "ezpay",
        department: "Treasury",
        paymentCode: "FEE-001",
        amount: 50,
        description: "Application processing fee",
        customerEmailPath: "applicant.email",
        customerNamePath: "applicant.fullName",
      },
    },
    {
      type: "webhook",
      config: {
        url: "https://example.gov.bb/hooks/applications",
        method: "POST",
        headers: { "X-Source": "gov-bb" },
        secret: "supersecretkey1234",
        signatureHeader: "X-Webhook-Signature",
        timeoutMs: 10_000,
      },
    },
  ];

  function makeRecipeWithProcessors(): ServiceContractRecipe {
    return {
      formId: "form-001",
      title: "Test Form",
      version: "1.0.0",
      steps: [],
      processors: processorsFixture,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    };
  }

  // The non-payment processors, in fixture order. Payment now lives in the DB
  // sibling (#716), so it's stripped from the serialized recipe — every wire
  // assertion below compares against this filtered set, not processorsFixture.
  const nonPaymentProcessors: Processor[] = processorsFixture.filter(
    (p) => p.type !== "payment",
  );

  it("preserves non-payment processors across deserialize → serialize (id-aware: minted on the draft, stripped from the wire)", () => {
    const draft = deserializeRecipe(makeRecipeWithProcessors());
    // The deserialized draft carries minted editor-only ids the persisted
    // recipe must not — so the round-trip is exact only once `id` is stripped.
    expect(draft.processors?.every((p) => typeof p.id === "string")).toBe(true);

    const result = serializeRecipeDraft(draft);
    expect(result.processors).toEqual(nonPaymentProcessors);
  });

  it("strips every payment processor from the serialized recipe (it's a DB sibling now, #716)", () => {
    const draft = deserializeRecipe(makeRecipeWithProcessors());
    const result = serializeRecipeDraft(draft);
    expect((result.processors ?? []).some((p) => p.type === "payment")).toBe(
      false,
    );
  });

  it("collapses to an empty processors array when the draft's only processor is payment", () => {
    const draft = deserializeRecipe({
      ...makeRecipeWithProcessors(),
      processors: [
        processorsFixture.find((p) => p.type === "payment") as Processor,
      ],
    });
    const result = serializeRecipeDraft(draft);
    // Present-but-empty (not absent): the draft had a processors field, so the
    // `!== undefined` guard still emits `[]`.
    expect(result.processors).toEqual([]);
  });

  it("serializeRecipeDraft does not emit the editor-only processor id on the wire", () => {
    const draft = deserializeRecipe(makeRecipeWithProcessors());
    const result = serializeRecipeDraft(draft);
    for (const p of result.processors ?? []) {
      expect(Object.keys(p)).not.toContain("id");
    }
  });

  it("preserves an explicit empty processors array (not collapsed to absent)", () => {
    // The whole point of the `!== undefined` guard: an explicit `[]` must
    // survive distinct from "no processors field". A truthiness/length check
    // would silently drop it and reintroduce the data-loss bug.
    const recipe: ServiceContractRecipe = {
      ...makeRecipeWithProcessors(),
      processors: [],
    };

    const draft = deserializeRecipe(recipe);
    expect(draft.processors).toEqual([]);

    const result = serializeRecipeDraft(draft);
    expect(result.processors).toEqual([]);
  });

  it("the serialized recipe (with processors) parses through serviceContractRecipeSchema", () => {
    const draft = deserializeRecipe(makeRecipeWithProcessors());
    const result = serializeRecipeDraft(draft);

    const parsed = serviceContractRecipeSchema.safeParse(result);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      // Payment is stripped on serialize (#716), so the wire carries only the
      // non-payment processors.
      expect(parsed.data.processors).toEqual(nonPaymentProcessors);
    }
  });

  it("deserializeRecipe mints a unique editor-only id on every processor", () => {
    const draft = deserializeRecipe(makeRecipeWithProcessors());
    const ids = (draft.processors ?? []).map(
      (p) => (p as Processor & { id?: string }).id,
    );
    expect(ids).toHaveLength(3);
    for (const id of ids) expect(typeof id).toBe("string");
    expect(new Set(ids).size).toBe(ids.length); // all unique
  });
});

// ─── contactDetails round-trip (silent-drop fix, issue #452) ───────────────

describe("contactDetails round-trip through deserialize/serialize", () => {
  const contactDetailsFixture: ContactDetails = {
    title: "Ministry of Health",
    telephoneNumber: "+1 246 555 0100",
    email: "health@gov.bb",
    address: {
      line1: "Jemmotts Lane",
      line2: "St Michael",
      city: "Bridgetown",
      country: "Barbados",
    },
  };

  function makeRecipeWithContactDetails(
    contactDetails: ContactDetails = contactDetailsFixture,
  ): ServiceContractRecipe {
    return {
      formId: "form-001",
      title: "Test Form",
      version: "1.0.0",
      contactDetails,
      steps: [],
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    };
  }

  it("preserves contactDetails (with address) across deserialize → serialize", () => {
    const draft = deserializeRecipe(makeRecipeWithContactDetails());
    expect(draft.contactDetails).toEqual(contactDetailsFixture);

    const result = serializeRecipeDraft(draft);
    expect(result.contactDetails).toEqual(contactDetailsFixture);
  });

  it("preserves contactDetails without the optional address", () => {
    const noAddress: ContactDetails = {
      title: "Ministry of Health",
      telephoneNumber: "+1 246 555 0100",
      email: "health@gov.bb",
    };
    const draft = deserializeRecipe(makeRecipeWithContactDetails(noAddress));
    const result = serializeRecipeDraft(draft);
    expect(result.contactDetails).toEqual(noAddress);
    expect(result.contactDetails?.address).toBeUndefined();
  });

  it("a recipe with no contactDetails round-trips with the key absent", () => {
    const recipe = serializeRecipeDraft(makeBaseDraft());
    expect(Object.keys(recipe)).not.toContain("contactDetails");

    const draft = deserializeRecipe(recipe);
    expect(Object.keys(draft)).not.toContain("contactDetails");

    const reserialized = serializeRecipeDraft(draft);
    expect(reserialized.contactDetails).toBeUndefined();
    expect(Object.keys(reserialized)).not.toContain("contactDetails");
  });

  it("the serialized recipe (with contactDetails) parses through serviceContractRecipeSchema", () => {
    const draft = deserializeRecipe(makeRecipeWithContactDetails());
    const result = serializeRecipeDraft(draft);

    const parsed = serviceContractRecipeSchema.safeParse(result);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.contactDetails).toEqual(contactDetailsFixture);
    }
  });
});

// ─── mdaContactId is DB-only, never on the recipe wire (issue #607) ─────────

describe("mdaContactId serialization", () => {
  it("does NOT emit mdaContactId into the serialized recipe (it's a DB-only sibling field)", () => {
    const draft = makeBaseDraft({ mdaContactId: "contact-123" });
    const recipe = serializeRecipeDraft(draft);
    expect(Object.keys(recipe)).not.toContain("mdaContactId");
    expect(
      (recipe as unknown as Record<string, unknown>).mdaContactId,
    ).toBeUndefined();
  });

  it("omits mdaContactId even when set to null", () => {
    const draft = makeBaseDraft({ mdaContactId: null });
    const recipe = serializeRecipeDraft(draft);
    expect(Object.keys(recipe)).not.toContain("mdaContactId");
  });
});

// ─── rule value normalisation (#2384) ───────────────────────────────────────

/**
 * The builder's Value box is a text input, so a rule value can reach the
 * serializer as raw text — freshly typed, or carried in from an older recipe
 * the author never reopened. The validation editor only converts what the
 * author actually retypes, so without normalisation here a legacy string
 * survives a full open → Deploy round-trip and fails the recipe schema in CI.
 * That is exactly how `apply-for-hair-salon-licence` shipped
 * `itemMaxSize: "5242880"` and turned main red.
 */
describe("serializeRecipeDraft normalises off-shape rule values (#2384)", () => {
  const draftWithValidations = (validations: unknown): RecipeDraft =>
    makeBaseDraft({
      steps: [
        {
          stepId: "step-one",
          title: "Step one",
          behaviours: [],
          fields: [
            f({
              kind: "component",
              ref: "components/upload-document",
              overrides: { validations },
            } as unknown as Omit<RecipeFieldDraft, "id">),
          ],
        },
      ],
    } as Partial<RecipeDraft>);

  const validationsOf = (recipe: ServiceContractRecipe) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (recipe.steps[0]!.elements[0] as any).overrides.validations;

  it("converts a numeric string byte count to a number", () => {
    const recipe = serializeRecipeDraft(
      draftWithValidations({ itemMaxSize: { value: "5242880" } }),
    );
    expect(validationsOf(recipe).itemMaxSize.value).toBe(5242880);
  });

  it("converts a comma-separated fileTypes string to an array", () => {
    const recipe = serializeRecipeDraft(
      draftWithValidations({
        fileTypes: { value: "application/pdf, image/png" },
      }),
    );
    expect(validationsOf(recipe).fileTypes.value).toEqual([
      "application/pdf",
      "image/png",
    ]);
  });

  it("preserves the rule's error copy while coercing its value", () => {
    const recipe = serializeRecipeDraft(
      draftWithValidations({
        itemMaxSize: { value: "5242880", error: "Too big." },
      }),
    );
    expect(validationsOf(recipe).itemMaxSize).toEqual({
      value: 5242880,
      error: "Too big.",
    });
  });

  it("leaves an uncoercible value alone so the recipe schema still reports it", () => {
    const recipe = serializeRecipeDraft(
      draftWithValidations({ minLength: { value: "abc" } }),
    );
    expect(validationsOf(recipe).minLength.value).toBe("abc");
  });

  it("leaves already-correct values untouched", () => {
    const recipe = serializeRecipeDraft(
      draftWithValidations({
        itemMaxSize: { value: 5242880 },
        fileTypes: { value: ["application/pdf"] },
        pattern: { value: "^[0-9]+$" },
      }),
    );
    expect(validationsOf(recipe)).toEqual({
      itemMaxSize: { value: 5242880 },
      fileTypes: { value: ["application/pdf"] },
      pattern: { value: "^[0-9]+$" },
    });
  });

  it("produces a recipe that passes the schema gate that rejected the old output", () => {
    const recipe = serializeRecipeDraft(
      draftWithValidations({ itemMaxSize: { value: "5242880" } }),
    );
    expect(serviceContractRecipeSchema.safeParse(recipe).success).toBe(true);
  });
});
