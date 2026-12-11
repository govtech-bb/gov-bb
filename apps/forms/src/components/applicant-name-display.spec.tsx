import type { Mock } from "vitest";
/**
 * applicant-name-display.spec.tsx
 *
 * Covers:
 * - Returns null when both firstName and lastName are undefined
 * - Returns null when both are empty strings (falsy)
 * - Renders the applicant block when firstName is set
 * - Displays full name (first + middle + last), middle omitted when absent
 * - Resolves the `applicant-details` naming (applicant-first-name, …)
 * - Resolves the camelCase naming (firstName, otherNames, lastName)
 * - Resolves the `your-*` naming (your-first-name, …)
 * - Displays the current date in the written format ("May 22nd, 2026")
 * - formatToday: every ordinal ending, and the local date rather than UTC
 * - With a recipe's declarantName, shows the first visible source's name
 * - Labels the name with the step's declarantLabel, else "Applicant's name:"
 */

import { render, screen } from "@testing-library/react";
import { useStore } from "@tanstack/react-form";
import type { DeclarantNameSource } from "@govtech-bb/form-types";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import ApplicantNameDisplay, { formatToday } from "./applicant-name-display";

vi.mock("@tanstack/react-form", () => ({
  useStore: vi.fn(),
}));

const mockUseStore = useStore as Mock;

const mockForm = { store: {} };

describe("ApplicantNameDisplay", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when both firstName and lastName are undefined", () => {
    mockUseStore.mockReturnValue({});
    const { container } = render(
      <ApplicantNameDisplay form={mockForm} steps={[]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("returns null when both firstName and lastName are empty strings", () => {
    mockUseStore.mockReturnValue({
      "applicant-details_applicant-first-name": "",
      "applicant-details_applicant-last-name": "",
    });
    const { container } = render(
      <ApplicantNameDisplay form={mockForm} steps={[]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the applicant name block when firstName is set", () => {
    mockUseStore.mockReturnValue({
      "applicant-details_applicant-first-name": "Alice",
    });
    const { container } = render(
      <ApplicantNameDisplay form={mockForm} steps={[]} />,
    );
    expect(container.querySelector(".form-page__applicant")).toBeTruthy();
  });

  it("displays full name when both firstName and lastName are provided (applicant-details naming)", () => {
    mockUseStore.mockReturnValue({
      "applicant-details_applicant-first-name": "Alice",
      "applicant-details_applicant-last-name": "Smith",
    });
    render(<ApplicantNameDisplay form={mockForm} steps={[]} />);
    expect(screen.getByText(/Alice Smith/)).toBeInTheDocument();
  });

  it("resolves camelCase name fields and includes the middle/other name", () => {
    // Temp-teacher form: personal-data_firstName / otherNames / lastName.
    mockUseStore.mockReturnValue({
      "personal-data_firstName": "Jane",
      "personal-data_otherNames": "Marie",
      "personal-data_lastName": "Doe",
    });
    render(<ApplicantNameDisplay form={mockForm} steps={[]} />);
    expect(screen.getByText(/Jane Marie Doe/)).toBeInTheDocument();
  });

  it("resolves the `your-*` naming and includes the middle name", () => {
    // Food-business and restaurant licence recipes name the applicant's own
    // details `your-first-name` / `your-middle-name` / `your-last-name`.
    mockUseStore.mockReturnValue({
      "about-you_your-first-name": "Grace",
      "about-you_your-middle-name": "Adaeze",
      "about-you_your-last-name": "Belgrave",
    });
    render(<ApplicantNameDisplay form={mockForm} steps={[]} />);
    expect(screen.getByText(/Grace Adaeze Belgrave/)).toBeInTheDocument();
  });

  it("omits the middle name when absent", () => {
    mockUseStore.mockReturnValue({
      "personal-data_firstName": "Jane",
      "personal-data_lastName": "Doe",
    });
    const { container } = render(
      <ApplicantNameDisplay form={mockForm} steps={[]} />,
    );
    const applicantP = container.querySelector(
      ".form-page__applicant p:first-of-type",
    );
    expect(applicantP?.textContent).toMatch(/Applicant's name:\s+Jane Doe\s*$/);
  });

  it("displays firstName only (and no trailing lastName) when lastName is absent", () => {
    mockUseStore.mockReturnValue({
      "applicant-details_applicant-first-name": "Alice",
    });
    const { container } = render(
      <ApplicantNameDisplay form={mockForm} steps={[]} />,
    );
    // Inspect the actual rendered text directly rather than a /Alice/ regex
    // that would also match "Alice Smith". The Applicant paragraph must end
    // with the first name and contain no second word that could leak from
    // a stale lastName.
    const applicantP = container.querySelector(
      ".form-page__applicant p:first-of-type",
    );
    expect(applicantP?.textContent).toMatch(/Applicant's name:\s+Alice\s*$/);
  });

  it("displays the current date in the written format", () => {
    // Pin the clock to local noon so the rendered date is the same in every
    // timezone the suite runs in.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 22, 12));
    try {
      mockUseStore.mockReturnValue({
        "applicant-details_applicant-first-name": "Alice",
      });
      const { container } = render(
        <ApplicantNameDisplay form={mockForm} steps={[]} />,
      );
      const dateP = container.querySelector(
        ".form-page__applicant p:last-of-type",
      );
      expect(dateP?.textContent).toMatch(/Date:\s+May 22nd, 2026\s*$/);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("with a recipe's declarantName (cultural training routes)", () => {
    const field = (stepId: string, fieldId: string): ClientPrimitive => ({
      id: `${stepId}_${fieldId}`,
      fieldId,
      stepId,
      name: fieldId,
      label: fieldId,
      htmlType: "text",
      disabled: false,
      hidden: false,
      behaviours: [],
    });
    const nameFields = (stepId: string, prefix: string) =>
      ["first-name", "middle-names", "last-name"].map((part) =>
        field(stepId, `${prefix}-${part}`),
      );
    const onRoute = (value: string) => [
      {
        type: "stepConditionalOn" as const,
        targetStepId: "who-are-you-registering",
        targetFieldId: "who-are-you-registering",
        operator: "equal" as const,
        value,
      },
    ];
    const steps: ClientFormStep[] = [
      {
        stepId: "who-are-you-registering",
        title: "Who are you registering?",
        fields: [field("who-are-you-registering", "who-are-you-registering")],
      },
      {
        stepId: "guardian-details",
        title: "Your details",
        behaviours: onRoute("someone-else"),
        fields: nameFields("guardian-details", "guardian"),
      },
      {
        stepId: "applicant-details",
        title: "Your details",
        fields: nameFields("applicant-details", "applicant"),
      },
      {
        stepId: "parent-details",
        title: "Your parent or guardian",
        behaviours: onRoute("myself"),
        fields: nameFields("parent-details", "parent"),
      },
    ];
    const declarantName: DeclarantNameSource[] = [
      {
        stepId: "guardian-details",
        first: "guardian-first-name",
        middle: "guardian-middle-names",
        last: "guardian-last-name",
      },
      {
        stepId: "applicant-details",
        first: "applicant-first-name",
        middle: "applicant-middle-names",
        last: "applicant-last-name",
      },
    ];
    const guardian = {
      "guardian-details_guardian-first-name": "Maria",
      "guardian-details_guardian-middle-names": "Ann",
      "guardian-details_guardian-last-name": "Clarke",
    };
    const youngPerson = {
      "applicant-details_applicant-first-name": "Jaden",
      "applicant-details_applicant-middle-names": "Kofi",
      "applicant-details_applicant-last-name": "Clarke",
    };
    const parent = {
      "parent-details_parent-first-name": "Denise",
      "parent-details_parent-middle-names": "Joy",
      "parent-details_parent-last-name": "Clarke",
    };
    const nameShown = (
      values: Record<string, string>,
      labelProps: { declarantLabel?: string } = {
        declarantLabel: "Your name:",
      },
    ) => {
      mockUseStore.mockReturnValue(values);
      const { container } = render(
        <ApplicantNameDisplay
          form={mockForm}
          steps={steps}
          declarantName={declarantName}
          {...labelProps}
        />,
      );
      return container
        .querySelector(".form-page__applicant p:first-of-type")
        ?.textContent?.replace(/\s+/g, " ")
        .trim();
    };

    it("shows the guardian's name when they register someone else", () => {
      expect(
        nameShown({
          "who-are-you-registering_who-are-you-registering": "someone-else",
          ...guardian,
          ...youngPerson,
        }),
      ).toBe("Your name: Maria Ann Clarke");
    });

    it("shows a self-registrant's own full name, not their parent's middle names", () => {
      expect(
        nameShown({
          "who-are-you-registering_who-are-you-registering": "myself",
          ...youngPerson,
          ...parent,
        }),
      ).toBe("Your name: Jaden Kofi Clarke");
    });

    it("ignores guardian answers left behind after switching to registering themselves", () => {
      expect(
        nameShown({
          "who-are-you-registering_who-are-you-registering": "myself",
          ...guardian,
          ...youngPerson,
        }),
      ).toBe("Your name: Jaden Kofi Clarke");
    });

    it('keeps "Applicant\'s name:" when the step sets no label', () => {
      expect(
        nameShown(
          {
            "who-are-you-registering_who-are-you-registering": "myself",
            ...youngPerson,
          },
          {},
        ),
      ).toBe("Applicant's name: Jaden Kofi Clarke");
    });

    it("renders nothing when no source has a name yet", () => {
      expect(
        nameShown({
          "who-are-you-registering_who-are-you-registering": "someone-else",
        }),
      ).toBeUndefined();
    });
  });
});

describe("formatToday", () => {
  it.each([
    [1, "January 1st, 2026"],
    [2, "January 2nd, 2026"],
    [3, "January 3rd, 2026"],
    [4, "January 4th, 2026"],
    [11, "January 11th, 2026"],
    [12, "January 12th, 2026"],
    [13, "January 13th, 2026"],
    [21, "January 21st, 2026"],
    [22, "January 22nd, 2026"],
    [23, "January 23rd, 2026"],
    [31, "January 31st, 2026"],
  ])("writes day %i as %s", (day, expected) => {
    expect(formatToday(new Date(2026, 0, day, 12))).toBe(expected);
  });

  describe("uses the local date, not UTC", () => {
    const originalTz = process.env.TZ;
    afterEach(() => {
      process.env.TZ = originalTz;
    });

    it("just after midnight, when UTC is still on the day before", () => {
      process.env.TZ = "Asia/Tokyo";
      // 00:05 on December 11th in Tokyo is 15:05 on December 10th in UTC.
      expect(formatToday(new Date(Date.UTC(2026, 11, 10, 15, 5)))).toBe(
        "December 11th, 2026",
      );
    });

    it("late in the evening in Barbados, when UTC is on the next day", () => {
      process.env.TZ = "America/Barbados";
      // 23:30 on December 11th in Barbados is 03:30 on December 12th in UTC.
      expect(formatToday(new Date(Date.UTC(2026, 11, 12, 3, 30)))).toBe(
        "December 11th, 2026",
      );
    });
  });
});
