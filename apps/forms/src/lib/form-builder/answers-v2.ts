// Responsible for turning the browser's answer state into the answers
// form-runtime's evaluateLogic reads (#4238), beside buildFormV2. #4243's
// submit reuses it.

import { v2 } from "@govtech-bb/form-types";
import { readDateInput, type DateInput } from "@govtech-bb/form-runtime";
import { typedChoiceValue, type FormMetaV2 } from "./build-form-v2";

/*
 * Grouped by page key, then question key (#7). A date's boxes become the ISO
 * date, and an incomplete or invalid one is left out, so it reads as Missing.
 * A choice's text is mapped back to its option's typed value. Everything else
 * stays as typed: evaluateLogic parses by kind.
 */
export const answersV2 = (
  meta: FormMetaV2,
  values: Record<string, unknown>,
): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    meta.pages.map((page) => [
      v2.effectiveKey(page),
      Object.fromEntries(
        page.questions.flatMap(({ question, key, name }) => {
          const raw = values[name];
          if (raw === undefined) return [];
          if (question.kind !== "date")
            return [[key, typedChoiceValue(question, raw)]];
          const date =
            typeof raw === "object" && raw !== null
              ? readDateInput(question, raw as DateInput)
              : undefined;
          return typeof date === "string" ? [[key, date]] : [];
        }),
      ),
    ]),
  );
