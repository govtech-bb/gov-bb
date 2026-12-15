import React from "react";
import { useStore, type AnyFormApi } from "@tanstack/react-form";
import {
  dayIn,
  evaluateLogic,
  type LogicResult,
} from "@govtech-bb/form-runtime";
import { answersV2, type FormMetaV2 } from "@forms/lib";

// Responsible for running a v2 form's logic rules (#4238): the one place
// evaluateLogic is called in the browser. The page, its validators, Continue
// and the step guard read the LogicResult it returns, and never evaluate.

/**
 * The logic result for the form's current answers. Evaluated once per change
 * of the answer state: call it once, high enough to cover every reader, and
 * hand the result down. `today` is pinned at mount, in the form's time zone.
 * Throws as evaluateLogic does: the API validates a definition when it loads.
 */
export function useLogicV2(form: AnyFormApi, meta: FormMetaV2): LogicResult {
  const values = useStore(form.store, (state) => state.values);
  const [today] = React.useState(() => dayIn(meta.form.timeZone, Date.now()));
  return React.useMemo(
    () =>
      // The pages are placed already (buildFormV2), so nothing is placed again.
      evaluateLogic(
        {
          steps: meta.pages,
          logic: meta.form.logic,
          calculated: meta.form.calculated,
          timeZone: meta.form.timeZone,
        },
        answersV2(meta, values),
        { today },
      ),
    [meta, values, today],
  );
}
