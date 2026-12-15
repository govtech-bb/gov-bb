import {
  $findMatchingParent,
  $getNodeByKey,
  COMMAND_PRIORITY_HIGH,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import { CaretLinkPopover } from "@/editor/react";
import { linkAddress } from "@/editor/modules";
import { safePageUrl } from "../modules/text";
import { $hasTrait } from "./node";

// A Start button or an Action button: the page's buttons with an address
const $isButton = (node: LexicalNode | null) => $hasTrait(node, "button");

function $findButton(node: LexicalNode) {
  const button = $findMatchingParent(node, $isButton);

  if (!$isButton(button)) return null;
  const { href, form } = button.getAttributes();

  // Registered form IDs are edited in block settings, not passed through the URL picker.
  if (form !== undefined) return null;

  return { key: button.getKey(), url: href, removable: !!href };
}

function $applyButton(key: NodeKey, url: string) {
  const button = $getNodeByKey(key);

  if (!$isButton(button)) return;
  const attributes = button.getAttributes();

  button.setAttributes({
    ...attributes,
    href: url,
    form: undefined,
    // A Start button with an address stays one, still hidden with its start page.
    target: attributes.href === undefined ? undefined : attributes.target,
  });
}

function $removeButton(key: NodeKey) {
  const button = $getNodeByKey(key);

  if ($isButton(button))
    button.setAttributes({
      ...button.getAttributes(),
      href: undefined,
      form: undefined,
      target: button.getKind() === "action" ? "form" : undefined,
    });
}

/**
 * Where an action at the caret goes, with Edit and "Use linked form"; ⌘K edits
 * it. It comes before the text link's, as a button's words can't hold a link.
 */
export function PageButtonLink() {
  return (
    <CaretLinkPopover
      $find={$findButton}
      $apply={$applyButton}
      $remove={$removeButton}
      toAddress={(typed) => linkAddress(typed, safePageUrl)}
      priority={COMMAND_PRIORITY_HIGH}
      fallback="Linked form"
      label="Button destination"
      editLabel="Change destination"
      removeLabel="Use linked form"
    />
  );
}
