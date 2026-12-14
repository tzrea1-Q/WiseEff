import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { WorkbenchCorrectionDialog } from "./WorkbenchCorrectionDialog";

it("moves focus to the reason, invalidates edited previews and submits only the latest path proof", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn(), onSaved = vi.fn();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const preview = (to: string, proofToken: string) => ({ item: {
    proofToken, entryFile: "board.dts", includeSearchPaths: [], overlayOrder: [], diagnostics: [],
    pathCorrection: { from: "old.dtsi", to, references: [], versions: [] }
  } });
  const client = {
    updateSet: vi.fn(), updateBaseline: vi.fn(), appendErratum: vi.fn(),
    listInstances: vi.fn(), previewJson: vi.fn(), applyJson: vi.fn(),
    previewPath: vi.fn().mockResolvedValueOnce(preview("a.dtsi", "a".repeat(64)))
      .mockResolvedValueOnce(preview("b.dtsi", "b".repeat(64))),
    applyPath: vi.fn().mockReturnValue(pending)
  };
  render(<WorkbenchCorrectionDialog target={{ kind: "path", fileName: "old.dtsi", fileId: "file", configSetId: "set" }}
    client={client} onClose={onClose} onSaved={onSaved} />);
  const path = screen.getByRole("textbox", { name: "新路径" });
  expect(path).toHaveFocus();
  await user.clear(path);
  await user.type(path, "a.dtsi{Enter}");
  const reason = await screen.findByRole("textbox", { name: "更正原因" });
  expect(reason).toHaveFocus();
  expect(screen.getByRole("button", { name: "确认更正" })).toBeDisabled();
  await user.type(reason, "修正引用");
  await user.clear(path);
  expect(screen.queryByRole("region", { name: "更正预览" })).not.toBeInTheDocument();
  expect(client.applyPath).not.toHaveBeenCalled();
  await user.type(path, "b.dtsi{Enter}");
  const nextReason = await screen.findByRole("textbox", { name: "更正原因" });
  expect(nextReason).toHaveFocus();
  expect(nextReason).toHaveValue("修正引用");
  const confirm = screen.getByRole("button", { name: "确认更正" });
  expect(confirm).toHaveAttribute("type", "submit");
  expect(confirm).toHaveAttribute("data-primary-action", "true");
  await user.keyboard("{Enter}{Enter}{Escape}");
  expect(nextReason).toBeDisabled();
  expect(confirm).toBeDisabled();
  expect(onClose).not.toHaveBeenCalled();
  expect(client.applyPath).toHaveBeenCalledExactlyOnceWith("set", "file", {
    sourceName: "b.dtsi", reason: "修正引用", proofToken: "b".repeat(64), clientMutationId: expect.any(String)
  });
  expect(onSaved).not.toHaveBeenCalled();
  await act(async () => { finish(); await pending; });
  expect(onSaved).toHaveBeenCalledOnce();
});
