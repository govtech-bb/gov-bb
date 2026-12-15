import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import type { v2 } from "@govtech-bb/form-types";
import { buildFormV2, type FormMetaV2 } from "@forms/lib";
import { QuestionPageV2 } from "./question-page";
import { useLogicV2 } from "./use-logic";

vi.mock("../../lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/form-category", () => ({
  formCategory: vi.fn(() => "test-category"),
}));

import { trackEvent } from "../../lib/analytics";

const required = (message: string) => ({ value: true, message });

const paragraph = (id: string, content: string) => ({
  type: "content",
  id,
  kind: "paragraph",
  content,
});

const yesNo = [
  { id: "yes", label: "Yes", value: "yes" },
  { id: "no", label: "No", value: "no" },
];

// One page holding every kind, a page with its own button labels, one with
// none, then the review page (#4242), which this component does not draw.
const served = {
  id: "demo",
  title: "Demo form",
  timeZone: "America/Barbados",
  steps: [
    {
      id: "about-you",
      role: "questions",
      title: "About you",
      description: "Tell us about yourself.",
      elements: [
        paragraph("intro-1", "Before you start."),
        paragraph("intro-2", "It takes 5 minutes."),
        {
          type: "question",
          id: "q-first-name",
          key: "firstName",
          label: "First name",
          kind: "text",
          required: required("Enter your first name"),
        },
        {
          type: "question",
          id: "q-age",
          key: "age",
          label: "Age",
          kind: "number",
          required: required("Enter your age"),
          validation: [
            {
              id: "at-least-18",
              type: "minimum",
              value: 18,
              message: "You must be 18 or over",
            },
          ],
        },
        { type: "question", id: "notes", label: "Notes", kind: "long-text" },
        { type: "question", id: "email", label: "Email", kind: "email" },
        { type: "question", id: "phone", label: "Phone", kind: "phone" },
        { type: "question", id: "birth", label: "Date of birth", kind: "date" },
        { type: "question", id: "arrive", label: "Arrival", kind: "time" },
        { type: "question", id: "upload", label: "Upload", kind: "file" },
        {
          type: "question",
          id: "hours",
          label: "Opening hours",
          kind: "opening-hours",
        },
        {
          type: "question",
          id: "address",
          label: "Address",
          kind: "address-lookup",
        },
        {
          type: "question",
          id: "more",
          label: "More details",
          kind: "boolean",
          config: { presentation: "disclosure" },
        },
        paragraph("between", "Now some choices."),
        {
          type: "question",
          id: "pet",
          label: "Do you have a pet?",
          kind: "choice",
          options: yesNo,
          config: { selection: "single", presentation: "radio" },
        },
        {
          type: "question",
          id: "parish",
          label: "Parish",
          kind: "choice",
          options: [
            { id: "x", label: "Christ Church", value: "christ-church" },
            { id: "y", label: "St Michael", value: "st-michael" },
          ],
          config: { selection: "single", presentation: "dropdown" },
        },
        {
          type: "question",
          id: "colours",
          label: "Colours",
          kind: "choice",
          options: [
            { id: "r", label: "Red", value: "red" },
            { id: "b", label: "Blue", value: "blue" },
          ],
          config: { selection: "multiple", presentation: "checkboxes" },
        },
        {
          type: "question",
          id: "risks",
          label: "Risks",
          kind: "choice",
          options: [
            { id: "fire", label: "Fire", value: "fire" },
            { id: "flood", label: "Flood", value: "flood" },
          ],
          config: {
            selection: "multiple",
            presentation: "accordion",
            groups: [
              { id: "g1", label: "Hot", optionIds: ["fire"] },
              {
                id: "g2",
                label: "Wet",
                higherRisk: true,
                optionIds: ["flood"],
              },
            ],
          },
        },
        {
          type: "question",
          id: "agree",
          label: "Agreement",
          kind: "choice",
          options: [{ id: "yes", label: "I agree", value: "yes" }],
          config: { selection: "single", presentation: "checkboxes" },
        },
        { type: "question", id: "coords", label: "Coords", kind: "hidden" },
      ],
    },
    {
      id: "contact",
      role: "questions",
      title: "Contact",
      navigation: { nextLabel: "Next", backLabel: "Back" },
      elements: [{ type: "question", id: "town", label: "Town", kind: "text" }],
    },
    {
      id: "extra",
      role: "questions",
      title: "Extra",
      elements: [
        { type: "question", id: "more-text", label: "More", kind: "text" },
      ],
    },
    {
      id: "check-your-answers",
      role: "review",
      title: "Check your answers",
      elements: [],
    },
  ],
} as unknown as v2.ServedForm;

const meta: FormMetaV2 = buildFormV2(served);

// A form of one questions page, then the review page.
const page = (id: string, elements: object[], extra: object = {}) =>
  ({
    ...served,
    steps: [
      { id, role: "questions", title: "A page", elements, ...extra },
      served.steps.at(-1),
    ],
  }) as unknown as v2.ServedForm;

const navigateToStep = vi.fn();
const completeAndContinue = vi.fn();

// The last form Page made, so a test can change an answer after mount.
let formApi: { setFieldValue: (name: string, value: unknown) => void };

function Page({
  formMeta = meta,
  pageIndex = 0,
  values = {},
}: {
  formMeta?: FormMetaV2;
  pageIndex?: number;
  values?: Record<string, unknown>;
}) {
  const form = useForm({
    defaultValues: { ...formMeta.defaultValues, ...values },
    validationLogic: revalidateLogic({
      mode: "submit",
      modeAfterSubmission: "change",
    }),
  });
  formApi = form;
  const { logic, getLogic, today } = useLogicV2(form, formMeta);
  return (
    <QuestionPageV2
      form={form}
      formMeta={formMeta}
      logic={logic}
      getLogic={getLogic}
      today={today}
      pageIndex={pageIndex}
      navigateToStep={navigateToStep}
      completeAndContinue={completeAndContinue}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

describe("QuestionPageV2", () => {
  it("shows the form, the page title and its description", () => {
    render(<Page />);
    expect(
      screen.getByRole("heading", { level: 1, name: "About you" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Demo form")).toBeInTheDocument();
    expect(screen.getByText("Tell us about yourself.")).toBeInTheDocument();
  });

  it("draws consecutive content blocks in one wrapper, in page order", () => {
    const { container } = render(<Page />);
    const runs = container.querySelectorAll(".govbb-content-text");
    expect(runs).toHaveLength(2);
    expect(runs[0]).toHaveTextContent("Before you start.It takes 5 minutes.");
    expect(runs[1]).toHaveTextContent("Now some choices.");
    // The second run sits between the disclosure and the radios.
    const radios = screen.getByRole("group", { name: /Do you have a pet/ });
    expect(
      runs[1].compareDocumentPosition(radios) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("draws every kind of question under its state key", () => {
    const { container } = render(<Page />);
    expect(screen.getByLabelText(/First name/)).toHaveAttribute(
      "id",
      "about-you_firstName",
    );
    for (const [key, tag] of [
      ["age", "INPUT"],
      ["notes", "TEXTAREA"],
      ["email", "INPUT"],
      ["phone", "INPUT"],
      ["arrive", "INPUT"],
    ]) {
      expect(container.querySelector(`#about-you_${key}`)?.tagName).toBe(tag);
    }
    expect(screen.getByText("Date of birth")).toBeInTheDocument();
    expect(screen.getByText("Upload")).toBeInTheDocument();
    expect(screen.getByText("Opening hours")).toBeInTheDocument();
    expect(screen.getByText("Address")).toBeInTheDocument();
    expect(screen.getByText("More details")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Yes" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Parish/ })).toHaveTextContent(
      "St Michael",
    );
    expect(screen.getByRole("checkbox", { name: "Blue" })).toBeInTheDocument();
    const hidden = container.querySelector("#about-you_coords");
    expect(hidden).toHaveAttribute("type", "hidden");
  });

  it("marks a question optional only when it is not required", () => {
    render(<Page />);
    expect(screen.getByLabelText(/First name/)).not.toHaveAccessibleName(
      /optional/,
    );
    expect(screen.getByLabelText(/Notes/)).toHaveAccessibleName(/\(optional\)/);
  });

  it("shows the definition's messages in the summary and on the field", async () => {
    render(<Page values={{ "about-you_age": "12" }} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    const summary = await screen.findByRole("alert");
    expect(
      within(summary).getByRole("link", { name: "Enter your first name" }),
    ).toHaveAttribute("href", "#about-you_firstName");
    expect(
      within(summary).getByRole("link", { name: "You must be 18 or over" }),
    ).toHaveAttribute("href", "#about-you_age");
    expect(screen.getAllByText("Enter your first name")).toHaveLength(2);
  });

  it("sends form-validation-error naming each failed key and rule type", async () => {
    render(<Page values={{ "about-you_age": "12" }} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith("form-validation-error", {
        form: "demo",
        category: "test-category",
        step: "about-you",
        errorCount: 2,
        fieldErrors: "firstName:required;age:minimum",
      }),
    );
    expect(window.scrollTo).toHaveBeenCalledWith({
      top: 0,
      behavior: "smooth",
    });
    expect(completeAndContinue).not.toHaveBeenCalled();
  });

  it("completes the page through the step guard when every answer passes", async () => {
    render(
      <Page values={{ "about-you_firstName": "Ada", "about-you_age": "30" }} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(completeAndContinue).toHaveBeenCalledWith("about-you"),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(trackEvent).not.toHaveBeenCalledWith(
      "form-validation-error",
      expect.anything(),
    );
  });

  it("has no Previous on the first page", () => {
    render(<Page />);
    expect(
      screen.queryByRole("button", { name: "Previous" }),
    ).not.toBeInTheDocument();
  });

  it("goes back to the page before, as v1 does", async () => {
    render(<Page pageIndex={1} />);
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(navigateToStep).toHaveBeenCalledWith("about-you");
    expect(trackEvent).toHaveBeenCalledWith("form-step-back", {
      form: "demo",
      category: "test-category",
      step: "contact",
    });
  });

  it("uses the page's navigation labels", () => {
    render(<Page pageIndex={1} />);
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Continue" }),
    ).not.toBeInTheDocument();
  });

  it("reads Continue and Previous on a page with no labels", () => {
    render(<Page pageIndex={2} />);
    expect(
      screen.getByRole("button", { name: "Continue" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Previous" }),
    ).toBeInTheDocument();
  });

  it("has no axe-detectable accessibility violations, errors showing", async () => {
    const { container } = render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("alert");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("judges a rule's bound against the answers as they are on Continue", async () => {
    const dates = buildFormV2(
      page("dates", [
        { type: "question", id: "start", label: "Start", kind: "date" },
        {
          type: "question",
          id: "end",
          label: "End",
          kind: "date",
          validation: [
            {
              id: "after-start",
              type: "dateAfter",
              value: { answer: "start" },
              message: "End must be after the start",
            },
          ],
        },
      ]),
    );
    render(
      <Page
        formMeta={dates}
        values={{ dates_end: { day: "9", month: "5", year: "2026" } }}
      />,
    );
    act(() =>
      formApi.setFieldValue("dates_start", {
        day: "10",
        month: "5",
        year: "2026",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findAllByText("End must be after the start"),
    ).toHaveLength(2);
    expect(completeAndContinue).not.toHaveBeenCalled();
  });

  it.each([
    ["numbers", 1, 2],
    ["booleans", true, false],
  ])("passes Continue on a radio whose values are %s", async (_, a, b) => {
    const typed = buildFormV2(
      page("typed", [
        {
          type: "question",
          id: "pick",
          label: "Pick one",
          kind: "choice",
          required: required("Pick one"),
          options: [
            { id: "a", label: "First", value: a },
            { id: "b", label: "Second", value: b },
          ],
          config: { selection: "single", presentation: "radio" },
        },
      ]),
    );
    render(<Page formMeta={typed} />);
    await userEvent.click(screen.getByRole("radio", { name: "First" }));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(completeAndContinue).toHaveBeenCalledWith("typed"),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("draws a page with no questions with v1's content-step heading, no h1 of its own", () => {
    const intro = buildFormV2(
      page(
        "intro",
        [
          {
            type: "content",
            id: "welcome",
            kind: "heading",
            content: "Welcome to camp",
            config: { level: 1 },
          },
          paragraph("about", "Read this first."),
        ],
        { title: "Welcome to camp", description: "Science camp 2026" },
      ),
    );
    const { container } = render(<Page formMeta={intro} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      container.querySelector(".govbb-service-heading__service"),
    ).toHaveTextContent("Demo form");
    expect(
      container.querySelector(".govbb-service-heading__description"),
    ).toHaveTextContent("Science camp 2026");
  });
});

describe("QuestionPageV2 validators and logic", () => {
  const bounded = buildFormV2({
    id: "bounded",
    title: "Bounded",
    timeZone: "America/Barbados",
    steps: [
      {
        id: "p1",
        role: "questions",
        title: "One",
        elements: [
          { type: "question", id: "gate", label: "Gate", kind: "text" },
          {
            type: "question",
            id: "limit",
            label: "Limit",
            kind: "number",
            validation: [
              {
                id: "maximum",
                type: "maximum",
                value: { value: "cap" },
                message: "Over the cap",
              },
            ],
          },
        ],
      },
    ],
    calculated: [{ id: "cap", valueType: "number", expression: 100 }],
    logic: [
      {
        id: "tight",
        when: { op: "eq", left: { answer: "gate" }, right: "yes" },
        actions: [{ type: "setValue", target: "cap", value: 5 }],
      },
    ],
  } as unknown as v2.ServedForm);

  it("judges a field on the logic of the answers just set, before any re-render", async () => {
    render(<Page formMeta={bounded} />);
    let errors: unknown[] = [];
    await act(async () => {
      formApi.setFieldValue("p1_gate", "yes");
      formApi.setFieldValue("p1_limit", "50");
      errors = await (
        formApi as unknown as {
          validateField: (name: string, cause: string) => Promise<unknown[]>;
        }
      ).validateField("p1_limit", "submit");
    });
    expect(errors).toEqual(["Over the cap"]);
  });
});

describe("QuestionPageV2 applies the logic result (#4238)", () => {
  // Each rule fires on one answer to `gate`.
  const when = (answer: string) => ({
    op: "eq",
    left: { answer: "gate" },
    right: answer,
  });
  const logical = buildFormV2({
    id: "logical",
    title: "Logical",
    timeZone: "America/Barbados",
    steps: [
      {
        id: "p1",
        role: "questions",
        title: "First page",
        elements: [
          { type: "question", id: "gate", label: "Gate", kind: "text" },
          {
            type: "question",
            id: "extra",
            label: "Extra",
            kind: "text",
            visible: false,
            required: required("Enter extra"),
          },
          {
            type: "question",
            id: "fruit",
            label: "Fruit",
            kind: "choice",
            options: [
              { id: "a", label: "Apple", value: "apple" },
              { id: "b", label: "Banana", value: "banana", visible: false },
            ],
            config: { selection: "single", presentation: "radio" },
          },
          {
            type: "question",
            id: "name",
            label: "Your Name",
            kind: "text",
            hint: "Your full name",
            required: { value: false, message: "Enter your name" },
          },
          {
            type: "question",
            id: "town",
            label: "Town",
            kind: "text",
            hint: "Where you live",
          },
          {
            type: "question",
            id: "colour",
            label: "Colour",
            kind: "text",
          },
          {
            type: "question",
            id: "code",
            label: "Code",
            kind: "text",
            validation: [
              {
                id: "short",
                type: "maxLength",
                value: 2,
                message: "Code is too long",
              },
            ],
          },
          { ...paragraph("note", "A note."), visible: false },
          {
            type: "content",
            id: "things",
            kind: "list",
            content: "",
            config: {
              items: [
                { id: "one", content: "One" },
                { id: "two", content: "Two", visible: false },
              ],
            },
          },
        ],
      },
      { id: "p2", role: "questions", title: "Second", elements: [] },
    ],
    logic: [
      {
        id: "show-all",
        when: when("show"),
        actions: [
          {
            type: "setVisible",
            targets: [
              "extra",
              { question: "fruit", option: "b" },
              "note",
              { list: "things", item: "two" },
            ],
            value: true,
          },
        ],
      },
      {
        id: "hide-all",
        when: when("hide"),
        actions: [
          {
            type: "setVisible",
            targets: [
              "name",
              { question: "town", part: "label" },
              { question: "town", part: "hint" },
              { question: "colour", part: "input" },
            ],
            value: false,
          },
        ],
      },
      {
        id: "must",
        when: when("must"),
        actions: [{ type: "setRequired", target: "name", value: true }],
      },
      {
        id: "reword",
        when: when("reword"),
        actions: [
          { type: "setLabel", target: "name", value: "Full legal name" },
          { type: "setHint", target: "name", value: "As on your passport" },
          { type: "setTitle", target: "p1", value: "Your details" },
        ],
      },
      {
        id: "bad",
        when: when("bad"),
        actions: [
          { type: "error", target: "code", message: "Code does not match" },
          { type: "error", target: "p1", message: "This page is wrong" },
        ],
      },
      {
        id: "stop",
        when: when("stop"),
        actions: [{ type: "setCompletionEnabled", target: "p1", value: false }],
      },
    ],
  } as unknown as v2.ServedForm);

  const answer = (gate: string) =>
    act(() => formApi.setFieldValue("p1_gate", gate));
  const proceed = () =>
    userEvent.click(screen.getByRole("button", { name: "Continue" }));

  it("hides what the rules leave hidden, and shows it when they show it", () => {
    render(<Page formMeta={logical} />);
    expect(screen.queryByLabelText(/Extra/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Banana" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("A note.")).not.toBeInTheDocument();
    expect(screen.queryByText("Two")).not.toBeInTheDocument();
    answer("show");
    expect(screen.getByLabelText(/Extra/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Banana" })).toBeInTheDocument();
    expect(screen.getByText("A note.")).toBeInTheDocument();
    expect(screen.getByText("Two")).toBeInTheDocument();
  });

  it("hides a question, its label part, its hint part and its input part", () => {
    const { container } = render(<Page formMeta={logical} />);
    expect(screen.getByText("Your full name")).toBeInTheDocument();
    expect(screen.getByText("Where you live")).toBeInTheDocument();
    answer("hide");
    expect(screen.queryByLabelText(/Your name/)).not.toBeInTheDocument();
    expect(screen.queryByText("Your full name")).not.toBeInTheDocument();
    // A hidden label keeps the input's name, as v1's hideLabel.
    expect(screen.getByLabelText(/Town/)).toBeInTheDocument();
    expect(container.querySelector('label[for="p1_town"]')).toHaveClass(
      "govbb-visually-hidden",
    );
    expect(screen.queryByText("Where you live")).not.toBeInTheDocument();
    expect(container.querySelector("#p1_colour")).toBeNull();
  });

  it("has no axe-detectable violations with a part logic hides", async () => {
    const { container } = render(<Page formMeta={logical} />);
    answer("hide");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("requires what setRequired requires, keeping the authored (optional)", async () => {
    render(<Page formMeta={logical} />);
    answer("must");
    expect(screen.getByLabelText(/Your Name/)).toHaveAccessibleName(
      /\(optional\)/,
    );
    expect(screen.getByLabelText(/Your Name/)).not.toHaveAttribute(
      "aria-required",
    );
    await proceed();
    const summary = await screen.findByRole("alert");
    expect(
      within(summary).getByRole("link", { name: "Enter your name" }),
    ).toHaveAttribute("href", "#p1_name");
    expect(completeAndContinue).not.toHaveBeenCalled();
  });

  it("neither judges nor counts a question logic hides", async () => {
    render(<Page formMeta={logical} />);
    await proceed();
    await waitFor(() => expect(completeAndContinue).toHaveBeenCalledWith("p1"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("judges a question logic shows", async () => {
    render(<Page formMeta={logical} />);
    answer("show");
    await proceed();
    const summary = await screen.findByRole("alert");
    expect(
      within(summary).getByRole("link", { name: "Enter extra" }),
    ).toBeInTheDocument();
    expect(completeAndContinue).not.toHaveBeenCalled();
  });

  it("drops a question's message from the summary once logic hides it", async () => {
    render(<Page formMeta={logical} />);
    answer("show");
    await proceed();
    const summary = await screen.findByRole("alert");
    expect(
      within(summary).getByRole("link", { name: "Enter extra" }),
    ).toBeInTheDocument();
    answer("");
    expect(screen.queryByRole("link", { name: "Enter extra" })).toBeNull();
  });

  it("leaves out of the summary an error on a question logic hides, whatever set it", () => {
    render(<Page formMeta={logical} />);
    // TanStack resets a field's meta as it unmounts, so only an error set
    // while it is hidden, as the API's 422 will set one (#4243), stays.
    act(() =>
      (
        formApi as unknown as {
          setFieldMeta: (
            name: string,
            update: (prev: object) => object,
          ) => void;
        }
      ).setFieldMeta("p1_extra", (prev) => ({
        ...prev,
        errorMap: { onServer: "The server refused extra" },
      })),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the label, hint and title the rules set", () => {
    render(<Page formMeta={logical} />);
    answer("reword");
    expect(
      screen.getByRole("heading", { level: 1, name: "Your details" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Full legal name/)).toBeInTheDocument();
    expect(screen.getByText("As on your passport")).toBeInTheDocument();
    expect(screen.queryByText("Your full name")).not.toBeInTheDocument();
  });

  it("keeps the input's name from the label as authored when setLabel rewords it", () => {
    render(<Page formMeta={logical} />);
    expect(screen.getByLabelText(/Your Name/)).toHaveAttribute(
      "name",
      "Your name",
    );
    answer("reword");
    expect(screen.getByLabelText(/Full legal name/)).toHaveAttribute(
      "name",
      "Your name",
    );
  });

  it("fails Continue on logic's messages: a question's after its own, and the page's", async () => {
    render(<Page formMeta={logical} values={{ p1_code: "abc" }} />);
    answer("bad");
    await proceed();
    const summary = await screen.findByRole("alert");
    expect(
      within(summary).getByRole("link", {
        name: "Code is too long and Code does not match",
      }),
    ).toHaveAttribute("href", "#p1_code");
    expect(
      within(summary).getByRole("link", { name: "This page is wrong" }),
    ).toHaveAttribute("href", "#p1");
    // On the field, its first message, as v1 shows one.
    expect(screen.getAllByText("Code is too long")).toHaveLength(1);
    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith("form-validation-error", {
        form: "logical",
        category: "test-category",
        step: "p1",
        errorCount: 2,
        fieldErrors: "code:maxLength|logic;_step:logic",
      }),
    );
    expect(completeAndContinue).not.toHaveBeenCalled();
  });

  it("stops Continue on a page's logic message alone", async () => {
    const pageOnly = buildFormV2({
      id: "logical",
      title: "Logical",
      timeZone: "America/Barbados",
      steps: [
        {
          id: "p1",
          role: "questions",
          title: "First page",
          elements: [
            { type: "question", id: "gate", label: "Gate", kind: "text" },
          ],
        },
        { id: "p2", role: "questions", title: "Second", elements: [] },
      ],
      logic: [
        {
          id: "bad",
          when: when("bad"),
          actions: [
            { type: "error", target: "p1", message: "This page is wrong" },
          ],
        },
      ],
    } as unknown as v2.ServedForm);
    render(<Page formMeta={pageOnly} />);
    answer("bad");
    await proceed();
    const summary = await screen.findByRole("alert");
    expect(
      within(summary).getByRole("link", { name: "This page is wrong" }),
    ).toHaveAttribute("href", "#p1");
    expect(completeAndContinue).not.toHaveBeenCalled();
  });

  it("shows a question's logic message on the field when its own rules pass", async () => {
    render(<Page formMeta={logical} values={{ p1_code: "ab" }} />);
    answer("bad");
    await proceed();
    await screen.findByRole("alert");
    expect(screen.getAllByText("Code does not match")).toHaveLength(2);
  });

  it("stays on the page when logic turns Continue off", async () => {
    render(<Page formMeta={logical} />);
    answer("stop");
    await proceed();
    // Give Continue's validation time to settle.
    await act(async () => {});
    expect(completeAndContinue).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).not.toBeDisabled();
  });

  it("goes back to the page before that logic shows", async () => {
    const skipping = buildFormV2({
      ...served,
      steps: [
        { id: "p1", role: "questions", title: "One", elements: [] },
        {
          id: "p2",
          role: "questions",
          title: "Two",
          visible: false,
          elements: [],
        },
        { id: "p3", role: "questions", title: "Three", elements: [] },
      ],
    } as unknown as v2.ServedForm);
    render(<Page formMeta={skipping} pageIndex={2} />);
    await userEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(navigateToStep).toHaveBeenCalledWith("p1");
  });

  it("judges `today` as logic does: the day the page mounted", async () => {
    // 23:59 on 10 March in Barbados (UTC-4), then the next day.
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.UTC(2026, 2, 11, 3, 59));
    const dated = buildFormV2(
      page("dated", [
        {
          type: "question",
          id: "when",
          label: "When",
          kind: "date",
          validation: [
            {
              id: "not-future",
              type: "dateBefore",
              value: { context: "today" },
              message: "Must be today or earlier",
            },
          ],
        },
      ]),
    );
    render(<Page formMeta={dated} />);
    now.mockReturnValue(Date.UTC(2026, 2, 11, 12));
    let errors: unknown[] = [];
    await act(async () => {
      formApi.setFieldValue("dated_when", {
        day: "11",
        month: "3",
        year: "2026",
      });
      errors = await (
        formApi as unknown as {
          validateField: (name: string, cause: string) => Promise<unknown[]>;
        }
      ).validateField("dated_when", "submit");
    });
    now.mockRestore();
    expect(errors).toEqual(["Must be today or earlier"]);
  });
});
