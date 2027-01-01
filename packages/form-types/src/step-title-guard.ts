import type { ServiceContractRecipe } from "./service-contract.type";

const isBlank = (title: string): boolean => title.trim() === "";

/**
 * A step's title is its page heading, its section heading on Check your
 * answers, and the hidden text of that section's Change link, so a blank one
 * leaves all three without a name (#4589). A guard rather than a schema rule:
 * see ADR 0128. Returns human-readable error strings (empty when clean).
 */
export function checkStepTitles(
  recipe: Pick<ServiceContractRecipe, "steps">,
): string[] {
  return recipe.steps.flatMap(({ stepId, title, conditionalTitle = [] }) => [
    ...(isBlank(title) ? [`step "${stepId}" has a blank title`] : []),
    ...conditionalTitle.flatMap((entry, index) =>
      isBlank(entry.title)
        ? [
            `step "${stepId}" has a blank conditional title (entry ${index + 1})`,
          ]
        : [],
    ),
  ]);
}
