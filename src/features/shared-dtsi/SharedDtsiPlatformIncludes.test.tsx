import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { SharedDtsiPlatformInclude } from "@wiseeff/dto-schemas";
import { readSharedDtsiDiagnostics, SharedDtsiDiagnostics } from "./SharedDtsiDiagnostics";
import { SharedDtsiPlatformIncludes } from "./SharedDtsiPlatformIncludes";

const include: SharedDtsiPlatformInclude = {
  memberId: "22222222-2222-4222-8222-222222222222",
  sourceName: "display.dtsi", directive: "/include/", target: "dpu_mediadfx.dtsi", quoted: true,
  offset: 0, line: 1, column: 1,
};

it("allows a writer to acknowledge individual diagnosed occurrences of their own draft member", async () => {
  const user = userEvent.setup(), onProvide = vi.fn();
  const other = {...include, line: 3, offset: 40};
  const diagnostic = {sourceName: include.sourceName, line: 1, column: 1, message: "缺少依赖文件"};
  const diagnostics = readSharedDtsiDiagnostics([
    {...diagnostic, platformInclude: include},
    {...diagnostic, line: 3, platformInclude: other},
    {...diagnostic, message: "其他检查错误"},
    {...diagnostic, platformInclude: {...include, target: []}},
    {...diagnostic, platformInclude: {...include, memberId: "33333333-3333-4333-8333-333333333333"}},
    {...diagnostic, platformInclude: include, source: {resourceId: "dependency", versionId: "pinned", memberId: include.memberId}},
  ]);
  const props = {diagnostics, members: [{id: include.memberId, sourceName: include.sourceName}], sourceHref: () => "/",
    onLocate: vi.fn(), onProvide};
  const view = render(<SharedDtsiDiagnostics {...props} />);
  expect(screen.getAllByRole("button", {name: /标记为由平台提供/u})).toHaveLength(2);
  await user.click(screen.getByRole("button", {name: /display\.dtsi:3:1 的 dpu_mediadfx/u}));
  expect(onProvide).toHaveBeenCalledWith(other);
  view.rerender(<SharedDtsiDiagnostics {...props} platformIncludes={[other]} />);
  expect(screen.getAllByRole("button", {name: /标记为由平台提供/u})).toHaveLength(1);
  expect(screen.getByText("已标记由平台提供，请重新检查。")).toBeVisible();
  view.rerender(<SharedDtsiDiagnostics {...props} onProvide={undefined} />);
  expect(screen.queryByRole("button", {name: /标记为由平台提供/u})).not.toBeInTheDocument();
});

it("preserves directive spelling and shows the originating line for each declaration", async () => {
  const onRemove = vi.fn(), user = userEvent.setup();
  const other: SharedDtsiPlatformInclude = {...include, line: 2, offset: 30, directive: "#include", quoted: false};
  const view = render(<SharedDtsiPlatformIncludes includes={[include, other]} onRemove={onRemove} />);
  const rows = screen.getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent('/include/ "dpu_mediadfx.dtsi"');
  expect(rows[1]).toHaveTextContent("#include <dpu_mediadfx.dtsi>");
  await user.click(within(rows[1]!).getByRole("button", {name: /撤销 display\.dtsi:2:1/u}));
  expect(onRemove).toHaveBeenCalledWith(other);
  view.rerender(<SharedDtsiPlatformIncludes includes={[include]} sourceHref={input => `?member=${input.memberId}&line=${input.line}`} />);
  expect(screen.getByRole("link", {name: "display.dtsi:1:1"})).toHaveAttribute("href", `?member=${include.memberId}&line=1`);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
