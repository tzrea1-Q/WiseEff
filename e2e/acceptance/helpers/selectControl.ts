import { expect, type Locator } from "playwright/test";

async function openSelectionMenu(trigger: Locator) {
  // Radix hides the trigger's enclosing region from role queries while the listbox is open.
  const dialog = await trigger.getAttribute("aria-haspopup") === "dialog";
  await trigger.click();
  return dialog
    ? trigger.page().locator(`[role="dialog"][id="${await trigger.getAttribute("aria-controls")}"]`)
    : trigger.page().getByRole("listbox");
}

/** Choose through the visible menu and wait for its requested state after closing. */
export async function selectControlOption(trigger: Locator, value: string | { label: string }, settled: "focused" | "disabled" = "focused") {
  const listbox = await openSelectionMenu(trigger);
  await listbox.waitFor({ state: "visible" });
  if (typeof value !== "string") {
    await listbox.getByRole("option", { name: value.label, exact: true }).click();
  } else {
    const options = listbox.getByRole("option");
    const index = await options.evaluateAll((elements, requested) =>
      elements.findIndex((element) => element.getAttribute("data-value") === requested), value);
    if (index < 0) throw new Error(`Select option not found: ${value}`);
    await options.nth(index).click();
  }
  await listbox.waitFor({ state: "hidden" });
  if (settled === "disabled") await expect(trigger).toBeDisabled();
  else await expect(trigger).toBeFocused();
}

/** Inspect the visible menu without changing the current selection. */
export async function readSelectControlOptions(trigger: Locator) {
  const listbox = await openSelectionMenu(trigger);
  await listbox.waitFor({ state: "visible" });
  try {
    return await listbox.getByRole("option").evaluateAll((elements) => elements.map((element) => ({
      value: element.getAttribute("data-value") ?? "",
      label: element.textContent?.trim() ?? "",
      disabled: element.getAttribute("aria-disabled") === "true"
    })));
  } finally {
    await listbox.press("Escape");
    await listbox.waitFor({ state: "hidden" });
    await expect(trigger).toBeFocused();
  }
}
