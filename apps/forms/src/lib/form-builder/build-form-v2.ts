// Responsible for turning a served v2 form into the FormMeta the browser runs
// it from (#4236), beside v1's buildForm.

import { v2 } from "@govtech-bb/form-types";
import { dayIn, type PlacedPage } from "@govtech-bb/form-runtime";
import { v4 as uuidv4 } from "uuid";
import { getFullFieldId } from "./field-mapper";
import { getRepeatStepId } from "./helpers/repeatable-helper";

/*
 * Browser state keeps v1's keys, so a converted form keeps its URLs, DOM ids,
 * saved progress and smoke selectors: `${pageId}_${key}`, and
 * `${pageId}~N_${key}` for entry N + 1 of a repeating page. Values stay in
 * their input shapes: a date's `{ day, month, year }` text, a number as typed.
 * Typed answers are made at submit (#4243).
 *
 * The FormMeta is never changed once built: a repeating page's entries live
 * in the answer state's keys, not on it, so nothing done on one FormMeta can
 * reach the next one the loader builds.
 */

/** A question, with the key its browser state is under. */
export type QuestionModel = {
  question: v2.Question;
  /** The key it is submitted under: its key, else its id. */
  key: string;
  /** `${pageId}_${key}`: its field name, session storage key and DOM id. */
  name: string;
  /**
   * False for a `hidden` question, which has no UI. form-runtime's logic
   * counts it as visible (#84), so the renderer must check this as well.
   */
  drawn: boolean;
};

/** A page, its component refs placed, with its questions in order. */
export type PageModel = PlacedPage & { questions: QuestionModel[] };

export type FormMetaV2 = {
  schemaVersion: 2;
  formId: string;
  formTitle: string;
  /** The served form but its pages: settings, logic, calculated values. */
  form: Omit<v2.ServedForm, "steps">;
  pages: PageModel[];
  /** Each question's `default`, in its input shape, by state key. */
  defaultValues: Record<string, unknown>;
  idempotencyKey: string;
};

// Every kind the forms app can hold an answer for. A kind missing here fails
// the type check; one the contract adds later fails the build below.
const KINDS: Record<v2.Question["kind"], true> = {
  text: true,
  "long-text": true,
  email: true,
  phone: true,
  number: true,
  date: true,
  time: true,
  file: true,
  "opening-hours": true,
  "address-lookup": true,
  boolean: true,
  choice: true,
  hidden: true,
};

/** The key of entry `index` (0 is the first) of a page's question. */
export const stateKey = (pageId: string, key: string, index = 0): string =>
  getFullFieldId(index === 0 ? pageId : getRepeatStepId(pageId, index), key);

const dateParts = (iso: string) => {
  const [year, month, day] = iso.split("-");
  return { day, month, year };
};

// A question's default in its input shape, or undefined with none.
const inputDefault = (
  question: v2.Question,
  timeZone: string,
  now: number,
): unknown => {
  switch (question.kind) {
    case "number":
      return question.default === undefined
        ? undefined
        : String(question.default);
    case "date":
      return question.default === undefined
        ? undefined
        : dateParts(
            typeof question.default === "string"
              ? question.default
              : dayIn(timeZone, now),
          );
    case "text":
    case "long-text":
    case "email":
    case "phone":
    case "boolean":
      return question.default;
    default:
      return undefined;
  }
};

/**
 * Build the v2 FormMeta from a served form. Pure but for the idempotency key
 * and `now`, which `{ context: "today" }` reads in the form's time zone.
 * Throws on a component ref (the API places them before serving) or a kind
 * this app doesn't know, so the error page shows instead of a half form.
 */
export const buildFormV2 = (
  served: v2.ServedForm,
  now: number = Date.now(),
): FormMetaV2 => {
  const { steps, ...form } = served;
  const defaultValues: Record<string, unknown> = {};

  const pages = steps.map((page): PageModel => {
    const questions = page.elements.flatMap((element): QuestionModel[] => {
      if (element.type !== "question") return [];
      if ("ref" in element) {
        throw new Error(
          `Page "${page.id}" holds the unplaced component "${element.ref}"`,
        );
      }
      if (!Object.hasOwn(KINDS, element.kind)) {
        throw new Error(
          `Question "${element.id}" on page "${page.id}" is of kind "${element.kind}", which this form can't show`,
        );
      }
      const key = v2.effectiveKey(element);
      const name = stateKey(page.id, key);
      const value = inputDefault(element, served.timeZone, now);
      if (value !== undefined) {
        defaultValues[name] =
          element.kind !== "hidden" && element.repeat
            ? Array.from({ length: element.repeat.min }, () => value)
            : value;
      }
      return [
        { question: element, key, name, drawn: element.kind !== "hidden" },
      ];
    });
    // Refs are refused above, so every element is placed.
    return { ...(page as PlacedPage), questions };
  });

  return {
    schemaVersion: 2,
    formId: served.id,
    formTitle: served.title,
    form,
    pages,
    defaultValues,
    idempotencyKey: uuidv4(),
  };
};

/**
 * A choice's answer as its options' typed values. The field components store
 * an option's value as text (`String(value)`), so a value of `1` or `true` is
 * held as "1" or "true"; parseAnswer compares typed values. Text no option
 * has, such as an unticked checkbox's "", is left for parseAnswer to judge.
 * Any other kind's answer is returned as it is.
 */
export const typedChoiceValue = (
  question: v2.Question,
  raw: unknown,
): unknown => {
  if (question.kind !== "choice") return raw;
  const typed = (item: unknown): unknown =>
    Array.isArray(item)
      ? item.map(typed)
      : (question.options.find((option) => String(option.value) === item)
          ?.value ?? item);
  return typed(raw);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Whether a saved value is in its question's input shape.
const fitsOne = (question: v2.Question, value: unknown): boolean => {
  switch (question.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return (
        isRecord(value) &&
        Object.entries(value).every(
          ([part, text]) =>
            ["day", "month", "year"].includes(part) && typeof text === "string",
        )
      );
    case "choice": {
      // The field components store an option's value as text.
      const values: unknown[] = question.options.map((option) =>
        String(option.value),
      );
      return question.config.selection === "multiple"
        ? Array.isArray(value) && value.every((item) => values.includes(item))
        : // "" is an unticked one-option checkbox.
          value === "" || values.includes(value);
    }
    case "file":
      return Array.isArray(value) && value.every(isRecord);
    case "opening-hours":
      return (
        Array.isArray(value) && value.every((item) => typeof item === "string")
      );
    default:
      // The text kinds, a number as typed, time, address lookup and hidden.
      return typeof value === "string";
  }
};

const fits = (question: v2.Question, value: unknown): boolean =>
  question.kind !== "hidden" && question.repeat
    ? Array.isArray(value) && value.every((item) => fitsOne(question, item))
    : fitsOne(question, value);

const ENTRY_KEY = /^([^~_]+)~([1-9]\d*)_(.+)$/;

/**
 * The saved answers that fit this form. Each one is dropped on its own when
 * its key names no question here, or no entry its page can have, or its value
 * isn't in its question's input shape: saved by a tab that started on v1, or
 * on an older version of the form.
 */
export const savedValuesV2 = (
  meta: FormMetaV2,
  saved: Record<string, unknown> | null,
): Record<string, unknown> => {
  const byName = new Map(
    meta.pages.flatMap((page) =>
      page.questions.map((model) => [model.name, { page, model }] as const),
    ),
  );
  return Object.fromEntries(
    Object.entries(saved ?? {}).filter(([name, value]) => {
      const entry = ENTRY_KEY.exec(name);
      const found = byName.get(entry ? stateKey(entry[1], entry[3]) : name);
      if (!found) return false;
      if (entry) {
        const repeat = found.page.role === "questions" && found.page.repeat;
        if (!repeat || Number(entry[2]) >= (repeat.max ?? Infinity)) {
          return false;
        }
      }
      return fits(found.model.question, value);
    }),
  );
};
