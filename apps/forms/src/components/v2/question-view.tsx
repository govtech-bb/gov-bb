import type { FieldValidationProperties, FieldViewModel } from "@forms/types";
import {
  toSentenceCase,
  typedChoiceValue,
  type FormMetaV2,
  type QuestionModel,
} from "@forms/lib";
import {
  Missing,
  parseAnswer,
  readDateInput,
  resolveRichText,
  segmentsToText,
  validateQuestion,
  type DateInput,
  type DateInputError,
  type ExpressionContext,
  type LogicResult,
  type RichTextContext,
  type RuleError,
} from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { ContentBlocks } from "./content-blocks";
import { RichText } from "./rich-text";

// Responsible for turning a v2 question into what the field components render
// (#4237), beside v1's fieldViewModelFromV1: its view model, its validators,
// and the answer context both read. Pure: the page and the route use these.
//
// Logic (#4238) reaches the question here, from the one LogicResult the page
// holds: what shows (its options, label, hint and input), its label and hint,
// and what is judged (setRequired's `required`, its `error` messages). The
// "(optional)" mark, `aria-required` and the input's `name` stay with the
// question as authored, as v1's do (optional-suffix.tsx). Logic wins; an id
// the result doesn't know keeps its authored value, as in ContentBlocks: a
// repeating page's questions, whose state is per entry (#4240, #4241).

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
  logic: LogicResult,
) =>
  Array.isArray(hint) &&
  hint.some((part) => typeof part === "object" && "type" in part) ? (
    <ContentBlocks
      blocks={hint as v2.ContentBlock[]}
      context={context}
      logic={logic}
    />
  ) : (
    <RichText value={hint as v2.RichText} context={context} />
  );

// The authored label's text, read with no answers: a reference shows its
// fallback, or nothing.
const authoredText = (label: v2.RichText, context: RichTextContext) =>
  plain(label, { ...context, answer: () => Missing, value: () => Missing });

/**
 * The v2 adapter: builds the field components' view model from a v2 question,
 * as logic leaves it (#4238). Option ids are the values, as v1's, so DOM ids
 * stay today's. Repeats (#4240) are not read here.
 */
export function fieldViewModelFromV2(
  model: QuestionModel,
  pageId: string,
  context: RichTextContext,
  logic: LogicResult,
): FieldViewModel {
  const { question } = model;
  const { id } = question;
  const asked = question.kind === "hidden" ? undefined : question;
  // Each kind's config is a subset of this.
  const config = ((asked && "config" in asked && asked.config) ||
    {}) as QuestionConfig;
  const options =
    question.kind === "choice"
      ? question.options.filter(
          (option) =>
            logic.options[id]?.[option.id] ?? option.visible !== false,
        )
      : undefined;
  const parts = logic.parts[id];
  const shows = (part: "label" | "hint") =>
    parts?.[part] ?? asked?.parts?.[part]?.visible !== false;
  const hint = !shows("hint")
    ? undefined
    : id in logic.hints
      ? logic.hints[id]
      : asked?.hint;
  const label = logic.labels[id] ?? question.label;
  const labelText = plain(label, context);

  return {
    id: model.name,
    // The input's `name` attribute, as v1's: no v2 question carries an
    // authored name, so the sentence-cased label (owner decision on #4237),
    // as authored, so a reworded label leaves it as it is (#4238).
    name: toSentenceCase(authoredText(question.label, context)),
    stepId: pageId,
    fieldId: model.key,
    type: typeOf(question),
    label: <RichText value={label} context={context} />,
    labelText,
    hint: hint === undefined ? undefined : renderHint(hint, context, logic),
    hideLabel: !shows("label"),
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

/**
 * What expressions read, from the logic result (#4238): `answer(id)` is the
 * answer as the rules leave it, Missing once its question is hidden, and
 * `value(id)` a calculated value.
 */
export const answerContextV2 = (
  meta: FormMetaV2,
  logic: LogicResult,
  today?: string,
): ExpressionContext => ({
  answer: (id) => logic.answers[id] ?? Missing,
  value: (id) => logic.values[id] ?? Missing,
  timeZone: meta.form.timeZone,
  today,
});

const questionsById = (meta: FormMetaV2) =>
  new Map(
    meta.pages.flatMap((page) =>
      page.questions.map((model) => [model.question.id, model] as const),
    ),
  );

/** The answer context, plus the question lookup labels and messages need. */
export const richTextContextV2 = (
  meta: FormMetaV2,
  logic: LogicResult,
  today?: string,
): RichTextContext => {
  const byId = questionsById(meta);
  return {
    ...answerContextV2(meta, logic, today),
    question: (id) => {
      const model = byId.get(id);
      if (!model) throw new Error(`No question "${id}" on this form`);
      return model.question;
    },
  };
};

/** Whether a question shows, as logic leaves it (#4238). */
export const isShownV2 = (question: v2.Question, logic: LogicResult) =>
  logic.visible[question.id] ??
  (question.kind === "hidden" || question.visible !== false);

// The question as logic leaves it: setRequired's `required`, and setLabel's
// label, which a date's messages name.
const asLeft = (question: v2.Question, logic: LogicResult): v2.Question =>
  question.kind === "hidden"
    ? question
    : {
        ...question,
        label: logic.labels[question.id] ?? question.label,
        required: question.required && {
          ...question.required,
          value: logic.required[question.id] ?? question.required.value,
        },
      };

/** The rule id logic's `error` messages are reported under (#4238). */
const LOGIC = "logic";

// A shown question's own errors, then logic's messages on it.
const judge = (
  model: QuestionModel,
  value: unknown,
  context: ExpressionContext,
  logic: LogicResult,
): { own: RuleError[]; messages: string[] } => {
  const question = asLeft(model.question, logic);
  // Logic reads a hidden question's answer as Missing: it isn't judged.
  if (!isShownV2(question, logic)) return { own: [], messages: [] };
  const messages = logic.errors[question.id] ?? [];
  if (question.kind === "date") {
    const date = readDate(question, value);
    if (typeof date === "object") return { own: [date], messages };
    return { own: validateQuestion(question, date, context), messages };
  }
  const answer = parseAnswer(question, typedChoiceValue(question, value));
  return { own: validateQuestion(question, answer, context), messages };
};

/**
 * Every error a shown question has, in order, as logic leaves it (#4238): a
 * date's input error alone (with the parts to highlight), else what
 * `validateQuestion` finds; then logic's `error` messages, under "logic". A
 * question logic hides has none.
 */
export const questionErrorsV2 = (
  model: QuestionModel,
  value: unknown,
  context: ExpressionContext,
  logic: LogicResult,
): RuleError[] => {
  const { own, messages } = judge(model, value, context, logic);
  return [...own, ...messages.map((message) => ({ ruleId: LOGIC, message }))];
};

/**
 * The validators the field takes, run on the same events as v1's (`onDynamic`).
 * Each run judges this field's current value against the logic result as it
 * is then (#4238), and returns the first error's message as plain text, then
 * logic's messages: v1 puts a cross-field check's message on its field, after
 * the field's own. A date's input errors keep the parts to highlight, as v1's
 * date validator does. Takes a RichTextContext, not just an
 * ExpressionContext, because a message can name an option by its label.
 */
export const validatorsFromV2 = (
  model: QuestionModel,
  read: () => { logic: LogicResult; context: RichTextContext },
): FieldValidationProperties => ({
  onDynamic({ value }) {
    const { logic, context } = read();
    const { own, messages } = judge(model, value, context, logic);
    const [error] = own;
    if (!error) return messages.length > 0 ? messages : undefined;
    const message = plain(error.message, context);
    return "parts" in error
      ? [{ message, parts: (error as DateInputError).parts }, ...messages]
      : [message, ...messages];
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
