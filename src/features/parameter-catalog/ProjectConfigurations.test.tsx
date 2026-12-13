import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProjectPlatformProvider } from "@/components/common/ProjectTree";
import { expect, it, vi } from "vitest";
import { createMockParameterCatalogRepository } from "@/application/parameter-catalog/mockAdapter";
import type { CatalogProjectConfigurationsResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { ProjectConfigurations } from "./ProjectConfigurations";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function response(projectName: string, value: string): CatalogProjectConfigurationsResponse {
  return { summary: { configuredProjectCount: 1, configuredInstanceCount: 1 }, totalCount: 1, readAt: "2026-11-05T00:00:00.000Z", nextCursor: null, continuedProjectId: null,
    selected: null, items: [{ kind: "instance", bindingId: projectName, projectId: projectName, projectName,
      configSetId: "set", configSetName: "配置集", sourceOccurrenceId: "source", sourceFormat: "dts",
      fileId: "file", fileVersionId: "version", fileName: "board.dts", sourceLocator: { propertyName: "limit" }, sourceLocation: "/charger · limit",
      currentValueId: "value", definitionRevisionId: "revision", definitionRevisionNumber: "1", effectiveRevisionId: "revision",
      unit: null, definitionLifecycle: "active", valueState: "present", valueKind: "number", valuePreview: value, valuePreviewTruncated: false }] };
}

it("groups only the current page and preserves continuation and instance handoff when folding platforms", async () => {
  const data = response("甲", "42");
  data.items.push(...response("乙", "43").items, ...response("丙", "44").items);
  data.projects = [{ id: "甲", name: "甲", platformNames: ["南昌"] }, { id: "乙", name: "乙", platformNames: [] }, { id: "丙", name: "丙" }];
  data.continuedProjectId = "甲";
  data.nextCursor = "next";
  data.totalCount = 4;
  data.summary = { configuredProjectCount: 4, configuredInstanceCount: 4 };
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn().mockResolvedValue(data) };
  const onOpenProject = vi.fn();
  render(<ProjectPlatformProvider projects={[
    { id: "乙", platformNames: ["旧平台"] },
    { id: "丙", platformNames: ["南昌"] }, { id: "丁", platformNames: ["其他平台"] }
  ]}>
    <ProjectConfigurations repository={repository} definitionId="definition" onChange={() => {}} onOpenProject={onOpenProject} />
  </ProjectPlatformProvider>);
  const group = await screen.findByRole("group", { name: "南昌" });
  expect(within(group).getByRole("heading", { name: "甲（续）" })).toBeVisible();
  expect(within(group).getByRole("heading", { name: "丙" })).toBeVisible();
  expect(screen.queryByText("其他平台")).not.toBeInTheDocument();
  expect(screen.queryByText("旧平台")).not.toBeInTheDocument();
  fireEvent.click(within(group).getByRole("button", { name: /南昌/ }));
  expect(screen.queryByText("甲（续）")).not.toBeInTheDocument();
  const unbound = screen.getByRole("group", { name: "未绑定平台" });
  fireEvent.click(within(unbound).getByRole("button", { name: /在项目中打开/ }));
  expect(onOpenProject).toHaveBeenCalledWith(expect.objectContaining({ projectId: "乙", bindingId: "乙" }));
  expect(repository.getProjectConfigurations).toHaveBeenCalledOnce();
});

it("clears the prior Organization and ignores its delayed response after switching", async () => {
  const previous = deferred<CatalogProjectConfigurationsResponse>();
  const current = deferred<CatalogProjectConfigurationsResponse>();
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn()
    .mockResolvedValueOnce(response("旧项目", "旧值"))
    .mockReturnValueOnce(previous.promise)
    .mockReturnValueOnce(current.promise) };
  const view = render(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" onChange={() => {}} />);
  expect(await screen.findByText("旧值")).toBeVisible();
  expect(screen.getByText(/已配置实例 1/)).toBeVisible();
  view.rerender(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" selectedId="selection" onChange={() => {}} />);
  view.rerender(<ProjectConfigurations repository={repository} organizationId="org-b" definitionId="definition" onChange={() => {}} />);
  expect(screen.queryByText("旧值")).not.toBeInTheDocument();
  expect(screen.queryByText(/已配置实例 1/)).not.toBeInTheDocument();
  await act(async () => previous.resolve(response("迟到的旧项目", "迟到的旧值")));
  expect(screen.queryByText("迟到的旧值")).not.toBeInTheDocument();
  await act(async () => current.resolve(response("新项目", "新值")));
  expect(screen.getByText("新值")).toBeVisible();
  expect(screen.queryByText("旧值")).not.toBeInTheDocument();
});

it("explains a stale page and lets the reader restart from the first page", async () => {
  const onChange = vi.fn();
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn()
    .mockRejectedValue(new WiseEffApiError("VALIDATION_FAILED", "stale", { reason: "invalid-cursor" }, "request")) };
  render(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" cursor="old" onChange={onChange} />);
  expect(await screen.findByText(/项目配置已变化/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "返回第一页" }));
  expect(onChange).toHaveBeenCalledWith({ instance: null, instanceCursor: null });
});

it("allows resetting a project filter that is unavailable in the current Organization", async () => {
  const onChange = vi.fn();
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn()
    .mockRejectedValue(new WiseEffApiError("NOT_FOUND", "missing", { reason: "invalid-filter" }, "request")) };
  render(<ProjectConfigurations repository={repository} organizationId="org-b" definitionId="definition" projectId="old-project" onChange={onChange} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("所选项目或配置集在当前可查看范围内不可用");
  fireEvent.click(screen.getByRole("button", { name: "重置项目和配置集" }));
  expect(onChange).toHaveBeenCalledWith({ configProjectId: null, configSetId: null, instanceCursor: null });
});

it("labels a DTS boolean as present even when its source value has no text", async () => {
  const data = response("项目", "");
  if (data.items[0]?.kind !== "instance") throw new Error("Expected an instance");
  data.items[0].valueKind = "boolean";
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn().mockResolvedValue(data) };
  render(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" onChange={() => {}} />);
  expect(await screen.findByText("当前可查看范围")).toBeVisible();
  expect(await screen.findByText("存在")).toBeVisible();
});

it("opens the exact project and configuration set from an instance row", async () => {
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn().mockResolvedValue(response("项目", "42")) };
  const onOpenProject = vi.fn();
  render(<ProjectConfigurations repository={repository} definitionId="definition" onChange={() => {}} onOpenProject={onOpenProject} />);
  fireEvent.click(await screen.findByRole("button", { name: "在项目中打开 board.dts /charger · limit" }));
  expect(onOpenProject).toHaveBeenCalledWith(expect.objectContaining({ bindingId: "项目", projectId: "项目", configSetId: "set" }));
});

it("copies the selected full source exactly and keeps it available after clipboard failure", async () => {
  const data = response("项目", "truncated");
  const item = data.items[0];
  if (item?.kind !== "instance") throw new Error("Expected an instance");
  data.selected = { ...item, rawValue: '"long\\nvalue"\nsecond line\n' };
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce();
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn().mockResolvedValue(data) };
  render(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" selectedId="项目" onChange={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "复制完整原值" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("复制失败");
  expect(screen.getByRole("region", { name: "选中的完整值" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "复制完整原值" }));
  await waitFor(() => expect(write).toHaveBeenLastCalledWith('"long\\nvalue"\nsecond line\n'));
  expect(await screen.findByRole("status")).toHaveTextContent("已复制");
  write.mockRestore();
});

it("hides a previously selected value as soon as the read context changes", async () => {
  const first = response("项目", "preview");
  const item = first.items[0];
  if (item?.kind !== "instance") throw new Error("Expected an instance");
  first.selected = { ...item, rawValue: "old source" };
  const next = deferred<CatalogProjectConfigurationsResponse>();
  const repository = { ...createMockParameterCatalogRepository(), getProjectConfigurations: vi.fn().mockResolvedValueOnce(first).mockReturnValueOnce(next.promise) };
  const view = render(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" selectedId="项目" onChange={() => {}} />);
  expect(await screen.findByText("old source")).toBeVisible();
  view.rerender(<ProjectConfigurations repository={repository} organizationId="org-a" definitionId="definition" selectedId="other" onChange={() => {}} />);
  expect(screen.queryByText("old source")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "复制完整原值" })).not.toBeInTheDocument();
});
