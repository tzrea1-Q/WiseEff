import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TopBarActionsContext, useTopBarActions, useTopBarLeadingActions } from "./TopBarActions";

function ActionSlots({ version, label, action }: { version: string; label: string; action: ReactElement }) {
  useTopBarActions(action, [version]);
  useTopBarLeadingActions(label, [version, label]);
  return null;
}

it("updates each slot on its own dependencies and clears the previous owner", () => {
  const first = { setActions: vi.fn(), setLeadingActions: vi.fn() };
  const second = { setActions: vi.fn(), setLeadingActions: vi.fn() };
  const initial = <button>initial</button>;
  const next = <button>next</button>;
  const latest = <button>latest</button>;
  const ui = (owner: typeof first, version: string, label: string, action: ReactElement) => (
    <TopBarActionsContext.Provider value={owner}>
      <ActionSlots version={version} label={label} action={action} />
    </TopBarActionsContext.Provider>
  );
  const view = render(ui(first, "A", "initial", initial));
  expect(first.setActions).toHaveBeenCalledExactlyOnceWith(initial);
  view.rerender(ui(first, "A", "next", next));
  expect(first.setActions).toHaveBeenCalledTimes(1);
  expect(first.setLeadingActions).toHaveBeenLastCalledWith("next");
  view.rerender(ui(first, "B", "next", next));
  expect(first.setActions).toHaveBeenLastCalledWith(next);
  view.rerender(ui(second, "B", "latest", latest));
  expect(first.setActions).toHaveBeenLastCalledWith(null);
  expect(first.setLeadingActions).toHaveBeenLastCalledWith(null);
  expect(second.setActions).toHaveBeenCalledExactlyOnceWith(latest);
  view.unmount();
  expect(second.setActions).toHaveBeenLastCalledWith(null);
  expect(second.setLeadingActions).toHaveBeenLastCalledWith(null);
});
