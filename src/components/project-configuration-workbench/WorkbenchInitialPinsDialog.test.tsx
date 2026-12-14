import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { createInitialConfigurationClient, type InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchInitialPinsDialog } from "./WorkbenchInitialPinsDialog";

const pin = { resourceId: "a0000000-0000-4000-8000-000000000001", versionId: "b0000000-0000-4000-8000-000000000001", mountPath: "vendor" };
const version = { id: pin.versionId, resourceId: pin.resourceId, version: 1, name: "公共电源", changeDescription: "已发布", digest: "a", createdAt: "today", createdByUserId: "admin" };
const later = { ...version, id: "b0000000-0000-4000-8000-000000000002", version: 2 };
const detail = { resourceId: pin.resourceId, name: "公共电源", updatedAt: "today", state: "active", draftRevision: null, currentVersion: later };

function setup(stored: InitialSharedPin[], options: {
  seed?: Pick<InitialSharedPin, "resourceId" | "versionId">;
  conflictReason?: string;
  failReload?: boolean;
  alreadyInitialized?: boolean;
} = {}) {
  let reads = 0;
  const writes: Record<string, unknown>[] = [];
  const api = createApiClient({ baseUrl: "", fetchImpl: async (input, init) => {
    const path = String(input);
    if (path.endsWith("/shared-pins")) {
      if (init?.method === "PUT") {
        writes.push(JSON.parse(String(init.body)));
        return Response.json({ error: { code: "CONFLICT", message: options.conflictReason ? "依赖草稿已更新。" : "请调整挂载目录。",
          details: { reason: options.conflictReason } } }, {status: 409});
      }
      reads++;
      if (options.alreadyInitialized) return Response.json({ error: { code: "CONFLICT", message: "配置已建立修订，请刷新后通过配置组成管理共享引用。",
        details: { reason: "initial-configuration-already-initialized" } } }, {status: 409});
      if (reads === 2 && options.failReload) return Response.json({ error: { code: "INTERNAL_ERROR" } }, {status: 500});
      return Response.json({ item: { pins: reads === 1 ? stored : [], digest: "d".repeat(64) } });
    }
    if (path.endsWith("/detail")) return Response.json({ item: detail });
    if (path.endsWith("/versions/" + version.id)) return Response.json({ item: { ...version,
      members: [{id: version.id, sourceName: "power.dtsi", checksum: "fixed", sizeBytes: 5, content: "/ {};"}],
      manifest: {schemaVersion: "shared-dtsi/v1", members: [{id: version.id, sourceName: "power.dtsi", checksum: "fixed", sizeBytes: 5, role: "include"}], externalReferences: []} } });
    if (path.includes("/versions?")) return Response.json({ items: [later, version], total: 2 });
    return Response.json({ items: [{ ...detail, sourceName: "power.dtsi" }], total: 1 });
  }});
  const onDismiss = vi.fn(), onSaved = vi.fn();
  render(<WorkbenchInitialPinsDialog projectId="project" configSetId="config" configName="默认配置" client={createInitialConfigurationClient(api)}
    sharedClient={createSharedDtsiClient(api)} seed={options.seed} onDismiss={onDismiss} onSaved={onSaved} backgroundSourceDirty={false} />);
  return { writes, onDismiss, onSaved };
}

describe("initial shared DTSI dependencies", () => {
  it("loads a historical pin, changes its version and mount, and preserves selections until a confirmed stale refresh", async () => {
    const {writes, onSaved} = setup([pin], { conflictReason: "initial-shared-pins-stale", failReload: true });
    const user = userEvent.setup();
    expect(await screen.findByText("公共电源 · v1")).toBeVisible();
    expect(screen.getByRole("list", {name: "直接依赖"})).toHaveTextContent("vendor");
    fireEvent.click(screen.getByRole("button", {name: "更改依赖"}));
    const versions = await screen.findByRole("combobox", {name: "已发布版本"});
    await waitFor(() => expect(versions).toBeEnabled());
    await user.click(versions);
    await user.click(screen.getByRole("option", {name: "v2 · 已发布"}));
    fireEvent.change(screen.getByLabelText("挂载目录"), {target: {value: "board/vendor"}});
    fireEvent.click(screen.getByRole("button", {name: "更新此依赖"}));
    expect(screen.getByRole("button", {name: "更改依赖"})).toHaveFocus();
    fireEvent.change(screen.getByLabelText("修改原因"), {target: {value: "更新供电定义"}});
    fireEvent.click(screen.getByRole("button", {name: "保存依赖"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("依赖草稿已更新");
    expect(screen.getByRole("button", { name: "重新读取已保存依赖" })).toHaveFocus();
    expect(writes).toEqual([{ expectedDigest: "d".repeat(64), pins: [{...pin, versionId: later.id, mountPath: "board/vendor"}], reason: "更新供电定义" }]);
    expect(screen.getByRole("list", {name: "直接依赖"})).toHaveTextContent("公共电源 · v2");
    expect(screen.getByText("board/vendor")).toBeVisible();
    expect(screen.getByRole("button", { name: "保存依赖" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", {name: "重新读取已保存依赖"}));
    fireEvent.click(screen.getByRole("button", {name: "继续编辑"}));
    expect(screen.getByLabelText("修改原因")).toHaveValue("更新供电定义");
    fireEvent.click(screen.getByRole("button", {name: "重新读取已保存依赖"}));
    fireEvent.click(screen.getByRole("button", {name: "放弃并重新读取"}));
    expect(await screen.findByText("无法读取初始化共享依赖。")).toBeVisible();
    expect(screen.getByRole("button", { name: "重试读取依赖" })).toHaveFocus();
    expect(screen.getByLabelText("修改原因")).toHaveValue("更新供电定义");
    expect(screen.getByText("board/vendor")).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name: "重试读取依赖"}));
    fireEvent.click(screen.getByRole("button", {name: "放弃并重新读取"}));
    expect(await screen.findByText("尚未选择共享依赖。")).toBeVisible();
    expect(screen.getByLabelText("修改原因")).toHaveValue("");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("verifies the published seed and waits for explicit staging and saving", async () => {
    const {writes} = setup([], { seed: pin });
    const user = userEvent.setup();
    const version = await screen.findByRole("combobox", {name: "已发布版本"});
    expect(version).toHaveAttribute("data-value", pin.versionId);
    expect(writes).toEqual([]);
    expect(screen.getByRole("button", {name: "保存依赖"})).toBeDisabled();
    await user.click(screen.getByRole("button", {name: "添加到依赖列表"}));
    const staged = screen.getByRole("list", {name: "直接依赖"});
    expect(staged).toHaveTextContent("公共电源 · v1");
    expect(staged).toHaveTextContent("资源原路径");
    expect(writes).toEqual([]);
    await user.click(within(staged).getByRole("button", {name: "移除依赖"}));
    expect(screen.getByRole("button", {name: "保存依赖"})).toBeDisabled();
  });

  it("ignores an unopened or search-only picker and protects a reason entered without any staged pins", async () => {
    const {onDismiss, writes} = setup([]);
    const user = userEvent.setup();
    const add = await screen.findByRole("button", {name: "添加依赖"});
    expect(screen.queryByRole("combobox", {name: "共享资源"})).not.toBeInTheDocument();
    await user.click(add);
    await user.type(screen.getByRole("searchbox", {name: "搜索共享资源"}), "电源");
    await user.keyboard("{Escape}");
    expect(onDismiss).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("修改原因"), {target: {value: "保留已填写的原因"}});
    await user.click(screen.getByRole("button", {name: "关闭"}));
    await user.click(screen.getByRole("button", {name: "继续编辑"}));
    expect(screen.getByLabelText("修改原因")).toHaveValue("保留已填写的原因");
    expect(screen.getByRole("button", {name: "关闭"})).toHaveFocus();
    expect(writes).toEqual([]);
  });

  it("keeps path conflicts editable without offering a destructive reload", async () => {
    const {writes} = setup([pin]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", {name: "移除依赖"}));
    expect(screen.getByRole("button", {name: "添加依赖"})).toHaveFocus();
    fireEvent.change(screen.getByLabelText("修改原因"), {target: {value: "核对配置"}});
    const save = screen.getByRole("button", {name: "保存依赖"});
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("请调整挂载目录。");
    expect(save).toHaveFocus();
    expect(screen.queryByRole("button", {name: "重新读取已保存依赖"})).not.toBeInTheDocument();
    expect(screen.getByRole("button", {name: "添加依赖"})).toBeEnabled();
    expect(save).toBeEnabled();
    expect(writes).toHaveLength(1);
  });

  it("offers close instead of retry when the configuration already has a revision", async () => {
    setup([], { alreadyInitialized: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("配置已建立修订");
    expect(screen.getByRole("button", {name: "关闭"})).toHaveFocus();
    expect(screen.queryByRole("button", {name: "重试读取依赖"})).not.toBeInTheDocument();
    expect(screen.getByRole("button", {name: "保存依赖"})).toBeDisabled();
  });
});
