import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { expect, it, vi } from "vitest";
import { XiaozeCopilotPopup } from "./XiaozeCopilotPopup";

vi.mock("@copilotkit/react-core/v2", () => ({
  CopilotChatView: () => null,
  CopilotChat: ({ chatView: View }: { chatView: ComponentType<{ width: number }> }) => <View width={360} />,
}));
vi.mock("./XiaozePopupChrome", () => ({ XiaozePopupChrome: () => null }));
vi.mock("./XiaozePopupView", () => ({
  XiaozePopupView: ({ width }: { width: number }) => <input aria-label="composer" data-width={width} />,
}));

it("updates popup overrides and falls back to the chat view without remounting the composer", () => {
  const view = render(<XiaozeCopilotPopup width={420} />);
  const composer = screen.getByRole("textbox");
  expect(composer).toHaveAttribute("data-width", "420");
  fireEvent.change(composer, { target: { value: "未发送的输入" } });
  view.rerender(<XiaozeCopilotPopup width={500} />);
  expect(screen.getByRole("textbox")).toBe(composer);
  expect(composer).toHaveAttribute("data-width", "500");
  view.rerender(<XiaozeCopilotPopup />);
  expect(screen.getByRole("textbox")).toHaveValue("未发送的输入");
  expect(composer).toHaveAttribute("data-width", "360");
});
