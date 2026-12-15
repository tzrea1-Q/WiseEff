import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button, Form, Input, Select, theme } from "antd";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SettingsFormPage } from "@/components/layout/SettingsFormPage";
import { DesignProvider } from "./DesignProvider";

function Sample() {
  const { token } = theme.useToken();
  return <Button data-surface={token.colorBgContainer} data-large={token.controlHeightLG}
    data-density={[token.fontSize, token.fontSizeSM, token.controlHeight, token.controlHeightSM].join("/")}>保存</Button>;
}

describe("design theme", () => {
  it("uses the default density for static editor markup without a document", () => {
    vi.stubGlobal("document", undefined);
    try {
      expect(renderToStaticMarkup(<DesignProvider><Sample /></DesignProvider>)).toContain('data-density="13/12/32/28"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("scopes the save bar to the migrated form and keeps its submit and discard contract", () => {
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const props = { dirty: true, onSave, onDiscard };
    render(<>
      <SettingsFormPage {...props} label="其他设置">外部</SettingsFormPage>
      <DesignProvider><SettingsFormPage {...props} label="组织设置">内部</SettingsFormPage></DesignProvider>
    </>);
    const inside = within(screen.getByRole("form", { name: "组织设置" }));
    const outside = within(screen.getByRole("form", { name: "其他设置" }));
    expect(outside.getByRole("button", { name: "保存" })).not.toHaveClass("we-ant-btn");
    const save = inside.getByRole("button", { name: "保存" });
    expect(save).toHaveClass("we-ant-btn");
    expect(save).toHaveAttribute("data-primary-action", "true");
    fireEvent.click(inside.getByRole("button", { name: "放弃" }));
    expect(onDiscard).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("keeps a controlled picker in the dialog and forwards a single form submit", async () => {
    const select = vi.fn();
    const save = vi.fn();
    render(<DesignProvider>
      <ModalDialog open className="modal-card">
        {({ titleId }) => <>
          <h3 id={titleId}>编辑项目</h3>
          <Form onFinish={save}>
            <Form.Item label="项目" htmlFor="project">
              <Input id="project" value="示例" readOnly />
            </Form.Item>
            <Select aria-label="阶段" value="open" onChange={select} virtual={false}
              options={[{ value: "open", label: "在研" }, { value: "closed", label: "归档" }]} />
            <Button htmlType="submit">保存</Button>
          </Form>
        </>}
      </ModalDialog>
    </DesignProvider>);
    const dialog = within(screen.getByRole("dialog", { name: "编辑项目" }));
    expect(dialog.getByLabelText("项目")).toHaveValue("示例");
    fireEvent.keyDown(dialog.getByRole("combobox"), { key: "ArrowDown", keyCode: 40 });
    fireEvent.click(await dialog.findByRole("option", { name: "归档" }));
    expect(select).toHaveBeenCalledWith("closed", expect.objectContaining({ value: "closed" }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });

  it("follows the existing theme and preserves focus without affecting siblings", async () => {
    const root = document.documentElement;
    const previous = root.className;
    const style = document.createElement("style");
    style.textContent = ":root { --surface: white } :root.dark { --surface: black }";
    document.head.append(style);
    try {
      root.classList.remove("dark");
      render(<><DesignProvider><DesignProvider><Sample /></DesignProvider></DesignProvider><Sample /></>);
      const [inside, outside] = screen.getAllByRole("button");
      expect(inside).toHaveAttribute("data-density", "13/12/32/28");
      expect(inside).toHaveAccessibleName("保存");
      expect(inside).toHaveAttribute("data-large", "36");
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
