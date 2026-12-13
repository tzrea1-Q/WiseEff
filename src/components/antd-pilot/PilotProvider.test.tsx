import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button, theme } from "antd";
import { PilotProvider } from "./PilotProvider";

function Sample() {
  const { token } = theme.useToken();
  return <Button data-surface={token.colorBgContainer} data-density={[token.fontSize, token.fontSizeSM, token.controlHeight, token.controlHeightSM].join("/")}>保存</Button>;
}

describe("pilot theme", () => {
  it("follows the existing theme and preserves focus without affecting siblings", async () => {
    const root = document.documentElement;
    const previous = root.className;
    const style = document.createElement("style");
    style.textContent = ":root { --surface: white } :root.dark { --surface: black }";
    document.head.append(style);
    try {
      root.classList.remove("dark");
      render(<><PilotProvider><PilotProvider><Sample /></PilotProvider></PilotProvider><Sample /></>);
      const [inside, outside] = screen.getAllByRole("button");
      expect(inside).toHaveAttribute("data-density", "13/12/32/28");
      expect(inside).toHaveAccessibleName("保存");
      expect(inside).toHaveAttribute("data-surface", "white");
      const original = outside.getAttribute("data-surface");
      inside.focus();
      root.classList.add("dark");
      await waitFor(() => expect(inside).toHaveAttribute("data-surface", "black"));
      expect(inside).toHaveAttribute("data-density", "13/12/32/28");
      expect(inside).toHaveFocus();
      expect(outside.getAttribute("data-surface")).toBe(original);
    } finally {
      style.remove();
      root.className = previous;
    }
  });
});
