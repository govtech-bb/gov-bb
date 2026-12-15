import { act, render, screen } from "@testing-library/react";
import { useForm, type AnyFormApi } from "@tanstack/react-form";
import { Missing, type LogicResult } from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { buildFormV2, type FormMetaV2 } from "@forms/lib";
import { answerContextV2 } from "./question-view";
import { useLogicV2 } from "./use-logic";

vi.mock("@govtech-bb/form-runtime", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@govtech-bb/form-runtime")>();
  return { ...actual, evaluateLogic: vi.fn(actual.evaluateLogic) };
});

import { evaluateLogic } from "@govtech-bb/form-runtime";

const text = (id: string, extra: object = {}) => ({
  type: "question",
  id,
  label: id,
  kind: "text",
  ...extra,
});

const served = {
  id: "demo",
  title: "Demo",
  timeZone: "America/Barbados",
  steps: [
    {
      id: "p1",
      role: "questions",
      title: "One",
      elements: [
        text("gate"),
        text("extra"),
        { ...text("limit"), kind: "number" },
      ],
    },
  ],
  calculated: [{ id: "cap", valueType: "number", expression: 5 }],
  logic: [
    {
      id: "hide-extra",
      when: { op: "eq", left: { answer: "gate" }, right: "no" },
      actions: [{ type: "setVisible", targets: ["extra"], value: false }],
    },
  ],
} as unknown as v2.ServedForm;

const meta = buildFormV2(served);

let formApi: AnyFormApi;
let seen: LogicResult[] = [];
let getters: (() => LogicResult)[] = [];

function Reader({ logic, id }: { logic: LogicResult; id: string }) {
  return <p data-testid={id}>{String(logic.visible.extra)}</p>;
}

function Harness({ formMeta = meta }: { formMeta?: FormMetaV2 }) {
  const form = useForm({ defaultValues: { p1_gate: "yes", p1_extra: "x" } });
  formApi = form;
  const { logic, getLogic } = useLogicV2(form, formMeta);
  seen.push(logic);
  getters.push(getLogic);
  return (
    <>
      <Reader logic={logic} id="one" />
      <Reader logic={logic} id="two" />
    </>
  );
}

beforeEach(() => {
  vi.mocked(evaluateLogic).mockClear();
  seen = [];
  getters = [];
});

describe("useLogicV2", () => {
  it("evaluates once per change, not once per reader", () => {
    render(<Harness />);
    expect(evaluateLogic).toHaveBeenCalledTimes(1);
    act(() => formApi.setFieldValue("p1_gate", "no"));
    expect(evaluateLogic).toHaveBeenCalledTimes(2);
  });

  it("shares one evaluation between a render and a validator after a change", () => {
    render(<Harness />);
    act(() => {
      formApi.setFieldValue("p1_gate", "no");
      // A validator asks inside the change, before the re-render.
      expect((getters.at(-1) as () => LogicResult)().visible.extra).toBe(false);
    });
    expect(screen.getByTestId("one").textContent).toBe("false");
    (getters.at(-1) as () => LogicResult)();
    expect(evaluateLogic).toHaveBeenCalledTimes(2);
  });

  it("lets a setVisible rule flip visibility", () => {
    render(<Harness />);
    expect(screen.getByTestId("one").textContent).toBe("true");
    act(() => formApi.setFieldValue("p1_gate", "no"));
    expect(screen.getByTestId("one").textContent).toBe("false");
    expect(screen.getByTestId("two").textContent).toBe("false");
  });

  it("pins today once for the mount", () => {
    render(<Harness />);
    act(() => formApi.setFieldValue("p1_gate", "no"));
    const [first, second] = vi.mocked(evaluateLogic).mock.calls;
    expect(first[2]).toEqual({
      today: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
    });
    expect(second[2]).toEqual(first[2]);
  });

  it("returns the today it judges logic on", () => {
    let today = "";
    function Today() {
      const form = useForm({ defaultValues: meta.defaultValues });
      today = useLogicV2(form, meta).today;
      return null;
    }
    render(<Today />);
    expect(vi.mocked(evaluateLogic).mock.lastCall?.[2]).toEqual({ today });
  });

  it("reads a hidden question's answer as Missing in the context", () => {
    render(<Harness />);
    const shown = answerContextV2(meta, seen.at(-1) as LogicResult);
    expect(shown.answer("extra")).toBe("x");
    act(() => formApi.setFieldValue("p1_gate", "no"));
    const hidden = answerContextV2(meta, seen.at(-1) as LogicResult);
    expect(hidden.answer("extra")).toBe(Missing);
  });

  it("reads a calculated value through value(id)", () => {
    render(<Harness />);
    const context = answerContextV2(meta, seen.at(-1) as LogicResult);
    expect(context.value("cap")).toBe(5);
  });
});
