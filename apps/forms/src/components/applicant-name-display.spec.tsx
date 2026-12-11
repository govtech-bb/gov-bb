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
 * - Displays the current date formatted DD/MM/YYYY
 * - With a recipe's declarantName, shows the first visible source's name
 * - Labels the name with the step's declarantLabel, else "Applicant's name:"
 */

import { render, screen } from "@testing-library/react";
import { useStore } from "@tanstack/react-form";
import type { DeclarantNameSource } from "@govtech-bb/form-types";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import ApplicantNameDisplay from "./applicant-name-display";

vi.mock("@tanstack/react-form", () => ({
  useStore: vi.fn(),
}));

const mockUseStore = useStore as Mock;

const mockForm = { store: {} };

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

  it("displays the current date formatted DD/MM/YYYY", () => {
    // Pin the clock so the date computed inside the component matches the
    // one computed in the test — otherwise the test is flaky at midnight.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-22T12:00:00Z"));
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
      // Compute the expected date with the same local-date methods the
      // component uses, so the assertion is timezone-robust (the component
      // formats DD/MM/YYYY from the local date, not UTC).
      const now = new Date();
      const expected = [
        String(now.getDate()).padStart(2, "0"),
        String(now.getMonth() + 1).padStart(2, "0"),
        now.getFullYear(),
      ].join("/");
      expect(dateP?.textContent).toMatch(
        new RegExp(`Date:\\s+${escapeRegExp(expected)}\\s*$`),
      );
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
