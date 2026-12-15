import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchCommandBar, type WorkbenchCommandBarProps } from "./WorkbenchCommandBar";

afterEach(cleanup);

function bar(overrides: Partial<WorkbenchCommandBarProps> = {}) {
  const props: WorkbenchCommandBarProps = {
    project: { id: "alpha", name: "测试项目", code: "ALPHA", statusLabel: "在研" },
    onLeave: vi.fn(), configSets: [], selectedConfigSet: null, configSetsLoading: false, configSetsError: "",
    onSelectConfigSet: vi.fn(), canAdmin: true, canSyncFile: false, onInspectorToggle: vi.fn(),
    candidateFileInputRef: createRef(), onCandidateFileChange: vi.fn(), pendingAction: null,
    onOpenActivity: vi.fn(), onExportConfigSet: vi.fn(), onSyncFile: vi.fn(), syncLabel: "同步",
    syncBlocked: false, onCreateConfigSet: vi.fn().mockResolvedValue(null), ...overrides
  };
  render(<WorkbenchCommandBar {...props} />);
  return props;
}

describe("WorkbenchCommandBar", () => {
  it("locks an in-flight create, associates validation with the draft and accepts a retry", async () => {
    const user = userEvent.setup();
    let finish!: (message: string) => void;
    const create = vi.fn().mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(null);
    bar({ onCreateConfigSet: create });
    const trigger = screen.getByRole("button", { name: "配置" });
    trigger.focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: "新建配置…" }));
    const dialog = await screen.findByRole("dialog", { name: "新建配置" });
    const input = within(dialog).getByRole("textbox", { name: "配置名称" });
    expect(input).toHaveFocus();
    await user.keyboard("Alpha{Enter}");
    fireEvent.submit(input.closest("form")!);
    await user.keyboard("{Escape}");
    expect(input).toBeDisabled();
    expect(dialog).toHaveFocus();
    expect(create).toHaveBeenCalledExactlyOnceWith("Alpha");
    await act(async () => finish("配置名称已存在"));
    expect(input).toHaveValue("Alpha");
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription("配置名称已存在");
    await user.type(input, "2");
    expect(input).not.toHaveAccessibleDescription();
    await user.keyboard("{Enter}");
    expect(create).toHaveBeenLastCalledWith("Alpha2");
    expect(dialog).not.toBeInTheDocument();
  });

  it("cannot submit from a controlled dialog after administration is revoked", () => {
    const props = bar({ canAdmin: false, createConfigSetOpen: true });
    const input = screen.getByRole("textbox", { name: "配置名称" });
    expect(input).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("当前项目只读，无法创建配置。");
    expect(screen.getByRole("dialog", { name: "新建配置" })).toHaveFocus();
    fireEvent.submit(input.closest("form")!);
    expect(props.onCreateConfigSet).not.toHaveBeenCalled();
  });
});
