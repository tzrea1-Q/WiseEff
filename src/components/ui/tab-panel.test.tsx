import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { TabPanel } from "./tab-panel";

describe("TabPanel keyboard entry", () => {
  it("skips inactive subtrees and stops at the first keyboard entry in a long panel", async () => {
    const { container } = render(<TabPanel aria-label="Queue"><section hidden />
      <button disabled>Previous</button><button>Next</button><section /></TabPanel>);
    const panel = container.firstElementChild!;
    const [hidden, rest] = panel.querySelectorAll("section");
    const next = panel.querySelectorAll("button")[1];
    const all = vi.spyOn(panel, "querySelectorAll");
    const style = vi.spyOn(window, "getComputedStyle");
    try {
      await act(async () => {
        hidden.append(...Array.from({ length: 500 }, () => document.createElement("button")));
        rest.append(...Array.from({ length: 500 }, () => document.createElement("button")));
        next.disabled = true;
      });
      expect(panel).not.toHaveAttribute("tabindex");
      expect(style.mock.calls.some(([node]) => node === rest.firstChild)).toBe(true);
      expect(style.mock.calls.some(([node]) => hidden.contains(node) || node === rest.lastChild)).toBe(false);
      expect(all).not.toHaveBeenCalled();
    } finally {
      style.mockRestore();
      all.mockRestore();
    }
    await act(async () => { rest.setAttribute("inert", ""); });
    expect(panel).toHaveAttribute("tabindex", "0");
  });

  it.each(["tabpanel", "region"])("lets keyboard users reach a text-only %s", async (role) => {
    const user = userEvent.setup();
    render(<><button>Before</button><TabPanel role={role} aria-label="Details">No requests</TabPanel></>);
    await user.tab();
    await user.tab();
    expect(screen.getByRole(role, { name: "Details" })).toHaveFocus();
  });

  it("enters controls directly and restores panel focus when they disappear", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TabPanel aria-label="Details"><button>Refresh</button></TabPanel>);
    expect(screen.getByRole("tabpanel")).not.toHaveAttribute("tabindex");
    await user.tab();
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveFocus();
    rerender(<TabPanel aria-label="Details">No requests</TabPanel>);
    expect(screen.getByRole("tabpanel")).toHaveAttribute("tabindex", "0");
  });

  it.each([
    <button disabled>Refresh</button>,
    <button tabIndex={-1}>Refresh</button>,
    <div hidden><button>Refresh</button></div>,
    <div style={{ display: "none" }}><button>Refresh</button></div>
  ])("keeps a panel reachable when its controls cannot be tabbed to (%#)", (content) => {
    render(<TabPanel aria-label="Details">{content}</TabPanel>);
    expect(screen.getByRole("tabpanel")).toHaveAttribute("tabindex", "0");
  });

  it("restores focusability when a descendant independently removes its control", async () => {
    const user = userEvent.setup();
    function Refresh() {
      const [refreshed, setRefreshed] = useState(false);
      return refreshed ? <p>No requests</p> : <button onClick={() => setRefreshed(true)}>Refresh</button>;
    }
    render(<TabPanel aria-label="Details"><Refresh /></TabPanel>);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("tabpanel")).toHaveAttribute("tabindex", "0"));
  });

  it("keeps a reachable control through unrelated mutations, then rechecks visibility and disabled state", async () => {
    const view = (value: string, disabled = false) => <TabPanel aria-label="Details">
      <section><button disabled={disabled}>Refresh</button></section><output>{value}</output>
    </TabPanel>;
    const { rerender } = render(view("first"));
    const panel = screen.getByRole("tabpanel");
    const section = panel.querySelector("section")!;
    const button = screen.getByRole("button");
    const style = vi.spyOn(window, "getComputedStyle");
    try {
      rerender(view("second"));
      expect(style.mock.calls.some(([target]) => target === button)).toBe(false);
    } finally {
      style.mockRestore();
    }
    expect(panel).not.toHaveAttribute("tabindex");
    await act(async () => { section.style.visibility = "hidden"; });
    expect(panel).toHaveAttribute("tabindex", "0");
    await act(async () => { section.style.visibility = ""; });
    expect(panel).not.toHaveAttribute("tabindex");
    rerender(view("second", true));
    expect(panel).toHaveAttribute("tabindex", "0");
    rerender(view("second"));
    expect(panel).not.toHaveAttribute("tabindex");
  });

  it("rechecks a moved control and restores direct keyboard entry after an ancestor is revealed", async () => {
    const user = userEvent.setup();
    render(<div><TabPanel aria-label="History"><button>Open</button><section hidden /></TabPanel></div>);
    const panel = screen.getByRole("tabpanel");
    const wrapper = panel.parentElement!;
    const target = panel.querySelector("section")!;
    const button = screen.getByRole("button");
    await act(async () => { target.append(button); });
    expect(panel).toHaveAttribute("tabindex", "0");
    await act(async () => {
      wrapper.setAttribute("inert", "");
      target.hidden = false;
    });
    expect(panel).toHaveAttribute("tabindex", "0");
    await act(async () => { wrapper.removeAttribute("inert"); });
    expect(panel).not.toHaveAttribute("tabindex");
    await user.tab();
    expect(button).toHaveFocus();
  });

  it("keeps hidden panels and non-panel containers out of the tab order", () => {
    const { container } = render(<><TabPanel hidden>Inactive</TabPanel><TabPanel role={undefined}>Accounts without tabs</TabPanel></>);
    expect(container.querySelector("[tabindex]")).toBeNull();
  });
});
