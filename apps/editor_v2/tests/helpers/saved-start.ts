/** Once saved, a Start marker without an href reopens as what it was saved as: a Start button to the linked form. */
export function asSavedStart<T>(nodes: T): T {
  // SAFETY: The parse reads back the same JSON, with only Start markers changed.
  return JSON.parse(JSON.stringify(nodes), (_, value) =>
    value?.type === "page-component" &&
    value.kind === "start" &&
    value.attributes?.href === undefined
      ? { ...value, kind: "action", attributes: { target: "form" } }
      : value,
  ) as T;
}
