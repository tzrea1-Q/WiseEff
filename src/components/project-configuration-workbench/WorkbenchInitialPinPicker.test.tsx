import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import type { InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchInitialPinPicker } from "./WorkbenchInitialPinPicker";

const pinnedId = "a0000000-0000-4000-8000-000000000001";
const availableId = "a0000000-0000-4000-8000-000000000002";
const nextResourceId = "a0000000-0000-4000-8000-000000000003";
const versionId = "b0000000-0000-4000-8000-000000000002";
const version = { id: versionId, resourceId: availableId, version: 2, name: "新资源", changeDescription: "发布", digest: "a", createdAt: "today", createdByUserId: "admin" };
const detail = { resourceId: availableId, name: "新资源", updatedAt: "today", state: "active", draftRevision: null, currentVersion: version };
const member = { id: versionId, sourceName: "power.dtsi", checksum: "fixed", sizeBytes: 5 };

function setup(seed?: { resourceId: string; versionId: string }, existing?: InitialSharedPin) {
  let resolveOldSearch!: (response: Response) => void;
  const oldSearch = new Promise<Response>(resolve => { resolveOldSearch = resolve; });
  let pageAttempts = 0;
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://wiseeff.test");
    if (url.pathname.endsWith("/detail")) return Response.json({item: detail});
    if (url.pathname.endsWith(`/versions/${versionId}`)) return Response.json({item: {...version, members: [{...member, content: "/ {};"}],
      manifest: {schemaVersion: "shared-dtsi/v1", members: [{...member, role: "include"}], externalReferences: []}}});
    if (url.pathname.endsWith("/versions")) {
      if (!Number(url.searchParams.get("offset"))) return Response.json({items: [version], total: 21});
      if (++pageAttempts === 1) throw new Error("暂时无法读取");
      return Response.json({items: [], total: 21});
    }
    expect(url.searchParams.get("exclude")).toBe(pinnedId);
    if (!seed && !url.searchParams.get("q")) return oldSearch;
    const resource = {...detail, sourceName: member.sourceName};
    return Response.json({items: [resource, {...resource, resourceId: nextResourceId, name: "另一资源"},
      {...resource, resourceId: pinnedId, name: "已添加资源"}], total: 3});
  });
  const onStage = vi.fn(), onPending = vi.fn();
  render(<WorkbenchInitialPinPicker client={createSharedDtsiClient(createApiClient({baseUrl: "", fetchImpl}))}
    seed={seed} editing={Boolean(existing)} pins={[existing ?? {resourceId: pinnedId, versionId, mountPath: "stored"}]}
    onStage={onStage} onPending={onPending} onCancel={vi.fn()} />);
  return { onStage, onPending, resolveOldSearch };
}

it("ignores stale search results and excludes pinned resources without preselecting a version", async () => {
  const { onPending, resolveOldSearch } = setup();
  const search = screen.getByLabelText("搜索共享资源");
  expect(search).toHaveFocus();
  fireEvent.change(search, {target: {value: "新"}});
  const resources = screen.getByLabelText("共享资源");
  await waitFor(() => expect(resources).toBeEnabled());
  await act(async () => resolveOldSearch(Response.json({items: [], total: 0})));
  expect(onPending).toHaveBeenLastCalledWith(false);
  resources.focus();
  fireEvent.keyDown(resources, {key: "Enter"});
  expect(screen.queryByText("已添加资源")).toBeNull();
  fireEvent.keyDown(within(document.querySelector<HTMLElement>('[role="listbox"]')!).getByText("新资源"), {key: "Enter"});
  const versions = screen.getByLabelText("已发布版本");
  const stage = screen.getByRole("button", { name: "添加到依赖列表" });
  expect(versions).toHaveAttribute("data-value", "");
  expect(stage).toBeDisabled();
  const mount = screen.getByLabelText("挂载目录");
  fireEvent.change(mount, {target: {value: "board/vendor"}});
  fireEvent.keyDown(resources, {key: "Enter"});
  fireEvent.keyDown(within(document.querySelector<HTMLElement>('[role="listbox"]')!).getByText("另一资源"), {key: "Enter"});
  expect(mount).toHaveValue("");
  expect(stage).toBeDisabled();
});

it("preserves the linked version and mount through page retries until explicit staging", async () => {
  const { onStage } = setup({resourceId: availableId, versionId},
    {resourceId: availableId, versionId: "b0000000-0000-4000-8000-000000000001", mountPath: "stored"});
  const versions = await screen.findByLabelText("已发布版本");
  const stage = screen.getByRole("button", { name: "更新此依赖" });
  expect(versions).toHaveAttribute("data-value", versionId);
  expect(onStage).not.toHaveBeenCalled();
  const mount = screen.getByLabelText("挂载目录");
  expect(mount).toHaveValue("stored");
  expect(mount).toHaveFocus();
  expect(stage).toBeEnabled();
  fireEvent.change(mount, {target: {value: "../outside"}});
  expect(mount).toBeInvalid();
  expect(mount).toHaveAccessibleDescription(/请填写相对目录/);
  expect(stage).toBeDisabled();
  fireEvent.change(mount, {target: {value: "board/vendor"}});
  expect(mount).toBeValid();
  fireEvent.click(await screen.findByRole("button", { name: "较早版本" }));
  fireEvent.click(await screen.findByRole("button", { name: "重试读取版本" }));
  await screen.findByText(/本页没有可选的已发布版本/);
  expect(versions).toHaveAttribute("data-value", versionId);
  expect(mount).toHaveValue("board/vendor");
  fireEvent.click(stage);
  expect(onStage).toHaveBeenCalledWith({resourceId: availableId, versionId, mountPath: "board/vendor"}, "新资源 · v2");
});

it("requires a change before staging an edit of the stored pin", async () => {
  setup({resourceId: availableId, versionId}, {resourceId: availableId, versionId, mountPath: "stored"});
  await screen.findByLabelText("已发布版本");
  const stage = screen.getByRole("button", { name: "更新此依赖" });
  expect(stage).toBeDisabled();
  fireEvent.change(screen.getByLabelText("挂载目录"), {target: {value: "moved"}});
  expect(stage).toBeEnabled();
});
