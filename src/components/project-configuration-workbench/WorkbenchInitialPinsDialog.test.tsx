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

function setup(stored: InitialSharedPin[], seed?: Pick<InitialSharedPin, "resourceId" | "versionId">) {
  let reads = 0;
  const writes: Record<string, unknown>[] = [];
  const api = createApiClient({ baseUrl: "", fetchImpl: async (input, init) => {
    const path = String(input);
    if (path.endsWith("/shared-pins")) {
      if (init?.method === "PUT") {
        writes.push(JSON.parse(String(init.body)));
        return Response.json({ error: { code: "CONFLICT", message: "依赖草稿已更新。" } }, {status: 409});
      }
      reads++;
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
    sharedClient={createSharedDtsiClient(api)} seed={seed} onDismiss={onDismiss} onSaved={onSaved} backgroundSourceDirty={false} />);
  return { writes, onDismiss, onSaved };
}

describe("initial shared DTSI dependencies", () => {
  it("loads a historical pin, changes its version and mount, and preserves selections until a confirmed stale refresh", async () => {
    const {writes, onSaved} = setup([pin]);
    const user = userEvent.setup();
    expect(await screen.findByText(/公共电源 · v1/)).toHaveTextContent("vendor");
    await user.click(screen.getByRole("button", {name: "更改依赖"}));
    const versions = await screen.findByRole("combobox", {name: "已发布版本"});
    await waitFor(() => expect(versions).toBeEnabled());
    await user.click(versions);
    await user.click(screen.getByRole("option", {name: "v2 · 已发布"}));
    fireEvent.change(screen.getByLabelText("挂载目录"), {target: {value: "board/vendor"}});
    await user.click(screen.getByRole("button", {name: "更新此依赖"}));
    fireEvent.change(screen.getByLabelText("修改原因"), {target: {value: "更新供电定义"}});
    await user.click(screen.getByRole("button", {name: "保存依赖"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("依赖草稿已更新");
    expect(writes).toEqual([{ expectedDigest: "d".repeat(64), pins: [{...pin, versionId: later.id, mountPath: "board/vendor"}], reason: "更新供电定义" }]);
    expect(screen.getByRole("list", {name: "直接依赖"})).toHaveTextContent("公共电源 · v2 · board/vendor");
    await user.click(screen.getByRole("button", {name: "重新读取已保存依赖"}));
    await user.click(screen.getByRole("button", {name: "继续编辑"}));
    expect(screen.getByLabelText("修改原因")).toHaveValue("更新供电定义");
    await user.click(screen.getByRole("button", {name: "重新读取已保存依赖"}));
    await user.click(screen.getByRole("button", {name: "放弃并重新读取"}));
    expect(await screen.findByText("尚未选择共享依赖。")).toBeVisible();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("verifies the published seed and waits for explicit staging and saving", async () => {
    const {writes} = setup([], pin);
    const user = userEvent.setup();
    const version = await screen.findByRole("combobox", {name: "已发布版本"});
    expect(version).toHaveAttribute("data-value", pin.versionId);
    expect(writes).toEqual([]);
    expect(screen.getByRole("button", {name: "保存依赖"})).toBeDisabled();
    await user.click(screen.getByRole("button", {name: "添加到依赖列表"}));
    const staged = screen.getByRole("list", {name: "直接依赖"});
    expect(staged).toHaveTextContent("公共电源 · v1 · 资源原路径");
    expect(writes).toEqual([]);
    await user.click(within(staged).getByRole("button", {name: "移除依赖"}));
    expect(screen.getByRole("button", {name: "保存依赖"})).toBeDisabled();
  });
});
