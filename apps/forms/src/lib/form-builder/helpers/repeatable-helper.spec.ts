import {
  repeatStepConcactenator,
  getRepeatStepId,
  getRepeatStepCount,
  generateRepeatableAddAnotherField,
  buildRepeatPages,
  nextRepeatCount,
  restoreRepeatCounts,
  getEffectiveRepeatBounds,
  getInstanceMarker,
} from "./repeatable-helper";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import { formatDataForSubmission } from "@forms/form-api";
import { evaluateFormView } from "./behavior-helper";
import type {
  RepeatableBehaviour,
  SharedFieldsBehaviour,
} from "@govtech-bb/form-types";

// ---------------------------------------------------------------------------
// Minimal fixture helpers
// ---------------------------------------------------------------------------

function makeField(fieldId: string, stepId: string): ClientPrimitive {
  return {
    id: `${stepId}_${fieldId}`,
    fieldId,
    stepId,
    name: fieldId,
    label: fieldId,
    htmlType: "text",
    disabled: false,
    hidden: false,
  };
}

function makeStep(
  stepId: string,
  fieldIds: string[] = [],
  behaviours?: ClientFormStep["behaviours"],
): ClientFormStep {
  return {
    stepId,
    title: `Step ${stepId}`,
    fields: fieldIds.map((fid) => makeField(fid, stepId)),
    behaviours,
  };
}

function makeRepeatableBehaviour(
  min: number,
  max: number,
): RepeatableBehaviour {
  return { type: "repeatable", min, max };
}

function makeSharedFieldsBehaviour(fieldIds: string[]): SharedFieldsBehaviour {
  return { type: "sharedFields", fieldIds };
}

// ---------------------------------------------------------------------------
// repeatStepConcactenator
// ---------------------------------------------------------------------------

describe("repeatStepConcactenator", () => {
  it("is the tilde character", () => {
    expect(repeatStepConcactenator).toBe("~");
  });
});

// ---------------------------------------------------------------------------
// getRepeatStepId
// ---------------------------------------------------------------------------

describe("getRepeatStepId", () => {
  it("joins stepId and count with the concatenator", () => {
    expect(getRepeatStepId("personalInfo", 1)).toBe("personalInfo~1");
    expect(getRepeatStepId("personalInfo", 2)).toBe("personalInfo~2");
  });

  it("works with multi-part step IDs", () => {
    expect(getRepeatStepId("section-A", 3)).toBe("section-A~3");
  });
});

// ---------------------------------------------------------------------------
// getRepeatStepCount
// ---------------------------------------------------------------------------

describe("getRepeatStepCount", () => {
  it("returns 0 for a base step ID with no separator", () => {
    expect(getRepeatStepCount("personalInfo")).toBe(0);
  });

  it("returns the numeric suffix for a repeat step ID", () => {
    expect(getRepeatStepCount("personalInfo~1")).toBe(1);
    expect(getRepeatStepCount("personalInfo~5")).toBe(5);
  });

  it("returns undefined when the suffix after the separator is non-numeric", () => {
    expect(getRepeatStepCount("personalInfo~abc")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// getInstanceMarker
// ---------------------------------------------------------------------------

describe("getInstanceMarker", () => {
  it("returns undefined for a base step (instance 1 is never marked)", () => {
    const step = makeStep(
      "dependents",
      ["firstName"],
      [makeRepeatableBehaviour(1, 5)],
    );
    expect(getInstanceMarker(step)).toBeUndefined();
  });

  it("returns undefined for a step with no behaviours and no repeat suffix", () => {
    expect(getInstanceMarker(makeStep("personalInfo"))).toBeUndefined();
  });

  it("returns undefined when the repeat suffix is non-numeric", () => {
    const step = makeStep("dependents~abc");
    expect(getInstanceMarker(step)).toBeUndefined();
  });

  it("auto-numbers a ~N instance when no instanceLabel is configured", () => {
    // Without sharedFields the base step is instance 1, so ~1 displays as 2.
    const step = makeStep(
      "dependents~1",
      ["firstName"],
      [makeRepeatableBehaviour(1, 5)],
    );
    expect(getInstanceMarker(step)).toEqual({ text: "2", hasLabel: false });
  });

  it("numbers later instances by suffix + 1 without sharedFields", () => {
    const step = makeStep(
      "dependents~3",
      ["firstName"],
      [makeRepeatableBehaviour(1, 5)],
    );
    expect(getInstanceMarker(step)).toEqual({ text: "4", hasLabel: false });
  });

  it("uses the configured instanceLabel with the display number", () => {
    const step = makeStep(
      "dependents~1",
      ["firstName"],
      [{ ...makeRepeatableBehaviour(1, 5), instanceLabel: "Dependent" }],
    );
    expect(getInstanceMarker(step)).toEqual({
      text: "Dependent 2",
      hasLabel: true,
    });
  });

  it("auto-numbers a ~N instance that lost its behaviours", () => {
    // Defensive: a ~N suffix only arises from repeatable cloning, so the
    // fallback marker still applies even if behaviours are missing.
    const step = makeStep("dependents~1");
    expect(getInstanceMarker(step)).toEqual({ text: "2", hasLabel: false });
  });

  describe("with sharedFields (base step is a separate shared-values page)", () => {
    // In the shared-fields layout the instances are ~1..~min and the base
    // step holds only the shared fields — so ~1 IS instance 1.
    const behaviours = (label?: string): ClientFormStep["behaviours"] => [
      label
        ? { ...makeRepeatableBehaviour(2, 5), instanceLabel: label }
        : makeRepeatableBehaviour(2, 5),
      makeSharedFieldsBehaviour(["sharedField"]),
    ];

    it("returns undefined for ~1 (it is instance 1)", () => {
      const step = makeStep("dependents~1", ["firstName"], behaviours());
      expect(getInstanceMarker(step)).toBeUndefined();
    });

    it("numbers ~N as N", () => {
      const step = makeStep("dependents~2", ["firstName"], behaviours());
      expect(getInstanceMarker(step)).toEqual({ text: "2", hasLabel: false });
    });

    it("combines instanceLabel with the shared-fields numbering", () => {
      const step = makeStep(
        "dependents~3",
        ["firstName"],
        behaviours("Dependent"),
      );
      expect(getInstanceMarker(step)).toEqual({
        text: "Dependent 3",
        hasLabel: true,
      });
    });
  });
});

// ---------------------------------------------------------------------------
// generateRepeatableAddAnotherField
// ---------------------------------------------------------------------------

describe("generateRepeatableAddAnotherField", () => {
  it("returns a ClientPrimitive with the correct shape", () => {
    const field = generateRepeatableAddAnotherField("personalInfo");
    expect(field.fieldId).toBe("addAnother");
    expect(field.stepId).toBe("personalInfo");
    expect(field.id).toBe("personalInfo_addAnother");
    expect(field.htmlType).toBe("radio");
    expect(field.disabled).toBe(false);
    expect(field.hidden).toBe(false);
    expect(field.options).toEqual([
      { label: "Yes", value: "yes" },
      { label: "No", value: "no" },
    ]);
    expect(field.validations?.required?.value).toBe(true);
  });

  it("defaults the label to 'Add another?' when none is given", () => {
    const field = generateRepeatableAddAnotherField("personalInfo");
    expect(field.label).toBe("Add another?");
  });

  it("uses a custom label when provided", () => {
    const field = generateRepeatableAddAnotherField(
      "qualifications",
      "Do you want to add another qualification?",
    );
    expect(field.label).toBe("Do you want to add another qualification?");
  });
});

// ---------------------------------------------------------------------------
// getEffectiveRepeatBounds
// ---------------------------------------------------------------------------

describe("getEffectiveRepeatBounds", () => {
  it("returns min:1 max:Infinity for bare {type:'repeatable'} (no min/max) (#771)", () => {
    const bounds = getEffectiveRepeatBounds({ type: "repeatable" });
    expect(bounds.min).toBe(1);
    expect(bounds.max).toBe(Infinity);
  });

  it("clamps min:0 to 1 and uses valid max (#771)", () => {
    const bounds = getEffectiveRepeatBounds({
      type: "repeatable",
      min: 0,
      max: 5,
    });
    expect(bounds.min).toBe(1);
    expect(bounds.max).toBe(5);
  });

  it("floors fractional min:2.7 and treats max:-1 as Infinity (#771)", () => {
    const bounds = getEffectiveRepeatBounds({
      type: "repeatable",
      min: 2.7,
      max: -1,
    } as unknown as RepeatableBehaviour);
    expect(bounds.min).toBe(2);
    expect(bounds.max).toBe(Infinity);
  });

  it("passes through valid min:2 max:5 unchanged (#771)", () => {
    const bounds = getEffectiveRepeatBounds({
      type: "repeatable",
      min: 2,
      max: 5,
    });
    expect(bounds.min).toBe(2);
    expect(bounds.max).toBe(5);
  });

  it("treats max equal to min as valid cap (#771)", () => {
    const bounds = getEffectiveRepeatBounds({
      type: "repeatable",
      min: 1,
      max: 1,
    });
    expect(bounds.min).toBe(1);
    expect(bounds.max).toBe(1);
  });

  it("treats max less than effective min as Infinity (#771)", () => {
    // max:1 with min:3 — floor(1) < min(3) → Infinity
    const bounds = getEffectiveRepeatBounds({
      type: "repeatable",
      min: 3,
      max: 1,
    });
    expect(bounds.min).toBe(3);
    expect(bounds.max).toBe(Infinity);
  });
});

describe("buildRepeatPages", () => {
  it("leaves ordinary and already numbered pages alone", () => {
    const definitions = [
      makeStep("intro", ["name"]),
      makeStep("vehicle~1", ["type"], [makeRepeatableBehaviour(1, 3)]),
    ];
    expect(buildRepeatPages(definitions)).toEqual({
      steps: definitions,
      repeatSettings: {},
    });
  });

  it.each([
    { type: "repeatable" },
    makeRepeatableBehaviour(0, 3),
  ] as RepeatableBehaviour[])(
    "starts with one entry and an Add another control for %o",
    (behaviour) => {
      const { steps, repeatSettings } = buildRepeatPages([
        makeStep("vehicle", ["type"], [behaviour]),
      ]);
      expect(steps.map((step) => step.stepId)).toEqual(["vehicle"]);
      expect(repeatSettings.vehicle.orderedStepIds).toEqual(["vehicle"]);
      expect(steps[0].fields.map((field) => field.id)).toEqual([
        "vehicle_type",
        "vehicle_addAnother",
      ]);
    },
  );

  it("shows Add another from the last required entry up to the cap", () => {
    const definitions = [
      makeStep(
        "vehicle",
        ["type"],
        [
          {
            ...makeRepeatableBehaviour(2, 4),
            addAnotherLabel: "Another vehicle?",
          },
        ],
      ),
      makeStep("review"),
    ];
    const { steps, repeatSettings } = buildRepeatPages(definitions, {
      vehicle: 99,
    });
    expect(steps.map((step) => step.stepId)).toEqual([
      "vehicle",
      "vehicle~1",
      "vehicle~2",
      "vehicle~3",
      "review",
    ]);
    expect(repeatSettings.vehicle.orderedStepIds).toEqual([
      "vehicle",
      "vehicle~1",
      "vehicle~2",
      "vehicle~3",
    ]);
    expect(
      steps.flatMap((step) =>
        step.fields.filter((field) => field.fieldId === "addAnother"),
      ),
    ).toMatchObject([
      { id: "vehicle~1_addAnother", label: "Another vehicle?" },
      { id: "vehicle~2_addAnother", label: "Another vehicle?" },
    ]);
    expect(steps[2].fields[0]).toMatchObject({
      id: "vehicle~2_type",
      stepId: "vehicle~2",
      fieldId: "type",
    });
    expect(getInstanceMarker(steps[2])).toEqual({ text: "3", hasLabel: false });
  });

  it("uses the effective minimum and treats a negative maximum as unlimited", () => {
    const definitions = [
      makeStep("vehicle", ["type"], [makeRepeatableBehaviour(2.7, -1)]),
    ];
    const { steps } = buildRepeatPages(definitions);
    expect(
      steps.flatMap((step) => step.fields.map((field) => field.id)),
    ).toEqual(["vehicle_type", "vehicle~1_type", "vehicle~1_addAnother"]);
    expect(buildRepeatPages(definitions, { vehicle: 3 }).steps).toHaveLength(3);
  });

  it("keeps all required entries without Add another when min equals max", () => {
    const { steps } = buildRepeatPages(
      [makeStep("vehicle", ["type"], [makeRepeatableBehaviour(2, 2)])],
      { vehicle: 1 },
    );
    expect(
      steps.flatMap((step) => step.fields.map((field) => field.id)),
    ).toEqual(["vehicle_type", "vehicle~1_type"]);
  });

  it("resolves local conditions per entry without changing definitions or other pages' rules", () => {
    const vehicle = makeStep(
      "vehicle",
      ["type", "reg"],
      [makeRepeatableBehaviour(1, 3)],
    );
    const condition = {
      targetFieldId: "type",
      operator: "equal",
      value: "renew",
    } as const;
    vehicle.fields[1].behaviours = [
      { type: "optionalIf", ...condition },
      { type: "fieldConditionalOn", ...condition },
      { type: "optionalIf", ...condition, targetStepId: "other-step" },
      { type: "fieldConditionalOn", ...condition, targetStepId: "other-step" },
    ];
    const definitions = [vehicle];
    const original = structuredClone(definitions);
    const { steps } = buildRepeatPages(definitions, { vehicle: 2 });
    expect(definitions).toEqual(original);
    expect(steps[0].fields[1].behaviours?.[0]).toMatchObject({
      targetStepId: "vehicle",
    });
    expect(steps[1].fields[1].behaviours).toMatchObject([
      { targetStepId: "vehicle~1" },
      { targetStepId: "vehicle~1" },
      { targetStepId: "other-step" },
      { targetStepId: "other-step" },
    ]);
  });

  it("scopes explicit same-step conditions to the added entry", () => {
    const vehicle = makeStep(
      "vehicle",
      ["leased", "lessor", "owner"],
      [makeRepeatableBehaviour(1, 2)],
    );
    const condition = {
      targetStepId: "vehicle",
      targetFieldId: "leased",
      operator: "equal",
      value: "yes",
    } as const;
    vehicle.fields[1].behaviours = [
      { type: "fieldConditionalOn", ...condition },
    ];
    vehicle.fields[2].behaviours = [{ type: "optionalIf", ...condition }];
    const { steps } = buildRepeatPages([vehicle], { vehicle: 2 });
    const view = evaluateFormView(steps, {
      vehicle_leased: "no",
      "vehicle~1_leased": "yes",
    });
    expect(view.visibleFields(steps[0])).not.toContain(steps[0].fields[1]);
    expect(view.visibleFields(steps[1])).toContain(steps[1].fields[1]);
    expect(view.isFieldOptional(steps[0].fields[2])).toBe(false);
    expect(view.isFieldOptional(steps[1].fields[2])).toBe(true);
  });

  it("keeps an explicit reference to the first page when repeating a second required entry", () => {
    const vehicle = makeStep(
      "vehicle",
      ["leased", "lessor"],
      [makeRepeatableBehaviour(2, 3)],
    );
    vehicle.fields[1].behaviours = [
      {
        type: "fieldConditionalOn",
        targetStepId: "vehicle",
        targetFieldId: "leased",
        operator: "equal",
        value: "yes",
      },
    ];
    const { steps } = buildRepeatPages([vehicle], { vehicle: 3 });
    const view = evaluateFormView(steps, {
      vehicle_leased: "no",
      "vehicle~1_leased": "yes",
      "vehicle~2_leased": "yes",
    });
    expect(view.visibleFields(steps[1])).not.toContain(steps[1].fields[1]);
    expect(view.visibleFields(steps[2])).not.toContain(steps[2].fields[1]);
  });

  it("points shared conditions at the separate shared page and local ones at the entry", () => {
    const step = makeStep(
      "people",
      ["team", "name", "reason"],
      [makeRepeatableBehaviour(0, 3), makeSharedFieldsBehaviour(["team"])],
    );
    step.fields[2].behaviours = [
      {
        type: "optionalIf",
        targetFieldId: "team",
        operator: "equal",
        value: "skip",
      },
      {
        type: "fieldConditionalOn",
        targetFieldId: "name",
        operator: "equal",
        value: "Sam",
      },
    ];
    const { steps, repeatSettings } = buildRepeatPages([step]);
    expect(steps.map((page) => page.fields.map((field) => field.id))).toEqual([
      ["people_team"],
      ["people~1_name", "people~1_reason", "people~1_addAnother"],
    ]);
    expect(repeatSettings.people.orderedStepIds).toEqual(["people~1"]);
    expect(steps[1].fields[1].behaviours).toMatchObject([
      { targetStepId: "people" },
      { targetStepId: "people~1" },
    ]);
  });
});

describe("nextRepeatCount", () => {
  const definitions = [
    makeStep("vehicle", ["type"], [makeRepeatableBehaviour(1, 4)]),
  ];
  const { vehicle } = buildRepeatPages(definitions, {
    vehicle: 3,
  }).repeatSettings;

  it("adds a successor only when needed and respects the maximum", () => {
    expect(nextRepeatCount(vehicle, "vehicle", "yes")).toBe(3);
    expect(nextRepeatCount(vehicle, "vehicle~1", "yes")).toBe(3);
    expect(nextRepeatCount(vehicle, "vehicle~2", "yes")).toBe(4);
    const full = buildRepeatPages(definitions, { vehicle: 4 }).repeatSettings
      .vehicle;
    expect(nextRepeatCount(full, "vehicle~3", "yes")).toBe(4);
  });

  it("truncates after the current entry without changing the existing order", () => {
    expect(nextRepeatCount(vehicle, "vehicle~1", "no")).toBe(2);
    expect(nextRepeatCount(vehicle, "vehicle", "no")).toBe(1);
    expect(vehicle.orderedStepIds).toEqual([
      "vehicle",
      "vehicle~1",
      "vehicle~2",
    ]);
  });

  it.each(["", "vehicle~abc", "vehicle~3", "other"])(
    "ignores unknown page %o",
    (id) => {
      expect(nextRepeatCount(vehicle, id, "yes")).toBe(3);
      expect(nextRepeatCount(vehicle, id, "no")).toBe(3);
    },
  );
});

describe("restoreRepeatCounts", () => {
  const definitions = [
    makeStep("intro"),
    makeStep("people", ["name"], [makeRepeatableBehaviour(1, 3)]),
    makeStep("vehicle", ["type"], [makeRepeatableBehaviour(2, 4)]),
  ];

  it("starts at each minimum without saved answers", () => {
    expect(restoreRepeatCounts(definitions, {})).toEqual({
      people: 1,
      vehicle: 2,
    });
  });

  it("stops at the first gap even with later saved answers", () => {
    expect(
      restoreRepeatCounts(definitions, {
        people_name: "Sam",
        "people~2_name": "Jo",
        "people~bad_name": "Alex",
        "vehicle~1_type": "car",
        "vehicle~2_type": "van",
      }),
    ).toEqual({ people: 1, vehicle: 3 });
  });

  it("restores consecutive entries regardless of key order up to the maximum", () => {
    expect(
      restoreRepeatCounts(definitions, {
        "people~3_name": "Chris",
        "people~2_name": "Jo",
        "people~1_name": "Sam",
      }).people,
    ).toBe(3);
  });
});

describe("restoring shared answers", () => {
  function restoreVolunteers(
    saved: Record<string, unknown>,
    shared = ["team-name"],
  ) {
    const definitions = [
      makeStep(
        "volunteers",
        [...shared, "volunteer-name"],
        [makeRepeatableBehaviour(1, 2), makeSharedFieldsBehaviour(shared)],
      ),
    ];
    return buildRepeatPages(
      definitions,
      restoreRepeatCounts(definitions, saved),
    );
  }

  const savedData = {
    "volunteers_team-name": "Demo volunteers",
    "volunteers~1_volunteer-name": "Sam Example",
  };

  it("keeps the shared page out of entry numbering and stops offering Add another at the cap", () => {
    const { steps, repeatSettings } = restoreVolunteers({
      ...savedData,
      "volunteers~2_volunteer-name": "Jo Example",
    });
    expect(steps.map((step) => step.stepId)).toEqual([
      "volunteers",
      "volunteers~1",
      "volunteers~2",
    ]);
    expect(repeatSettings.volunteers.orderedStepIds).toEqual([
      "volunteers~1",
      "volunteers~2",
    ]);
    expect(steps.map(getInstanceMarker)).toEqual([
      undefined,
      undefined,
      { text: "2", hasLabel: false },
    ]);
    expect(steps[2].fields.map((field) => field.fieldId)).toEqual([
      "volunteer-name",
    ]);
    expect(
      nextRepeatCount(repeatSettings.volunteers, "volunteers~1", "no"),
    ).toBe(1);
  });

  it("submits the latest shared and individual answers after a reload", () => {
    const saved = { ...savedData, "volunteers~2_volunteer-name": "Jo Example" };
    const { repeatSettings } = restoreVolunteers(saved);
    const edited = {
      ...saved,
      "volunteers_team-name": "New team",
      "volunteers~1_volunteer-name": "Alex Example",
    };
    expect(formatDataForSubmission(edited, repeatSettings, [])).toEqual({
      volunteers: [
        { "team-name": "New team", "volunteer-name": "Alex Example" },
        { "team-name": "New team", "volunteer-name": "Jo Example" },
      ],
    });
  });

  it("submits saved shared answers with the entry", () => {
    const { repeatSettings } = restoreVolunteers(savedData);
    expect(
      formatDataForSubmission(savedData, repeatSettings, []).volunteers,
    ).toEqual([
      { "team-name": "Demo volunteers", "volunteer-name": "Sam Example" },
    ]);
  });

  it("retains a hidden shared answer without submitting it", () => {
    const saved = { ...savedData, "volunteers_team-area": "Christ Church" };
    const { repeatSettings } = restoreVolunteers(saved, [
      "team-name",
      "team-area",
    ]);
    const payload = formatDataForSubmission(saved, repeatSettings, [
      makeField("team-area", "volunteers"),
    ]);
    expect(payload.volunteers[0]).not.toHaveProperty("team-area");
    expect(payload.volunteers[0]).toMatchObject({
      "team-name": "Demo volunteers",
      "volunteer-name": "Sam Example",
    });
    expect(saved["volunteers_team-area"]).toBe("Christ Church");
  });

  it("keeps a shared answer empty when nothing was saved for it", () => {
    const saved = { "volunteers~1_volunteer-name": "Sam Example" };
    const { repeatSettings } = restoreVolunteers(saved);
    expect(
      formatDataForSubmission(saved, repeatSettings, []).volunteers,
    ).toEqual([{ "team-name": "", "volunteer-name": "Sam Example" }]);
  });
});
