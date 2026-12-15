import { describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { SectionError, SectionEmpty, SectionSkeleton } from "./SectionState";
import { EmptyState } from "@/workbenchUi";

describe("SectionState", () => {
  it("skeleton exposes busy status", () => {
    render(<SectionSkeleton label="加载趋势" />);
    expect(screen.getByRole("status")).toHaveTextContent("加载趋势");
  });

  it("empty shows guidance", () => {
    render(<SectionEmpty message="暂无数据" />);
    expect(screen.getByText("暂无数据")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("keeps one useful empty-state action and the shared icon", () => {
    const onAction = vi.fn();
    const { container } = render(<SectionEmpty title="暂无项目" message="请先创建项目。" actionLabel="新建项目" onAction={onAction} />);
    expect(container.querySelector('[data-slot="empty-title"]')).toHaveTextContent("暂无项目");
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container.querySelector("p")).toHaveTextContent(/^请先创建项目。$/);
    expect(container.querySelector('[data-slot="empty-icon"] svg')).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    expect(onAction).toHaveBeenCalledOnce();
  });

  it("error triggers retry", () => {
    const onRetry = vi.fn();
    render(<SectionError message="加载失败" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps the workbench empty layout and announces its guidance once", () => {
    const { container } = render(<EmptyState text="请选择其他项目" />);
    expect(container.querySelector(".empty-state")).toHaveTextContent("暂无内容");
    expect(screen.getByRole("status")).toHaveTextContent("请选择其他项目");
  });

  it("blocks repeat retries, keeps focus and lets the user retry after rejection", async () => {
    let reject!: (error: Error) => void;
    const request = new Promise<void>((_, fail) => { reject = fail; });
    const onRetry = vi.fn().mockReturnValueOnce(request).mockResolvedValueOnce(undefined);
    render(<SectionError message="加载失败" detail="加载失败" onRetry={onRetry} />);
    expect(screen.getAllByText("加载失败")).toHaveLength(1);
    const button = screen.getByRole("button", { name: "重试" });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onRetry).toHaveBeenCalledOnce();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleName("正在重试…");
    await act(async () => reject(new Error("raw service response")));
    expect(screen.getByRole("alert")).toHaveTextContent("重试未成功");
    expect(screen.getByRole("alert")).not.toHaveTextContent("raw service response");
    expect(button).toHaveFocus();
    await act(async () => { fireEvent.click(button); });
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(button).toHaveAccessibleName("重试");
    expect(screen.queryByText(/重试未成功/)).not.toBeInTheDocument();
  });
});
