import type { FieldValidationProperties, FieldViewModel } from "@forms/types";
import {
  toSentenceCase,
  typedChoiceValue,
  type FormMetaV2,
  type QuestionModel,
} from "@forms/lib";
import {
  Invalid,
  Missing,
  parseAnswer,
  readDateInput,
  resolveRichText,
  segmentsToText,
  validateQuestion,
  type DateInput,
  type DateInputError,
  type ExpressionContext,
  type Parsed,
  type RichTextContext,
  type RuleError,
} from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { ContentBlocks } from "./content-blocks";
import { RichText } from "./rich-text";

// Responsible for turning a v2 question into what the field components render
// (#4237), beside v1's fieldViewModelFromV1: its view model, its validators,
// and the answer context both read. Pure: the page and the route use these.

type QuestionConfig = {
  width?: "short" | "medium" | "long";
  placeholder?: string;
  mask?: string;
  prefix?: string;
  step?: number;
  stepSeconds?: number;
  groups?: Extract<v2.Question, { kind: "choice" }>["config"]["groups"];
};

const MB = 1_048_576;

const plain = (value: v2.RichText, context: RichTextContext): string =>
  segmentsToText(resolveRichText(value, context));

const toOption = (option: v2.Option, context: RichTextContext) => ({
  id: String(option.value),
  label: plain(option.label, context),
  value: String(option.value),
});

// The `type` the field components pick on, from the question's kind.
const typeOf = (question: v2.Question): FieldViewModel["type"] => {
  switch (question.kind) {
    case "long-text":
      return "textarea";
    case "phone":
      return "tel";
    case "boolean":
      return "show-hide";
    case "choice": {
      const { presentation } = question.config;
      if (presentation === "radio") return "radio";
      if (presentation === "dropdown") return "select";
      return presentation === "accordion" ? "checkbox-accordion" : "checkbox";
    }
    default:
      return question.kind;
  }
};

// A file question's picker settings, from its rules (the contract keeps them
// there, in MB; the field components want bytes). As in v1, `maxSize` is the
// total limit and `itemMaxSize` the per-file one.
const fileSettings = (
  question: Extract<v2.Question, { kind: "file" }>,
  context: RichTextContext,
): NonNullable<FieldViewModel["file"]> => {
  const types = question.validation?.find(
    (rule) => rule.type === "fileTypes",
  ) as Extract<v2.ValidationRule, { type: "fileTypes" }> | undefined;
  const each = question.validation?.find(
    (rule) => rule.type === "maxFileSize",
  ) as
    | Extract<v2.ValidationRule, { type: "maxFileSize" | "maxTotalFileSize" }>
    | undefined;
  const total = question.validation?.find(
    (rule) => rule.type === "maxTotalFileSize",
  ) as
    | Extract<v2.ValidationRule, { type: "maxFileSize" | "maxTotalFileSize" }>
    | undefined;
  return {
    multiple: question.config?.multiple ?? false,
    types: types?.value ?? [],
    typesError: types && plain(types.message, context),
    maxSize: total && total.value * MB,
    itemMaxSize: each && {
      value: each.value * MB,
      error: plain(each.message, context),
    },
  };
};

// A hint is rich text, or content blocks for one with paragraphs or lists. The
// blocks carry `type: "content"`, which no rich text part does.
const renderHint = (
  hint: v2.RichText | v2.ContentBlock[],
  context: RichTextContext,
) =>
  Array.isArray(hint) &&
  hint.some((part) => typeof part === "object" && "type" in part) ? (
    <ContentBlocks blocks={hint as v2.ContentBlock[]} context={context} />
  ) : (
    <RichText value={hint as v2.RichText} context={context} />
  );

/**
 * The v2 adapter: builds the field components' view model from a v2 question.
 * Option ids are the values, as v1's, so DOM ids stay today's. Logic (#4238)
 * and repeats (#4240) are not read here.
 */
export function fieldViewModelFromV2(
  model: QuestionModel,
  pageId: string,
  context: RichTextContext,
): FieldViewModel {
  const { question } = model;
  const asked = question.kind === "hidden" ? undefined : question;
  // Each kind's config is a subset of this.
  const config = ((asked && "config" in asked && asked.config) ||
    {}) as QuestionConfig;
  const options =
    question.kind === "choice"
      ? question.options.filter((option) => option.visible !== false)
      : undefined;
  const hint = asked?.hint;
  const labelText = plain(question.label, context);

  return {
    id: model.name,
    // The input's `name` attribute, as v1's: no v2 question carries an
    // authored name, so the sentence-cased label (owner decision on #4237).
    name: toSentenceCase(labelText),
    stepId: pageId,
    fieldId: model.key,
    type: typeOf(question),
    label: <RichText value={question.label} context={context} />,
    labelText,
    hint: hint === undefined ? undefined : renderHint(hint, context),
    hideLabel: asked?.parts?.label?.visible === false,
    required: asked?.required?.value === true,
    disabled: asked?.disabled === true,
    placeholder: config.placeholder,
    mask: config.mask,
    prefix: config.prefix,
    step: config.step ?? config.stepSeconds,
    width: config.width,
    indented: false,
    options: options?.map((option) => toOption(option, context)),
    groups: config.groups?.map((group) => ({
      label: plain(group.label, context),
      higherRisk: group.higherRisk,
      options: (options ?? [])
        .filter((option) => group.optionIds.includes(option.id))
        .map((option) => toOption(option, context)),
    })),
    file:
      question.kind === "file" ? fileSettings(question, context) : undefined,
  };
}

// A date's boxes read as the ISO date, Missing when none is filled, or the
// error to show.
const readDate = (question: v2.Question, raw: unknown) =>
  typeof raw === "object" && raw !== null
    ? readDateInput(question, raw as DateInput)
    : Missing;

const answerOf = (model: QuestionModel, raw: unknown): Parsed => {
  if (model.question.kind !== "date")
    return parseAnswer(model.question, typedChoiceValue(model.question, raw));
  const date = readDate(model.question, raw);
  return typeof date === "object" ? Invalid : date;
};

/**
 * What expressions read: `answer(id)` finds the question by its id on any
 * page and parses what the applicant typed under its state key. Calculated
 * values (#4238) are not built yet, so `value(id)` is Missing.
 */
export const answerContextV2 = (
  meta: FormMetaV2,
  values: Record<string, unknown>,
  today?: string,
): ExpressionContext => {
  const byId = questionsById(meta);
  return {
    answer: (id) => {
      const model = byId.get(id);
      return model ? answerOf(model, values[model.name]) : Missing;
    },
    value: () => Missing,
    timeZone: meta.form.timeZone,
    today,
  };
};

const questionsById = (meta: FormMetaV2) =>
  new Map(
    meta.pages.flatMap((page) =>
      page.questions.map((model) => [model.question.id, model] as const),
    ),
  );

/** The answer context, plus the question lookup labels and messages need. */
export const richTextContextV2 = (
  meta: FormMetaV2,
  values: Record<string, unknown>,
  today?: string,
): RichTextContext => {
  const byId = questionsById(meta);
  return {
    ...answerContextV2(meta, values, today),
    question: (id) => {
      const model = byId.get(id);
      if (!model) throw new Error(`No question "${id}" on this form`);
      return model.question;
    },
  };
};

/**
 * Every error a question's input has, in order: a date's input error alone
 * (with the parts to highlight), else what `validateQuestion` finds.
 */
export const questionErrorsV2 = (
  model: QuestionModel,
  value: unknown,
  context: ExpressionContext,
): RuleError[] => {
  const { question } = model;
  let answer: Parsed;
  if (question.kind === "date") {
    const date = readDate(question, value);
    if (typeof date === "object") return [date];
    answer = date;
  } else {
    answer = parseAnswer(question, typedChoiceValue(question, value));
  }
  return validateQuestion(question, answer, context);
};

/**
 * The validators the field takes, run on the same events as v1's (`onDynamic`).
 * Each run judges this field's current value and returns the first error's
 * message as plain text; a date's input errors keep the parts to highlight, as
 * v1's date validator does. Takes a RichTextContext, not just an
 * ExpressionContext, because a message can name an option by its label.
 */
export const validatorsFromV2 = (
  model: QuestionModel,
  getContext: () => RichTextContext,
): FieldValidationProperties => ({
  onDynamic({ value }) {
    const context = getContext();
    const [error] = questionErrorsV2(model, value, context);
    if (!error) return undefined;
    const message = plain(error.message, context);
    return "parts" in error
      ? [{ message, parts: (error as DateInputError).parts }]
      : [message];
  },
});

/**
 * The codes for the `form-validation-error` analytics event: a failed rule's
 * type, and `required`, `invalid` and a date input's ids as they are.
 */
export const errorCodesV2 = (
  question: v2.Question,
  errors: RuleError[],
): string[] =>
  errors.map(
    ({ ruleId }) =>
      (question.kind !== "hidden" &&
        question.validation?.find((rule) => rule.id === ruleId)?.type) ||
      ruleId,
  );
