import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentInsightBar } from "./AgentInsightBar";

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("AgentInsightBar", () => {
  it("keeps dismissal local when session storage rejects writes", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    render(<AgentInsightBar persistKey="suggestions" items={[{ id: "one", variant: "neutral", headline: "建议内容", actions: [] }]} />);
    fireEvent.click(screen.getByRole("button", { name: "今天先不看" }));
    expect(screen.queryByText("建议内容")).toBeNull();
  });
  it("does not render for an empty item list", () => {
    const { container } = render(<AgentInsightBar items={[]} />);

    expect(container.firstChild).toBeNull();
  });

  it("renders headline, action, and dismiss controls", () => {
    const onAction = vi.fn();
    render(
      <AgentInsightBar
        items={[
          {
            id: "high-risk-orphans",
            variant: "warning",
            headline: "有 2 个高风险闲置参数",
            actions: [{ id: "view", label: "查看闲置参数", onClick: onAction }]
          }
        ]}
      />
    );

    expect(screen.getByText("Agent 建议")).toBeInTheDocument();
    expect(screen.getByText(/高风险闲置参数/)).toBeInTheDocument();
    const action = screen.getByRole("button", { name: "查看闲置参数" });
    expect(action).toHaveClass("insight-action", "insight-action--primary");
    expect(action).toHaveAttribute("data-primary-action", "true");
    fireEvent.click(action);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "今天先不看" })).toHaveClass("insight-action--ghost");
  });

  it("removes a dismissed insight and persists it in session storage", () => {
    render(
      <AgentInsightBar
        persistKey="param-admin-insights"
        items={[
          {
            id: "high-risk-orphans",
            variant: "warning",
            headline: "可关闭洞察",
            actions: []
          }
        ]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "今天先不看" }));

    expect(screen.queryByText("可关闭洞察")).not.toBeInTheDocument();
    expect(sessionStorage.getItem("param-admin-insights")).toContain("high-risk-orphans");
  });
});
