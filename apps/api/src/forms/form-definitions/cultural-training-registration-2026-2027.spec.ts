import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Test, TestingModule } from "@nestjs/testing";
import {
  evaluateFormConditions,
  resolveFieldLabel,
} from "@govtech-bb/form-conditions";
import {
  classifyRecipientField,
  serviceContractRecipeSchema,
  type Primitive,
  type ServiceContract,
  type SubmissionValues,
} from "@govtech-bb/form-types";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import { validateField } from "@govtech-bb/form-validation";
import { ExpressionsModule } from "@/expressions/expressions.module";
import { ExpressionsService } from "@/expressions/expressions.service";

// The applicant email's recipientField is JSON Logic that picks the guardian,
// parent or applicant email path, and the smoke spec drops email processors.
// This resolves it on the real recipe for each route so a broken path fails CI.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/cultural-training-registration-2026-2027.json",
);

const GUARDIAN = "guardian-contact-details.guardian-email";
const PARENT = "parent-contact-details.parent-email";
const APPLICANT = "applicant-contact-details.applicant-email";

async function contract(): Promise<ServiceContract> {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
  const recipe = serviceContractRecipeSchema.parse(raw);
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

function isoYearsAgo(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  d.setDate(d.getDate() - 7);
  return d.toISOString().slice(0, 10);
}

function answers(
  who: "myself" | "someone-else",
  age: number,
  extra: Record<string, Record<string, string | undefined>> = {},
): SubmissionValues {
  return {
    "who-are-you-registering": { "who-are-you-registering": who },
    "applicant-details": { "date-of-birth": isoYearsAgo(age) },
    "applicant-contact-details": { "applicant-email": "applicant@example.com" },
    ...extra,
  } as unknown as SubmissionValues;
}

const guardianEmail = {
  "guardian-contact-details": { "guardian-email": "guardian@example.com" },
};
const parentEmail = {
  "parent-contact-details": { "parent-email": "parent@example.com" },
};

describe("cultural-training-registration-2026-2027 applicant email recipient", () => {
  let module: TestingModule;
  let expressions: ExpressionsService;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [ExpressionsModule],
    }).compile();
    expressions = module.get(ExpressionsService);
  });

  afterEach(async () => {
    if (module) await module.close();
  });

  async function applicantRecipient(values: SubmissionValues) {
    const c = await contract();
    const { visibleValues } = evaluateFormConditions(c, values);
    const resolved = expressions.resolveProcessors(c.processors ?? [], {
      values: visibleValues,
    });
    const email = resolved.find(
      (p) => p.type === "email" && p.config.label === "Applicant Email",
    );
    if (email?.type !== "email") throw new Error("Applicant Email is missing");
    return email.config.recipientField;
  }

  it.each([
    [
      "a parent registering a 12-year-old",
      answers("someone-else", 12, guardianEmail),
      GUARDIAN,
    ],
    [
      "a 16-year-old registering themselves",
      answers("myself", 16, parentEmail),
      PARENT,
    ],
    // 17 is the first age without parental consent, so the parent steps are
    // hidden and a stale parent email must not win.
    [
      "a 17-year-old registering themselves",
      answers("myself", 17, parentEmail),
      APPLICANT,
    ],
    ["a 20-year-old registering themselves", answers("myself", 20), APPLICANT],
    // Switched from "someone-else" to "myself": the stale guardian email is
    // hidden, so it must not win.
    [
      "a 20-year-old who left a stale guardian email",
      answers("myself", 20, guardianEmail),
      APPLICANT,
    ],
    [
      "a 16-year-old who left a stale guardian email",
      answers("myself", 16, { ...guardianEmail, ...parentEmail }),
      PARENT,
    ],
  ])("sends to the right person for %s", async (_, values, expected) => {
    const recipient = await applicantRecipient(values);
    expect(recipient).toBe(expected);
    expect(classifyRecipientField(recipient)).toBe("submitted");
  });
});

describe("cultural-training-registration-2026-2027 declarant name", () => {
  // The declaration shows the first source on a visible step, so every name
  // field it names must exist or the guardian route falls back to the child.
  it("names only fields that exist on their step", async () => {
    const c = await contract();
    const declaration = c.steps.find((s) => s.stepId === "declaration");
    expect(declaration?.declarantName?.map((s) => s.stepId)).toEqual([
      "guardian-details",
      "applicant-details",
    ]);
    for (const { stepId, ...parts } of declaration?.declarantName ?? []) {
      const fieldIds = c.steps
        .find((s) => s.stepId === stepId)
        ?.elements.map((e) => e.fieldId);
      expect(fieldIds).toEqual(expect.arrayContaining(Object.values(parts)));
    }
  });

  // "Your name:" fits every declarant: the guardian, or the young person.
  it("labels the name for whoever is declaring", async () => {
    const c = await contract();
    const declaration = c.steps.find((s) => s.stepId === "declaration");
    expect(declaration?.declarantLabel).toBe("Your name:");
  });
});

describe("cultural-training-registration-2026-2027 ID or passport", () => {
  // Barbadians give their national ID; anyone else gives a passport number.
  it.each([
    ["barbadian", ["national-id-number"]],
    ["jamaican", ["applicant-passport-number"]],
    ["", []],
  ])("nationality %j keeps %j", async (nationality, kept) => {
    const c = await contract();
    const values = {
      "applicant-details": {
        nationality,
        "national-id-number": "850101-0001",
        "applicant-passport-number": "AB123456",
      },
    } as unknown as SubmissionValues;
    const { visibleValues } = evaluateFormConditions(c, values);
    const step = (visibleValues as Record<string, Record<string, unknown>>)[
      "applicant-details"
    ];
    const ids = ["national-id-number", "applicant-passport-number"].filter(
      (id) => step?.[id] !== undefined,
    );
    expect(ids).toEqual(kept);
  });
});

describe("cultural-training-registration-2026-2027 young person's address", () => {
  // Someone registering themselves always gives their address. A parent gives
  // the young person's only after saying it differs from their own, so the
  // fields must not show while the question is still unanswered. A "no" left
  // over from the parent route must not show both sets. Each field carries its
  // own copy of the condition, so every one is checked.
  const APPLICANT_ADDRESS = [
    "applicant-address-line-1",
    "applicant-address-line-2",
    "applicant-parish",
  ];
  const YOUNG_PERSON_ADDRESS = [
    "young-person-address-line-1",
    "young-person-address-line-2",
    "young-person-parish",
  ];
  it.each([
    ["myself", undefined, APPLICANT_ADDRESS],
    ["myself", "no", APPLICANT_ADDRESS],
    ["someone-else", undefined, []],
    ["someone-else", "yes", []],
    ["someone-else", "no", YOUNG_PERSON_ADDRESS],
  ])("%s answering %j shows %j", async (who, sameAddress, shown) => {
    const c = await contract();
    const values = {
      "who-are-you-registering": { "who-are-you-registering": who },
      "applicant-contact-details": {
        "applicant-same-address-as-guardian": sameAddress,
      },
    } as unknown as SubmissionValues;
    const { activeFieldsByInstance } = evaluateFormConditions(c, values);
    const active = activeFieldsByInstance.get("applicant-contact-details")?.[0];
    const ids = [...APPLICANT_ADDRESS, ...YOUNG_PERSON_ADDRESS].filter((id) =>
      active?.has(id),
    );
    expect(ids).toEqual(shown);
  });
});

describe("cultural-training-registration-2026-2027 photo permission label", () => {
  // Labels are first-match: the someone-else wording must win over the age
  // one, or a parent registering a child would be asked about their own parent.
  it.each([
    [
      "a 16-year-old registering themselves",
      answers("myself", 16),
      "Does your parent or guardian agree to photos of you being taken and used in this way?",
    ],
    [
      "a 17-year-old registering themselves",
      answers("myself", 17),
      "Do you agree to photos of you being taken and used in this way?",
    ],
    [
      "a parent registering a 12-year-old",
      answers("someone-else", 12),
      "Do you agree to photos of the person you are registering being taken and used in this way?",
    ],
  ])("asks %s the right question", async (_, values, expected) => {
    const c = await contract();
    const field = c.steps
      .find((s) => s.stepId === "photos")
      ?.elements?.find((e) => e.fieldId === "photo-permission");
    if (!field) throw new Error("photo-permission is missing");
    expect(resolveFieldLabel(field, values)).toBe(expected);
  });
});

describe("cultural-training-registration-2026-2027 parent or guardian agreement", () => {
  const AGREEMENT_FIELDS = ["guardian-confirmed", "parent-confirmed"];

  it.each([
    [
      "a 16-year-old registering themselves",
      answers("myself", 16),
      ["parent-confirmed"],
    ],
    ["a 17-year-old registering themselves", answers("myself", 17), []],
    [
      "a parent registering a 16-year-old",
      answers("someone-else", 16),
      ["guardian-confirmed"],
    ],
    [
      "a parent registering a 17-year-old",
      answers("someone-else", 17),
      ["guardian-confirmed"],
    ],
  ])("shows %s the right box", async (_, values, shown) => {
    const c = await contract();
    const { activeFieldsByInstance } = evaluateFormConditions(c, values);
    const active = activeFieldsByInstance.get("declaration")?.[0];
    if (!active) throw new Error("declaration step is missing");
    expect(AGREEMENT_FIELDS.filter((id) => active.has(id))).toEqual(shown);
  });

  // The young person ticks this box themselves. The wording was agreed with
  // DOYA (#4189), so a builder or AI edit that changes it should fail CI.
  it("asks a 16-year-old to confirm they have consent, in the agreed wording", async () => {
    const c = await contract();
    const field = c.steps
      .find((s) => s.stepId === "declaration")
      ?.elements?.find((e) => e.fieldId === "parent-confirmed");
    if (!field) throw new Error("parent-confirmed is missing");
    expect(field.options?.map((o) => o.label)).toEqual([
      "I confirm that I have the consent of my parent or guardian to complete this registration.",
    ]);
    expect(field.validations?.required?.error).toBe(
      "Confirm that you have the consent of your parent or guardian to complete this registration.",
    );
  });
});

describe("cultural-training-registration-2026-2027 email and telephone", () => {
  // "(optional)" comes from a field's static required rule, so whoever may
  // leave email and telephone blank must get fields that are always optional.
  const CONTACT_FIELDS = [
    "applicant-email",
    "applicant-telephone",
    "young-applicant-email",
    "young-applicant-telephone",
    "young-person-email",
    "young-person-telephone",
  ];

  it.each([
    [
      "a 16-year-old registering themselves",
      answers("myself", 16),
      { "young-applicant-email": false, "young-applicant-telephone": false },
    ],
    [
      "a 17-year-old registering themselves",
      answers("myself", 17),
      { "applicant-email": true, "applicant-telephone": true },
    ],
    [
      "a parent registering a 12-year-old",
      answers("someone-else", 12),
      { "young-person-email": false, "young-person-telephone": false },
    ],
  ])("shows %s the right fields", async (_, values, expected) => {
    const c = await contract();
    const { activeFieldsByInstance } = evaluateFormConditions(c, values);
    const active = activeFieldsByInstance.get("applicant-contact-details")?.[0];
    const elements = c.steps.find(
      (s) => s.stepId === "applicant-contact-details",
    )?.elements;
    const shown = Object.fromEntries(
      CONTACT_FIELDS.filter((id) => active?.has(id)).map((id) => {
        const rule = elements?.find((e) => e.fieldId === id)?.validations
          ?.required;
        return [id, rule !== undefined && rule.value !== false];
      }),
    );
    expect(shown).toEqual(expected);
  });
});

describe("cultural-training-registration-2026-2027 can we call this number", () => {
  // Asked once, about whoever the programme contacts first (#4525). Every
  // question is answered "WhatsApp only", so an answer left behind on another
  // route must bring back neither its question nor its notice.
  const whatsappOnly = {
    "guardian-contact-details": {
      "guardian-telephone-can-call": "whatsapp-only",
    },
    "applicant-contact-details": {
      "applicant-telephone-can-call": "whatsapp-only",
    },
    "parent-contact-details": { "parent-telephone-can-call": "whatsapp-only" },
  };

  it.each([
    ["a 16-year-old", answers("myself", 16, whatsappOnly), "parent-telephone"],
    [
      "a 17-year-old",
      answers("myself", 17, whatsappOnly),
      "applicant-telephone",
    ],
    [
      "a parent registering a 12-year-old",
      answers("someone-else", 12, whatsappOnly),
      "guardian-telephone",
    ],
    [
      "a guardian registering an 18-year-old",
      answers("someone-else", 18, whatsappOnly),
      "guardian-telephone",
    ],
  ])("asks %s about the main contact only", async (_, values, telephone) => {
    const { activeFieldsByInstance } = evaluateFormConditions(
      await contract(),
      values,
    );
    const shown = [...activeFieldsByInstance.values()]
      .flatMap(([fields]) => [...(fields ?? [])])
      .filter((id) => id.includes("can-call"));
    expect(shown).toEqual([
      `${telephone}-can-call`,
      `${telephone}-can-call-notice`,
    ]);
  });

  it.each([
    ["myself", 16, "parent", "yes"],
    ["myself", 16, "parent", undefined],
    ["myself", 17, "applicant", "yes"],
    ["myself", 17, "applicant", undefined],
    ["someone-else", 12, "guardian", "yes"],
    ["someone-else", 12, "guardian", undefined],
  ] as const)(
    "registering %s at %i shows the %s no notice when the answer is %s",
    async (who, age, contact, answer) => {
      const { activeFieldsByInstance } = evaluateFormConditions(
        await contract(),
        answers(who, age, {
          [`${contact}-contact-details`]: {
            [`${contact}-telephone-can-call`]: answer,
          },
        }),
      );
      const shown = [...activeFieldsByInstance.values()]
        .flatMap(([fields]) => [...(fields ?? [])])
        .filter((id) => id.includes("can-call"));
      expect(shown).toEqual([`${contact}-telephone-can-call`]);
    },
  );
});

describe("cultural-training-registration-2026-2027 which school", () => {
  // DOYA asked which school, to see whether school outreach is reaching
  // anyone. Only "School" asks it, and it is optional.
  const OPTIONS = [
    "community-outreach",
    "radio",
    "television",
    "newspaper",
    "social-media",
    "friend-or-family",
    "church-or-community-group",
    "other",
  ];
  it.each<[string, boolean]>([
    ["school", true],
    ...OPTIONS.map((option): [string, boolean] => [option, false]),
  ])("%s keeps the school answer: %s", async (option, kept) => {
    const c = await contract();
    const values = {
      "how-did-you-find-out": {
        "how-did-you-find-out": option,
        "how-did-you-find-out-school": "Harrison College",
      },
    } as unknown as SubmissionValues;
    const { visibleValues } = evaluateFormConditions(c, values);
    const step = (visibleValues as Record<string, Record<string, unknown>>)[
      "how-did-you-find-out"
    ];
    expect(step?.["how-did-you-find-out-school"] !== undefined).toBe(kept);
  });

  it("is optional", async () => {
    const c = await contract();
    const field = c.steps
      .find((s) => s.stepId === "how-did-you-find-out")
      ?.elements.find((e) => e.fieldId === "how-did-you-find-out-school");
    expect(field, "how-did-you-find-out-school is missing").toBeDefined();
    expect(field!.validations?.required?.value).toBe(false);
  });
});

describe("cultural-training-registration-2026-2027 current status", () => {
  const NOT_BOTH =
    "Select 'Not working', or select 'Working full-time', 'Working part-time' or 'Self-employed', not both";

  async function currentStatusErrors(selected: string[]) {
    const c = await contract();
    const field = c.steps
      .find((s) => s.stepId === "school-or-work")
      ?.elements?.find((e) => e.fieldId === "current-status");
    if (!field) throw new Error("current-status is missing");
    return validateField(field as unknown as Primitive, selected, {});
  }

  it("offers vocational training after the school options", async () => {
    const c = await contract();
    const field = c.steps
      .find((s) => s.stepId === "school-or-work")
      ?.elements?.find((e) => e.fieldId === "current-status") as unknown as {
      options: { label: string; value: string }[];
    };
    expect(field.options.map((o) => o.value)).toEqual([
      "working-full-time",
      "working-part-time",
      "self-employed",
      "at-school-full-time",
      "at-school-part-time",
      "vocational-training",
      "not-working",
      "other",
    ]);
    expect(
      field.options.find((o) => o.value === "vocational-training")?.label,
    ).toBe(
      "Doing vocational training or a course, for example City and Guilds or NVQ",
    );
  });

  it.each(["working-full-time", "working-part-time", "self-employed"])(
    "rejects not-working with %s",
    async (working) => {
      expect(await currentStatusErrors(["not-working", working])).toEqual([
        NOT_BOTH,
      ]);
    },
  );

  it.each([
    [["not-working", "at-school-full-time"]],
    [["not-working", "at-school-part-time"]],
    [["not-working", "other"]],
    [["working-part-time", "at-school-part-time", "self-employed"]],
    [["not-working", "vocational-training"]],
    [["working-full-time", "vocational-training"]],
  ])("accepts %j", async (selected) => {
    expect(await currentStatusErrors(selected)).toEqual([]);
  });

  it.each<[string, boolean]>([
    ["at-school-full-time", true],
    ["at-school-part-time", true],
    ["vocational-training", false],
  ])("%s keeps the school name: %s", async (status, kept) => {
    const c = await contract();
    const values = {
      "school-or-work": {
        "current-status": [status],
        "school-name": "Harrison College",
      },
    } as unknown as SubmissionValues;
    const { visibleValues } = evaluateFormConditions(c, values);
    const step = (visibleValues as Record<string, Record<string, unknown>>)[
      "school-or-work"
    ];
    expect(step?.["school-name"] !== undefined).toBe(kept);
  });
});
