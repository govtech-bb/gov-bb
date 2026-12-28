import { z } from "zod";
import { defaultValidationMessage } from "../default-messages";
import type { RuleRunner } from "../types";

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const minItemsRunner: RuleRunner = (value, config) => {
  const min = config.value as number;
  const msg = config.error ?? `Must have at least ${min} item(s)`;
  const result = z.array(z.unknown()).min(min, msg).safeParse(arr(value));
  return result.success ? null : msg;
};

export const maxItemsRunner: RuleRunner = (value, config) => {
  const max = config.value as number;
  const msg = config.error ?? `Must have at most ${max} item(s)`;
  const result = z.array(z.unknown()).max(max, msg).safeParse(arr(value));
  return result.success ? null : msg;
};

export const minSelectionRunner: RuleRunner = (value, config) => {
  const min = config.value as number;
  const msg = config.error ?? `Select at least ${min} option(s)`;
  const result = z.array(z.unknown()).min(min, msg).safeParse(arr(value));
  return result.success ? null : msg;
};

export const maxSelectionRunner: RuleRunner = (value, config) => {
  const max = config.value as number;
  const msg = config.error ?? `Select at most ${max} option(s)`;
  const result = z.array(z.unknown()).max(max, msg).safeParse(arr(value));
  return result.success ? null : msg;
};

// `value` lists groups of options that can't be selected together, e.g.
// [["not-working"], ["working-full-time", "self-employed"]]. Options in no group
// combine freely.
export const exclusiveGroupsRunner: RuleRunner = (value, config) => {
  const groups = config.value as string[][];
  const msg = config.error ?? defaultValidationMessage("exclusiveGroups");
  if (!Array.isArray(groups)) return null;
  const selected = new Set(arr(value));
  const groupsUsed = groups.filter(
    (group) => Array.isArray(group) && group.some((o) => selected.has(o)),
  ).length;
  return groupsUsed > 1 ? msg : null;
};

export const radioRunner: RuleRunner = (value, config) => {
  const allowed = config.value as string[];
  const msg = config.error ?? "Invalid selection";
  if (!Array.isArray(allowed)) return null;
  const result = z
    .enum(allowed as [string, ...string[]], { message: msg })
    .safeParse(value);
  return result.success ? null : msg;
};
