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

export type LogicV2 = {
  /** The result for the answers as of this render, for rendering. */
  logic: LogicResult;
  /**
   * The result for the answers as they are now. Validators call it: they run
   * inside `setFieldValue`, before the re-render. It shares the hook's
   * cache, so a change is evaluated once however many read it.
   */
  getLogic: () => LogicResult;
  /**
   * The ISO date logic judges `today` as, pinned at mount in the form's time
   * zone. Every answer context takes it, so a rule's bound agrees with logic
   * across midnight.
   */
  today: string;
};

/**
 * The logic result for the form's current answers. Evaluated lazily, once per
 * change of the answer state (cached on the values object): call it once,
 * high enough to cover every reader, and hand it down. `today` is pinned at
 * mount, in the form's time zone. Throws as evaluateLogic does: the API
 * validates a definition when it loads.
 */
export function useLogicV2(form: AnyFormApi, meta: FormMetaV2): LogicV2 {
  // Subscribes, so a change re-renders the readers.
  useStore(form.store, (state) => state.values);
  const [today] = React.useState(() => dayIn(meta.form.timeZone, Date.now()));
  const getLogic = React.useMemo(() => {
    let last: { values: unknown; result: LogicResult } | undefined;
    return () => {
      const values = form.state.values;
      if (last && last.values === values) return last.result;
      // The pages are placed already (buildFormV2): nothing is placed again.
      const result = evaluateLogic(
        {
          steps: meta.pages,
          logic: meta.form.logic,
          calculated: meta.form.calculated,
          timeZone: meta.form.timeZone,
        },
        answersV2(meta, values),
        { today },
      );
      last = { values, result };
      return result;
    };
  }, [form, meta, today]);
  return { logic: getLogic(), getLogic, today };
}
