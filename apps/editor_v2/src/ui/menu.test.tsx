/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Menu } from "./menu";

let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) => act(async () => root.render(node));

// The menu renders in a portal outside the root
function row(name: string) {
  const found = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((item) =>
    item.textContent?.startsWith(name),
  );

  if (!found) throw new Error(`Missing menu row: ${name}`);

  return found;
}

const trigger = () => host.querySelector("button")!;

test("runs an item's action, with its shortcut at the end of the row, and closes", async () => {
  const duplicate = vi.fn();

  await render(
    <Menu.Root defaultOpen>
      <Menu.Trigger>Actions</Menu.Trigger>
      <Menu.Content aria-label="Block actions">
        <Menu.Item detail="⌘ D" onClick={duplicate}>
          Duplicate
        </Menu.Item>
        <Menu.Item variant="danger">Delete</Menu.Item>
      </Menu.Content>
    </Menu.Root>,
  );

  expect(row("Duplicate").textContent).toBe("Duplicate⌘ D");
  await act(async () => row("Duplicate").click());
  expect(duplicate).toHaveBeenCalledOnce();
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
});

test("a row that can't be chosen yet is held back, with why under it and read out with it", async () => {
  const remove = vi.fn();

  await render(
    <Menu.Root defaultOpen>
      <Menu.Trigger>Actions</Menu.Trigger>
      <Menu.Content aria-label="Page actions">
        <Menu.Item variant="danger" reason="Delete the pages under it first." onClick={remove}>
          Delete page…
        </Menu.Item>
      </Menu.Content>
    </Menu.Root>,
  );

  const item = row("Delete page…");
  expect(item.getAttribute("aria-disabled")).toBe("true");
  const note = document.getElementById(item.getAttribute("aria-describedby") ?? "");
  expect(note?.textContent).toBe("Delete the pages under it first.");
  await act(async () => item.click());
  expect(remove).not.toHaveBeenCalled();
});

test("ticks a row and stays open for the next one", async () => {
  const onCheckedChange = vi.fn();

  await render(
    <Menu.Root defaultOpen>
      <Menu.Trigger>Settings</Menu.Trigger>
      <Menu.Content aria-label="Question settings">
        <Menu.CheckboxItem checked={false} onCheckedChange={onCheckedChange}>
          Optional
        </Menu.CheckboxItem>
      </Menu.Content>
    </Menu.Root>,
  );

  await act(async () => row("Optional").click());
  expect(onCheckedChange).toHaveBeenCalledWith(true, expect.anything());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
});

test("shows a submenu's current choice in the row that opens it", async () => {
  await render(
    <Menu.Root defaultOpen>
      <Menu.Trigger>Settings</Menu.Trigger>
      <Menu.Content aria-label="Question settings">
        <Menu.Sub>
          <Menu.SubTrigger detail="Medium">Width</Menu.SubTrigger>
          <Menu.SubContent aria-label="Width">
            <Menu.RadioGroup value="medium">
              <Menu.RadioItem value="medium">Medium</Menu.RadioItem>
            </Menu.RadioGroup>
          </Menu.SubContent>
        </Menu.Sub>
      </Menu.Content>
    </Menu.Root>,
  );

  expect(row("Width").textContent).toBe("WidthMedium");
  expect(row("Width").getAttribute("aria-haspopup")).toBe("menu");
});

test("is named by its own label, not by the button that opens it", async () => {
  await render(
    <Menu.Root defaultOpen>
      <Menu.Trigger aria-label="Move this block by dragging" />
      <Menu.Content aria-label="Block actions">
        <Menu.Item>Duplicate</Menu.Item>
      </Menu.Content>
    </Menu.Root>,
  );

  const menu = document.querySelector('[role="menu"]')!;

  expect(menu.getAttribute("aria-label")).toBe("Block actions");
  expect(menu.hasAttribute("aria-labelledby")).toBe(false);
});
