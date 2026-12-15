import type { v2 } from "@govtech-bb/form-types";
import { answersV2, buildFormV2 } from "@forms/lib";

const served = {
  id: "demo",
  title: "Demo",
  timeZone: "America/Barbados",
  steps: [
    {
      id: "page-one",
      key: "pageOne",
      role: "questions",
      title: "One",
      elements: [
        {
          type: "question",
          id: "name",
          key: "fullName",
          label: "Name",
          kind: "text",
        },
        { type: "question", id: "born", label: "Born", kind: "date" },
        {
          type: "question",
          id: "size",
          label: "Size",
          kind: "choice",
          options: [{ id: "one", label: "One", value: 1 }],
          config: { selection: "single", presentation: "radio" },
        },
        {
          type: "question",
          id: "agree",
          label: "Agree",
          kind: "choice",
          options: [{ id: "yes", label: "Yes", value: true }],
          config: { selection: "multiple", presentation: "checkboxes" },
        },
      ],
    },
    {
      id: "page-two",
      role: "questions",
      title: "Two",
      elements: [{ type: "question", id: "name", label: "Name", kind: "text" }],
    },
  ],
} as unknown as v2.ServedForm;

const meta = buildFormV2(served);

describe("answersV2", () => {
  it("groups by page key, then question key", () => {
    expect(
      answersV2(meta, {
        "page-one_fullName": "Ada",
        "page-two_name": "Bo",
      }),
    ).toEqual({
      pageOne: { fullName: "Ada" },
      "page-two": { name: "Bo" },
    });
  });

  it("turns date boxes into the ISO date and leaves an incomplete one out", () => {
    expect(
      answersV2(meta, {
        "page-one_born": { day: "3", month: "4", year: "2001" },
      }).pageOne.born,
    ).toBe("2001-04-03");
    const partial = answersV2(meta, {
      "page-one_born": { day: "3", month: "", year: "" },
    });
    expect(partial.pageOne).not.toHaveProperty("born");
    expect(answersV2(meta, {}).pageOne).toEqual({});
  });

  it("types numeric and boolean choices", () => {
    expect(
      answersV2(meta, {
        "page-one_size": "1",
        "page-one_agree": ["true"],
      }).pageOne,
    ).toEqual({ size: 1, agree: [true] });
  });
});
