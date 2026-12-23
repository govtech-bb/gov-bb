import { getSystemPrompt } from "./system-prompt.js";
import { getCatalog, getRegistryItem } from "@govtech-bb/form-builder";
import {
  contentVariantSchema,
  optionGroupSchema,
  type GeocodeTargets,
} from "@govtech-bb/form-types";
import { BUILTIN_REGISTRY, REGISTRY_PRIMITIVES } from "@govtech-bb/registry";

// Guards the embedded AI system prompt against drift from the registry.
// Every component/block ref the prompt tells the model to emit must resolve
// against the registry (getRegistryItem's registry fallback), or the AI will
// generate recipes that fail ref resolution at publish time. See plan
// docs/plans/427-ai-prompt-embed-and-fix.md.

const prompt = getSystemPrompt();
const catalog = getCatalog();

// All `components/<kebab>` and `blocks/<kebab>` tokens the prompt mentions.
// `[a-z0-9-]+` stops at a slash, so a migrated `components/generic/radio` ref
// surfaces here as the non-resolving `components/generic` — caught by the
// resolution assertion below as well as the explicit banned-list check.
function extractRefs(prefix: "components" | "blocks"): string[] {
  const matches = prompt.match(new RegExp(`${prefix}/[a-z0-9-]+`, "g")) ?? [];
  return [...new Set(matches)];
}

// Migrated #416 slash refs — must never reappear. Mirrors the banned list in
// apps/api/src/forms/form-definitions/recipe-registry-refs.spec.ts.
const MIGRATED_SLASH_REFS = [
  "components/generic/radio",
  "components/generic/number",
  "components/generic/checkbox",
  "components/generic/textarea",
  "components/generic/text",
  "components/generic/text-input",
  "components/generic/text-field",
  "components/generic/date",
  "components/generic/date-input",
  "components/generic/file-upload",
  "components/generic/show-hide",
];

// Every `components/generic-*` primitive the registry exposes — derived, not
// listed, so a primitive added to the registry but not to the prompt fails
// the guard below (#2885: a hard-coded list of 10 let generic-time and
// generic-checkbox-accordion go undocumented).
const GENERIC_PRIMITIVES = Object.keys(REGISTRY_PRIMITIVES);

// The 8 composite blocks the registry exposes (the UI block palette). Since
// the vestigial builtin catalog was retired (#515), getCatalog().blocks is
// empty and getRegistryItem resolves these straight from the registry.
const REGISTRY_BLOCKS = [
  "blocks/personal-information",
  "blocks/contact-information",
  "blocks/physical-address",
  "blocks/emergency-contact-details",
  "blocks/proving-your-identity",
  "blocks/applicant-declaration",
  "blocks/supporting-documents",
  "blocks/additional-information",
];

describe("AI system prompt", () => {
  it("is the full embedded prompt, not the minimal fallback", () => {
    expect(prompt.length).toBeGreaterThan(5000);
  });

  it("only references component refs that resolve against the registry", () => {
    const unresolved = extractRefs("components").filter(
      (ref) => !getRegistryItem(ref, catalog),
    );
    expect(unresolved).toEqual([]);
  });

  it("only references block refs that resolve against the registry", () => {
    const unresolved = extractRefs("blocks").filter(
      (ref) => !getRegistryItem(ref, catalog),
    );
    expect(unresolved).toEqual([]);
  });

  it("contains no migrated generic slash refs", () => {
    const present = MIGRATED_SLASH_REFS.filter((ref) => prompt.includes(ref));
    expect(present).toEqual([]);
  });

  it("surfaces every generic primitive plus show-hide", () => {
    // An empty registry list would pass vacuously.
    expect(GENERIC_PRIMITIVES).not.toEqual([]);
    const missing = [...GENERIC_PRIMITIVES, "components/show-hide"].filter(
      (ref) => !prompt.includes(ref),
    );
    expect(missing).toEqual([]);
  });

  // #2885: the five components the reference used to omit, each with the
  // override keys its renderer honours. Key names and enum values are read
  // from the form-types schemas so a rename there fails here, not in a form.
  it("documents the content block with its variant, content and summary keys", () => {
    expect(prompt).toContain("components/content");
    for (const variant of contentVariantSchema.options) {
      expect(prompt).toContain(`"${variant}"`);
    }
    // The key's own bullet, then every worked example carrying the shape —
    // anchored so the word "content" elsewhere in the prompt cannot satisfy it.
    expect(prompt).toMatch(/^ {2}- `"content"` — the markdown body/m);
    const examples = prompt.match(/^\{"ref": "components\/content".*$/gm) ?? [];
    expect(examples).not.toEqual([]);
    for (const example of examples) {
      expect(example).toContain('"variant"');
      expect(example).toContain('"content"');
    }
    // summary is the details disclosure's clickable line, falling back to label.
    expect(prompt).toMatch(/"summary".*details/);
    expect(prompt).toContain("falls back to `label`");
    expect(
      examples.some(
        (example) =>
          example.includes('"variant": "details"') &&
          example.includes('"summary"'),
      ),
    ).toBe(true);
  });

  it("documents address-lookup with its same-step geocodeTargets", () => {
    expect(prompt).toContain("components/address-lookup");
    expect(prompt).toContain('"geocodeTargets"');
    // geocodeTargetsSchema is not exported from the form-types barrel (#2886
    // adds that export — switch to it once merged), so the keys are listed
    // here and must be kept in step with the schema by hand. The annotation is
    // documentation only: nothing type-checks this spec (the api tsconfig
    // excludes specs and vitest does not typecheck).
    const targetKeys: (keyof GeocodeTargets)[] = [
      "line2FieldId",
      "parishFieldId",
      "coordinatesFieldId",
    ];
    for (const key of targetKeys) {
      expect(prompt).toContain(`"${key}"`);
    }
    expect(prompt).toMatch(/same[- ]step/i);
  });

  it("documents the checkbox accordion's groups shape", () => {
    expect(prompt).toContain("components/generic-checkbox-accordion");
    // Anchor on the worked example — the line the model copies — rather than
    // on bare key names: "label" and "options" appear throughout the prompt.
    const example = prompt.match(
      /^\{"ref": "components\/generic-checkbox-accordion".*$/m,
    )?.[0];
    expect(example).toBeDefined();
    expect(example).toContain('"groups"');
    for (const key of Object.keys(optionGroupSchema.shape)) {
      expect(example).toContain(`"${key}"`);
    }
  });

  it("documents the step rule for generic-time and opening-hours", () => {
    expect(prompt).toContain("components/generic-time");
    expect(prompt).toContain("components/opening-hours");
    expect(prompt).toContain('"step"');
    // The prompt quotes generic-time's registry default so an override is only
    // for a different increment — read from the registry, so retuning the
    // default fails here instead of leaving a stale number in the prompt.
    const defaultStep = REGISTRY_PRIMITIVES["components/generic-time"].step;
    expect(defaultStep).toBeDefined();
    expect(prompt).toContain(`registry default is ${defaultStep}`);
    // opening-hours honours step only when it is a whole number of minutes.
    expect(prompt).toContain("multiple of 60");
  });

  it("surfaces every registry block", () => {
    const missing = REGISTRY_BLOCKS.filter((ref) => !prompt.includes(ref));
    expect(missing).toEqual([]);
  });

  it("gives the emergency phone hint to use when home-telephone is hidden (#4439)", () => {
    const { hint: example } = BUILTIN_REGISTRY["components/telephone"] as {
      hint: string;
    };
    expect(prompt).toContain("If you hide `home-telephone`");
    expect(prompt).toContain(
      `"hint": "Make sure this number can receive phone calls. ${example}"`,
    );
  });

  it("steers the declaration step away from blocks/applicant-declaration (ADR 0131)", () => {
    expect(prompt).not.toContain("Form has a declaration/agreement checkbox");
    expect(prompt).toContain(
      "blocks/applicant-declaration` | confirmation | Never for the declaration step",
    );
  });

  it("uses the resolving contact-telephone ref, not contact-number", () => {
    expect(prompt).not.toContain("components/contact-number");
    expect(prompt).toContain("components/contact-telephone");
  });

  it("instructs a distinct fieldId override when the same component is reused across steps", () => {
    expect(prompt).toContain("same component across different steps");
  });

  it("requires every stepId to be unique across the form", () => {
    expect(prompt).toContain("EVERY stepId MUST be unique");
  });

  it("teaches the kebab-case id rule and that snake_case/camelCase are rejected", () => {
    expect(prompt).toContain("EVERY id MUST be kebab-case");
    expect(prompt).toContain("^[a-z][a-z0-9]*(-[a-z0-9]+)*$");
    expect(prompt).toContain("snake_case");
    expect(prompt).toContain("camelCase");
  });

  it("defaults every generated recipe to meta.visibility: draft (#1682)", () => {
    // The schema example carries the meta object...
    expect(prompt).toContain('"meta": {"visibility": "draft"}');
    // ...and an explicit rule requires it on every generated recipe.
    expect(prompt).toContain("EVERY recipe MUST default to");
  });

  it("documents the optionalIf behaviour", () => {
    expect(prompt).toContain('"type": "optionalIf"');
    expect(prompt).toContain("stays VISIBLE but becomes optional");
  });

  it("forbids writing (optional) into labels and teaches required value false", () => {
    expect(prompt).toContain('NEVER write "(optional)"');
    expect(prompt).toContain('"required": { "value": false }');
    expect(prompt).toContain("omission inherits the registry");
  });

  it("guards the alternative-identity pattern (reveal toggle + optionalIf)", () => {
    expect(prompt).toContain(
      "Never leave the primary field unconditionally required next to a reveal toggle",
    );
  });

  it("gates eligibility on the question, never on a disabled-field stop step", () => {
    expect(prompt).toContain("## Eligibility Stops");
    expect(prompt).toContain('"pattern": {"value": "^yes$"');
    expect(prompt).toContain(
      'NEVER build a separate "you are not eligible" step',
    );
  });

  it("explains step-level behaviours live in a behaviours array on the step", () => {
    // The lead-in must distinguish step-level from field-level placement.
    expect(prompt).toContain("STEP-level");
    expect(prompt).toContain("as a sibling of");
  });

  it("documents the stepConditionalOn behaviour with a required targetStepId", () => {
    expect(prompt).toContain('"type": "stepConditionalOn"');
    // targetStepId is optional on field-level conditionals but required here.
    expect(prompt).toContain("targetStepId is REQUIRED here");
  });

  it("documents the repeatable behaviour as a step-level Add another? behaviour", () => {
    expect(prompt).toContain('"type": "repeatable"');
    expect(prompt).toContain("Add another?");
  });

  it("mentions sharedFields only as an adjunct to a repeatable step", () => {
    expect(prompt).toContain('"type": "sharedFields"');
    expect(prompt).toContain("only meaningful alongside");
  });

  it("documents the fieldArray behaviour with its JSON shape", () => {
    expect(prompt).toContain('"type": "fieldArray"');
    expect(prompt).toContain('"min"');
    expect(prompt).toContain('"max"');
    expect(prompt).toContain('"addAnotherLabel"');
  });

  it("restricts fieldArray to the supported field types only", () => {
    expect(prompt).toContain("text, number, time, tel, email, textarea");
    expect(prompt).toContain("must NOT be used on other field types");
  });

  it("gives the fieldArray vs repeatable decision rule", () => {
    expect(prompt).toMatch(
      /one (question|field) (is )?answered (several|multiple) times/i,
    );
    expect(prompt).toMatch(/group of fields (that )?repeat(s)? together/i);
  });

  it("teaches the same-for-every-item gate instead of N fields to fill one by one", () => {
    expect(prompt).toContain("Ask One Question Once, Not Once Per Item");
    // The three parts of the pattern: the gate, the shared field on "yes", and
    // the per-item fields keeping their own condition plus a second on "no".
    expect(prompt).toContain('gate being `"yes"`');
    expect(prompt).toContain('gate being `"no"`');
    // The pattern only works because stacked conditions AND together — without
    // that, a per-item field would show alongside the shared one.
    expect(prompt).toMatch(/combine with AND/i);
    // ...and it must stay opt-in: a gate is wrong when answers differ per item.
    expect(prompt).toMatch(/answers normally differ per item/i);
  });

  it("directs relationship fields to components/relationship, not a text input", () => {
    expect(prompt).toContain("Relationship fields use components/relationship");
    // The component reference must surface it as a select with baked-in options.
    expect(prompt).toContain("components/relationship — select (HAS options");
    // The old guidance steered relationship fields to generic-text — must not return.
    expect(prompt).not.toContain("free-text relationship fields");
  });

  it("makes address line 2 and similar continuation lines explicitly optional", () => {
    // Continuation lines must carry an explicit required: {value: false} —
    // omission inherits required: true from the registry base.
    expect(prompt).toContain('"address line 2"');
    expect(prompt).toContain(
      'These must be OPTIONAL: set `"required": {"value": false}` explicitly',
    );
    // The inferred-required list must name line 1 specifically, not bare
    // "address" (which would sweep line 2 into required-by-default).
    expect(prompt).toMatch(
      /common required fields \([^)]*\baddress line 1\b[^)]*\)/,
    );
    expect(prompt).not.toMatch(
      /common required fields \([^)]*\baddress\b(?! line 1)[^)]*\)/,
    );
  });

  it("documents the numeric bound validations with literal or cross-field reference", () => {
    // min/max are the or-equal forms, gt/lt the strict forms — all four listed.
    for (const rule of ["min", "max", "gt", "lt"]) {
      expect(prompt).toMatch(new RegExp(`^- ${rule}: `, "m"));
    }
    // The literal-or-reference shape and the kebab-case reference id.
    expect(prompt).toContain('"referenceFieldId": "start-year"');
    // No gte/lte exists — or-equal comparisons must route through min/max.
    expect(prompt).toContain("There is NO gte/lte");
    // The worked start-year/end-year range example.
    expect(prompt).toContain('"fieldId": "end-year"');
  });

  it("documents scaleBy on the numeric bound validations (#3636)", () => {
    expect(prompt).toContain("#### Scaling the value by another answer");
    expect(prompt).toContain(
      '"scaleBy": {"referenceFieldId": "income-frequency", "factors": {"weekly": 4',
    );
  });

  it("pins the declaration step to the declaration-confirmed checkbox", () => {
    // Rule 17 + the Declaration Checkbox Pattern: one standard confirmation
    // checkbox with fixed fieldId/label/statement, required. Only a
    // service-specific acknowledgement checkbox may sit beside it (#2957).
    expect(prompt).toContain(
      "The declaration step contains the standard declaration checkbox",
    );
    expect(prompt).toContain('"fieldId": "declaration-confirmed"');
    expect(prompt).toContain('"label": "Declaration"');
    // No worked example may place an extra field inside the declaration step.
    expect(prompt).not.toContain('"fieldId": "declaration-date"');
  });

  it("gives the standard declaration statement verbatim, with no placeholder (#2957)", () => {
    expect(prompt).not.toContain("Full declaration statement text");
    const pattern = prompt.slice(
      prompt.indexOf("## Declaration Checkbox Pattern"),
    );
    expect(pattern).toContain(
      '"label": "I confirm that the information I have provided is true and correct to the best of my knowledge."',
    );
    // Existing forms carry service-specific acknowledgements beside the
    // standard checkbox; an edit must keep them, never fold them into it.
    expect(prompt).toMatch(/keep any existing acknowledgement/i);
  });

  it("documents minYear/maxYear with literal value or currentYear, never a reference", () => {
    expect(prompt).toMatch(/^- minYear: /m);
    expect(prompt).toMatch(/^- maxYear: /m);
    expect(prompt).toContain('"currentYear": true');
    expect(prompt).toContain("do NOT accept referenceFieldId");
  });

  // #2710: a required rule with no error (or a generic one) makes the runtime
  // fall back to "This field is required", which names no field and becomes the
  // error-summary link text verbatim. No example may teach that by example.
  it("gives every required example an error message that names the field", () => {
    // Messages that name no field. Matched case-insensitively on the whole
    // error string, so "Type of licence is required" is unaffected.
    const NAMES_NOTHING = [
      "this field is required",
      "error message",
      "required",
      "select an option",
      "select an answer",
      "...",
    ];
    // Quoted key only — the `- required: {...}` line in the Validation Types
    // list documents the shape, it is not an element example.
    const rules = [...prompt.matchAll(/"required":\s*\{[^}]*\}/g)]
      .map((match) => match[0])
      .filter((rule) => /"value":\s*true/.test(rule));
    expect(rules.length).toBeGreaterThan(0);

    const offenders = rules.filter((rule) => {
      const error = rule.match(/"error":\s*"([^"]*)"/)?.[1]?.trim() ?? "";
      return error === "" || NAMES_NOTHING.includes(error.toLowerCase());
    });
    expect(offenders).toEqual([]);
  });

  it("names the generic sentinel only to forbid it, never as an example", () => {
    expect(prompt).not.toMatch(/"error":\s*"This field is required"/i);
    expect(prompt).toContain('NEVER "This field is required"');
  });

  it("states the required rule on every generic-primitive element example", () => {
    // The generic primitives are required-by-default, so an example that omits
    // the rule silently emits a required field carrying the sentinel — which is
    // invisible to the check above, since it inspects rules that are present.
    // One element object per line is this prompt's house style.
    const silent = prompt
      .split("\n")
      .filter((line) => /^\s*\{"ref": "components\/generic-/.test(line))
      .filter((line) => !line.includes('"required"'));
    expect(silent).toEqual([]);
  });

  it("makes the repeatable-step example's detail fields explicitly required", () => {
    // This example is copied near-verbatim into real recipes, and
    // components/generic-* are required-by-default — omitting the rule ships
    // the generic sentinel as the message.
    expect(prompt).toContain('"error": "Type of licence is required"');
    expect(prompt).toContain('"error": "Date of endorsement is required"');
  });
});
