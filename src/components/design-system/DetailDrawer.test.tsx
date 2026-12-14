import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "./DesignProvider";
import { DetailDrawer } from "./DetailDrawer";
import { FormDialog } from "./FormDialog";
import { actionStyle } from "./actionStyle";

afterEach(cleanup);

it("keeps the task open while pending and restores focus after the topmost dialog closes", async () => {
  const user = userEvent.setup();
  const dismiss = vi.fn();
  function Task({ pending }: { pending: boolean }) {
    const [open, setOpen] = useState(false);
    const [confirm, setConfirm] = useState(false);
    return <DesignProvider>
      <Button onClick={() => setOpen(true)}>查看</Button>
      {open && <DetailDrawer title="成员资料" description="核对成员的项目职责。" wide pending={pending} onDismiss={() => { dismiss(); setOpen(false); }}
        actions={<Button {...actionStyle("primary")} disabled={pending} onClick={() => setConfirm(true)}>核对</Button>}>
        <FormDialog open={confirm} title="核对职责" saving={false} onDismiss={() => setConfirm(false)}>内容</FormDialog>
      </DetailDrawer>}
    </DesignProvider>;
  }
  const view = render(<Task pending={false} />);
  const trigger = screen.getByRole("button", { name: "查看" });
  await user.click(trigger);
  expect(screen.getByRole("dialog", { name: "成员资料" })).toHaveFocus();
  expect(screen.getByRole("dialog", { name: "成员资料" })).toHaveAccessibleDescription("核对成员的项目职责。");
  const action = screen.getByRole("button", { name: "核对" });
  expect(action).toHaveAttribute("data-primary-action", "true");
  await user.click(action);
  expect(screen.getByRole("dialog", { name: "核对职责" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(action).toHaveFocus();
  view.rerender(<Task pending />);
  expect(screen.getByRole("button", { name: "关闭" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(dismiss).not.toHaveBeenCalled();
  view.rerender(<Task pending={false} />);
  await user.keyboard("{Escape}");
  expect(dismiss).toHaveBeenCalledOnce();
  expect(trigger).toHaveFocus();
});
