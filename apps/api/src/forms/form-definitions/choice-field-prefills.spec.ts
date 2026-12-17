import * as fs from "node:fs";
import * as path from "node:path";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import type { Primitive } from "@govtech-bb/form-types";
import {
  isChoiceField,
  validateFieldEntries,
} from "@govtech-bb/form-validation";
import { parishValue } from "@/geocode/geocode-result";

// #3666: a choice field's answer must be one of its options, on the browser
// and on the API. Some values reach a choice field without the applicant
// picking them: a recipe's `defaultValue`, the parish an address lookup fills
// from the geocoder, and the parish the API fills from the coordinate before
// validating (catchment routing, parish-boundaries.geojson). If any were off
// the list, every applicant on that form would be refused with no way to pick
// it, so pin them on the hydrated recipes (options can come from the
// registry, not the recipe). This reads the recipe files and the builtin
// catalog only: recipes served from api_v2 (ADR 0142) and custom components
// stored in the database are not covered here.
const RECIPES_DIR = path.resolve(__dirname, "recipes");
const PARISH_BOUNDARIES = path.resolve(
  __dirname,
  "../../catchment/parish-boundaries.geojson",
);

const PARISH_NAMES = [
  "Christ Church",
  "Saint Andrew",
  "Saint George",
  "Saint James",
  "Saint John",
  "Saint Joseph",
  "Saint Lucy",
  "Saint Michael",
  "Saint Peter",
  "Saint Philip",
  "Saint Thomas",
];

const hydrated = fs
  .readdirSync(RECIPES_DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((file) =>
    hydrateForm(
      serviceContractRecipeSchema.parse(
        JSON.parse(fs.readFileSync(path.join(RECIPES_DIR, file), "utf8")),
      ),
      getCatalog(),
    ),
  );

const isOffList = (field: Primitive, value: unknown) =>
  validateFieldEntries(field, value, {}, {}).some(
    (e) => e.code === "invalid_option",
  );

describe("values the platform writes into choice fields (#3666)", () => {
  it("hydrates every recipe", () => {
    expect(hydrated.length).toBeGreaterThan(0);
  });

  it("no recipe defaults a choice field to a value that is not an option", () => {
    const offList = hydrated.flatMap((form) =>
      form.steps.flatMap((step) =>
        step.elements
          .filter(
            (el) =>
              isChoiceField(el.htmlType) &&
              el.defaultValue !== undefined &&
              isOffList(el, el.defaultValue),
          )
          .map((el) => `${form.formId} ${step.stepId}.${el.fieldId}`),
      ),
    );
    expect(offList).toEqual([]);
  });

  it("every parish the geocoder or the boundaries can write is an option of the field it fills", () => {
    const geocoded = PARISH_NAMES.map(parishValue);
    expect(geocoded).not.toContain("");
    const bounded = (
      JSON.parse(fs.readFileSync(PARISH_BOUNDARIES, "utf8")) as {
        features: { properties: { parish: string } }[];
      }
    ).features.map((f) => f.properties.parish);
    const values = [...new Set([...geocoded, ...bounded])];

    const filled = hydrated.flatMap((form) =>
      form.steps.flatMap((step) =>
        step.elements.flatMap((el) => {
          const target = (el as { geocodeTargets?: { parishFieldId?: string } })
            .geocodeTargets?.parishFieldId;
          const parish = target
            ? step.elements.find((p) => p.fieldId === target)
            : undefined;
          return parish
            ? [{ id: `${form.formId} ${step.stepId}`, parish }]
            : [];
        }),
      ),
    );
    expect(filled.length).toBeGreaterThan(0);

    const refused = filled.flatMap(({ id, parish }) =>
      values
        .filter((v) => isOffList(parish, v))
        .map((v) => `${id}.${parish.fieldId} refuses ${v}`),
    );
    expect(refused).toEqual([]);
  });
});
