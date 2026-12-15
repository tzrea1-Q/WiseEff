import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CreateDebugParameterDialog } from "@/test/retired-debugging/CreateDebugParameterDialog";

describe("CreateDebugParameterDialog", () => {
  it("resets the draft when reopening and uses the current parameter count", () => {
    const props = {
      isApiMode: true,
      canEdit: true,
      loading: false,
      existingParameters: [{ key: "debug.new_parameter_1" }],
      onCreate: vi.fn(),
      onClose: vi.fn()
    };
    const view = render(<CreateDebugParameterDialog {...props} open />);
    const name = () => screen.getByLabelText("参数名称");
    expect(name()).toHaveValue("new_debug_parameter_2");
    fireEvent.change(name(), { target: { value: "未保存" } });
    view.rerender(<CreateDebugParameterDialog {...props} open={false} />);
    view.rerender(<CreateDebugParameterDialog {...props} open />);
    expect(name()).toHaveValue("new_debug_parameter_2");
    view.rerender(<CreateDebugParameterDialog {...props} existingParameters={[]} open />);
    expect(name()).toHaveValue("new_debug_parameter_1");
  });

  it("renders create dialog fields", () => {
    render(
      <CreateDebugParameterDialog
        open
        isApiMode
        canEdit
        loading={false}
        existingParameters={[]}
        onCreate={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole("dialog", { name: "新增参数" })).toBeInTheDocument();
    expect(screen.getByText("标识信息")).toBeInTheDocument();
    expect(screen.getByLabelText("调试目标值")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "创建" })).toBeInTheDocument();
  });

  it("calls onCreate with default HDC/ADB bindings", () => {
    const onCreate = vi.fn();
    render(
      <CreateDebugParameterDialog
        open
        isApiMode
        canEdit
        loading={false}
        existingParameters={[]}
        onCreate={onCreate}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    expect(onCreate).toHaveBeenCalledTimes(1);
    const createdDraft = onCreate.mock.calls[0][0];
    expect(createdDraft).toMatchObject({
      key: "debug.new_parameter_1",
      valueKind: "scalar",
      valueFormat: "raw",
      normalizationMode: "trim"
    });
    expect(createdDraft.bindings).toHaveLength(2);
    expect(createdDraft.bindings).toEqual([
      expect.objectContaining({ enabled: false, accessMode: "RO", nodePath: "" }),
      expect.objectContaining({ enabled: false, accessMode: "RO", nodePath: "" })
    ]);
    expect(createdDraft.bindings[0].protocol).toBe("hdc");
    expect(createdDraft.bindings[1].protocol).toBe("adb");
  });
});
