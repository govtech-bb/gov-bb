import type { Mock } from "vitest";
import type { Request, Response } from "express";
import { getCatalog } from "@govtech-bb/form-builder";
import { KEBAB_ID_ERROR } from "@govtech-bb/form-types";

vi.mock("../catalog.js", () => ({ getFullCatalog: vi.fn() }));

import { getFullCatalog } from "../catalog.js";
import { validateHandler } from "./registry";

const getFullCatalogMock = getFullCatalog as Mock;

function mockRes() {
  const res = { body: undefined as unknown, statusCode: 200 } as Response & {
    body: unknown;
    statusCode: number;
  };
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  }) as unknown as Response["status"];
  res.json = vi.fn((payload: unknown) => {
    res.body = payload;
    return res;
  }) as unknown as Response["json"];
  return res;
}

function makeRecipe(elements: { ref: string; overrides?: unknown }[]) {
  return {
    formId: "form-001",
    title: "Test Form",
    version: "1.0.0",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    steps: [{ stepId: "step-1", title: "Step 1", elements }],
  };
}

describe("POST /builder/registry/validate — unknown ref check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  it("returns ok:false with an issue for an unknown ref", async () => {
    const recipe = makeRecipe([
      { ref: "components/generic-text" },
      { ref: "components/this-does-not-exist" },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toEqual({
      ok: false,
      issues: [
        {
          path: "steps[step-1].elements[1].ref",
          message:
            'Unknown component/block ref "components/this-does-not-exist"',
        },
      ],
    });
  });

  it("passes validation when every ref resolves", async () => {
    // A bare generic-text inherits the sentinel as its required message, which
    // the required-message layer now rejects (#2714) — so this fixture carries
    // the message a real recipe would.
    const recipe = makeRecipe([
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
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({ ok: true });
  });
});

// #2714: the Deploy-gate half of #2227. `pnpm validate-recipes` guards recipes
// committed to the trunk; this guards what the builder deploys, and resolves
// the full catalog so a DB custom component's own defaults are checked too.
// Both read `requiredMessageDefect`, so the two gates cannot drift.
describe("POST /builder/registry/validate — required-message check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  it("rejects a required field left on the generic inherited message", async () => {
    const recipe = makeRecipe([
      {
        ref: "components/generic-text",
        overrides: { fieldId: "employer-name", label: "Employer name" },
      },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({
      ok: false,
      issues: [{ path: "steps[step-1].elements[0]" }],
    });
    expect(
      (res.body as { issues: { message: string }[] }).issues[0].message,
    ).toMatch(/"employer-name" is required.*names no field/);
  });

  it("rejects an override that replaced a good base message with a bare rule", async () => {
    // The #2710 clobber: `required: { value: true }` over components/last-name
    // discards "Last name is required", since validations merge per rule key.
    const recipe = makeRecipe([
      {
        ref: "components/last-name",
        overrides: { validations: { required: { value: true } } },
      },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({
      ok: false,
      issues: [{ path: "steps[step-1].elements[0]" }],
    });
    expect(
      (res.body as { issues: { message: string }[] }).issues[0].message,
    ).toMatch(/has no error message/);
  });

  it("accepts a required date field with no message", async () => {
    // validateDateField composes its own label-aware "Enter ${label}" — but
    // only when nothing is authored. Restating `required` replaces the base
    // rule wholesale (validations merge per rule key), which is what drops
    // generic-date's sentinel and leaves the derived message in play.
    const recipe = makeRecipe([
      {
        ref: "components/generic-date",
        overrides: {
          fieldId: "date-of-birth",
          label: "Date of birth",
          validations: { required: { value: true } },
        },
      },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({ ok: true });
  });

  it("rejects a date field inheriting the sentinel from generic-date", async () => {
    // The exemption is for an *unauthored* date. `components/generic-date`
    // ships `error: "This field is required"`, so a recipe that overrides
    // only fieldId + label inherits it and the applicant reads it verbatim.
    const recipe = makeRecipe([
      {
        ref: "components/generic-date",
        overrides: { fieldId: "date-of-marriage", label: "Date of marriage" },
      },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({
      ok: false,
      issues: [{ path: "steps[step-1].elements[0]" }],
    });
  });

  it("accepts an optional field with no message", async () => {
    const recipe = makeRecipe([
      {
        ref: "components/generic-text",
        overrides: {
          fieldId: "nickname",
          label: "Nickname",
          validations: { required: { value: false } },
        },
      },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({ ok: true });
  });
});

// #2877: the Deploy-gate half of the API's boot-time rule. A catchment-routed
// recipe whose only mapped webhook was removed in the builder used to deploy
// green and then be refused by the recipe loader, so the form vanished.
describe("POST /builder/registry/validate — catchment routing needs a mapped webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  const CATCHMENT_RECIPE = {
    ...makeRecipe([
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
    ]),
    catchmentRouting: {
      coordinatesField: "step-1.coordinates",
      parishField: "step-1.parish",
    },
  };

  const MAPPED_WEBHOOK = {
    type: "webhook",
    config: {
      mapping: {
        programmeCode: "RESTAURANT_LICENCE",
        applicant: {
          name: "step-1.employer-name",
          email: "step-1.email",
          phone: "step-1.phone",
        },
      },
    },
  };

  it("rejects a catchment-routed recipe with no mapped webhook", async () => {
    const recipe = {
      ...CATCHMENT_RECIPE,
      processors: [
        { type: "email", config: { recipientField: "step-1.email" } },
      ],
    };
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({
      ok: false,
      issues: [{ path: "processors" }],
    });
    expect(
      (res.body as { issues: { message: string }[] }).issues[0].message,
    ).toMatch(/catchmentRouting.*mapping\.programmeCode/);
  });

  it("accepts a catchment-routed recipe that keeps its mapped webhook", async () => {
    const recipe = { ...CATCHMENT_RECIPE, processors: [MAPPED_WEBHOOK] };
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toMatchObject({ ok: true });
  });
});

// #4195: the Deploy-gate half of `pnpm validate-recipes`' declarantName
// guard, so a field renamed in the builder or editor_v2 is caught too.
describe("POST /builder/registry/validate — declarantName fields exist", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  function declarantRecipe(last: string) {
    return {
      ...makeRecipe([]),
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
          stepId: "declaration",
          title: "Declaration",
          declarantName: [
            { stepId: "guardian-details", first: "guardian-first-name", last },
          ],
          elements: [],
        },
      ],
    };
  }

  it("rejects a declarantName field that is not on its step", async () => {
    const res = mockRes();

    await validateHandler(
      { body: { recipe: declarantRecipe("guardian-surname") } } as Request,
      res,
    );

    expect(res.body).toEqual({
      ok: false,
      issues: [
        {
          path: "steps[declaration].declarantName[0]",
          message:
            'declarantName[0] on step "declaration": "last" field "guardian-surname" is not on step "guardian-details". Put it back, or ask a developer to update declarantName.',
        },
      ],
    });
  });

  it("accepts a declarantName whose fields all exist", async () => {
    const res = mockRes();

    await validateHandler(
      { body: { recipe: declarantRecipe("guardian-last-name") } } as Request,
      res,
    );

    expect(res.body).toMatchObject({ ok: true });
  });
});

// #2713: the Deploy-gate half of `pnpm validate-recipes`' override-key guard.
// The legacy Deploy sends the draft's overrides verbatim and commits them as
// sent, so an unknown key the schema parse would strip must be caught here, on
// the raw recipe, or it lands in the committed file and silently does nothing.
describe("POST /builder/registry/validate — unknown override keys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  it("rejects an override key the schema does not know", async () => {
    const recipe = makeRecipe([
      {
        ref: "components/generic-text",
        overrides: {
          fieldId: "employer-name",
          label: "Employer name",
          readonly: true,
          validations: {
            required: { value: true, error: "Employer name is required" },
          },
        },
      },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toEqual({
      ok: false,
      issues: [
        {
          path: "steps",
          message:
            'step "step-1" › field "employer-name" › unknown override key "readonly" — dropped at parse, it has no effect',
        },
      ],
    });
  });

  it("reports an unknown key together with a later layer's issue", async () => {
    const recipe = makeRecipe([
      { ref: "components/generic-text", overrides: { readonly: true } },
      { ref: "components/this-does-not-exist" },
    ]);
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toEqual({
      ok: false,
      issues: [
        {
          path: "steps",
          message:
            'step "step-1" › field "components/generic-text" › unknown override key "readonly" — dropped at parse, it has no effect',
        },
        {
          path: "steps[step-1].elements[1].ref",
          message:
            'Unknown component/block ref "components/this-does-not-exist"',
        },
      ],
    });
  });
});

describe("POST /builder/registry/validate — blank step titles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  it("names the step, together with a later layer's issue", async () => {
    const recipe = makeRecipe([{ ref: "components/this-does-not-exist" }]);
    recipe.steps[0].title = " ";
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toEqual({
      ok: false,
      issues: [
        { path: "steps", message: 'step "step-1" has a blank title' },
        {
          path: "steps[step-1].elements[0].ref",
          message:
            'Unknown component/block ref "components/this-does-not-exist"',
        },
      ],
    });
  });
});

// The kebab-case id rule lives in the shared schema (kebabIdSchema, issues
// #741/#745) and reaches this endpoint for free because validateHandler
// funnels the recipe through validateFormContract before any catalog work.
// These specs pin that the endpoint actually rejects snake_case ids and
// surfaces KEBAB_ID_ERROR at a useful, dotted path — a contract-level guard
// that the funnel can't be silently removed.
describe("POST /builder/registry/validate — kebab-case id enforcement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFullCatalogMock.mockResolvedValue(getCatalog());
  });

  it("rejects a snake_case overrides.fieldId inside a step element", async () => {
    const recipe = {
      formId: "form-001",
      title: "Test Form",
      version: "1.0.0",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: { fieldId: "applicant_first_name" },
            },
          ],
        },
      ],
    };
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toEqual({
      ok: false,
      issues: [
        {
          path: "steps.0.elements.0.overrides.fieldId",
          message: KEBAB_ID_ERROR,
        },
      ],
    });
  });

  it("rejects a snake_case stepId", async () => {
    const recipe = {
      formId: "form-001",
      title: "Test Form",
      version: "1.0.0",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      steps: [{ stepId: "applicant_details", title: "Step 1", elements: [] }],
    };
    const res = mockRes();

    await validateHandler({ body: { recipe } } as Request, res);

    expect(res.body).toEqual({
      ok: false,
      issues: [
        {
          path: "steps.0.stepId",
          message: KEBAB_ID_ERROR,
        },
      ],
    });
  });
});
