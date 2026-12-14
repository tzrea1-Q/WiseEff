import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { WorkbenchIncludeResolutions } from "./WorkbenchIncludeResolutions";

it("pages large include lists without submitting the parent form and resets the page when filtering", async () => {
  const user = userEvent.setup();
  const items = Array.from({ length: 3000 }, (_, index) => ({
    entryFile: "root.dts", sourceName: "board.dtsi", line: index + 1,
    requestedPath: "pin.dtsi", targetSourceName: `pins/${index + 1}.dtsi`,
    origin: "project" as const, targetFileId: "file", targetFileVersionId: "frozen"
  }));
  const submit = vi.fn();
  render(<form onSubmit={event => { event.preventDefault(); submit(); }}>
    <WorkbenchIncludeResolutions items={items} expanded />
  </form>);
  expect(screen.getAllByRole("row")).toHaveLength(31);
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  const next = screen.getByRole("button", { name: "下一页" });
  expect(next).toHaveAttribute("type", "button");
  next.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("pins/31.dtsi")).toBeVisible();
  expect(screen.queryByText("pins/1.dtsi")).not.toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "筛选实际引用来源" });
  await user.type(search, "3000");
  expect(screen.getByText("pins/3000.dtsi")).toBeVisible();
  expect(screen.getAllByRole("row")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "清空输入" }));
  expect(search).toHaveFocus();
  expect(screen.getByText("pins/1.dtsi")).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
});
