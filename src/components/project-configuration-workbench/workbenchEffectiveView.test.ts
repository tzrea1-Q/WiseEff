import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import type { EffectiveTopologyNode, TopologyTree } from "@/domain/parameter-topology/types";
import { useWorkbenchEffectiveTopology } from "./useWorkbenchEffectiveTopology";
import { effectiveOverrideTargets, effectivePath, resolveEffectiveRead } from "./workbenchEffectiveView";

const context = { projectId: "project", configSetId: "config", revisionId: "rev", principal: "user" };
const node = (locator: string): EffectiveTopologyNode => ({
  locator, id: locator, name: locator, logicalNodeId: locator, parentLogicalNodeId: null, effects: []
});
const tree = (nodes: EffectiveTopologyNode[], projectId = context.projectId): TopologyTree => ({
  projectId, configSetId: context.configSetId, revisionId: context.revisionId, view: "effective", nodes
});
type Read = ParameterTopologyRepository["getTopology"];

describe("effective configuration view", () => {
  it("prioritizes the current members and their retry, while a pinned revision bypasses current metadata", () => {
    const input = {
      route: { currentEffective: true, effectiveRevision: "head" }, apiAvailable: true, canAdmin: false,
      members: { count: 0, loading: true, error: "members", retry: vi.fn() },
      revisions: { loading: true, error: "revisions", retry: vi.fn() }
    };
    expect(resolveEffectiveRead(input)).toEqual({ state: "error", message: "members", retry: input.members.retry });
    const members = { ...input.members, loading: false, error: null };
    expect(resolveEffectiveRead({ ...input, members })).toEqual({ state: "empty", message: "此配置尚无来源文件，请联系项目管理员。" });
    expect(resolveEffectiveRead({ ...input, members: { ...members, count: 1 } }))
      .toEqual({ state: "error", message: "revisions", retry: input.revisions.retry });
    expect(resolveEffectiveRead({ ...input, route: { currentEffective: false, effectiveRevision: "v1" } }))
      .toEqual({ state: "ready", revisionId: "v1" });
  });

  it("orders writable DTS overlays first, preserving source order within each group", () => {
    const member = (fileName: string, values: Partial<DtsConfigSetMemberFile> = {}): DtsConfigSetMemberFile =>
      ({ configSetId: "config", fileId: fileName, fileName, sortOrder: 0, role: "misc", format: "dts", ...values });
    const members = Object.freeze([
      member("z.dts"), member("z.dtso", { role: "overlay" }), member("defs.h"), member("props.hpp"),
      member("preset.json", { format: "json" }), member("platform.dtsi", { platformVersionId: "v" }),
      member("shared.dts", { sharedReference: { referenceId: "ref", resourceId: "lib", versionId: "v",
        version: 1, memberId: "member", digest: "hash", readOnly: true } }),
      member("a.dtsi"), member("a.dtso", { role: "overlay" })
    ]);
    expect(effectiveOverrideTargets(members)).toEqual(["z.dtso", "a.dtso", "z.dts", "a.dtsi"]
      .map(fileName => ({ fileId: fileName, fileName })));
  });

  it("retains focus on scope changes and clears stale source focus on node selection", () => {
    const search = "?revision=r1&node=/bus&property=status&inspector=file&effectiveNode=/old";
    expect(effectivePath("a/b", search, "full")).toBe(
      "/parameter-admin/projects/a%2Fb/configuration?revision=r1&node=%2Fbus&property=status&inspector=file&tab=effective&treeScope=full");
    expect(effectivePath("a/b", search, "managed", { node: "/usb", property: null })).toBe(
      "/parameter-admin/projects/a%2Fb/configuration?revision=r1&node=%2Fusb&tab=effective&treeScope=managed");
    expect(effectivePath("a/b", search, "managed", { node: "/usb", property: "a,b" })).toBe(
      "/parameter-admin/projects/a%2Fb/configuration?revision=r1&node=%2Fusb&property=a%2Cb&tab=effective&treeScope=managed");
  });

  it("reuses a managed node lookup for detail and ancestor resolution across unrelated renders", async () => {
    const device = node("/bus/device");
    device.effects = [{ id: "e", nodeOccurrenceId: "n", propertyOccurrenceId: "p", propertyName: "status", effectKind: "set", sourceOrder: 1 }];
    const detail = { ...device, enablement: { selfEnabled: true, reachable: false, rawStatus: null, rawToken: null,
      override: "unstated" as const, blockingAncestorId: "/bus", blockingAncestorLabel: "/bus" } };
    const nodes = [node("/bus"), device];
    const find = vi.spyOn(nodes, "find");
    const repository = { getTopology: vi.fn<Read>().mockResolvedValueOnce(tree(nodes)).mockResolvedValueOnce(tree([detail])) };
    const { result, rerender } = renderHook(() => useWorkbenchEffectiveTopology(
      { ...context, repository }, "managed", device.locator, "status", false));
    await waitFor(() => expect(result.current.blockingAncestorPath).toBe("/bus"));
    expect(result.current.node).toBe(detail);
    rerender();
    expect(find).toHaveBeenCalledTimes(2);
    expect(repository.getTopology).toHaveBeenCalledTimes(2);
  });

  it("hides a replaced repository immediately and ignores its late response after switching projects", async () => {
    let finish!: (value: TopologyTree) => void;
    const pending = new Promise<TopologyTree>(resolve => { finish = resolve; });
    const original = { getTopology: vi.fn<Read>().mockResolvedValue(tree([node("/old")])) };
    const replacement = { getTopology: vi.fn<Read>().mockReturnValueOnce(pending)
      .mockResolvedValueOnce(tree([node("/"), node("/new")], "next")) };
    const { result, rerender } = renderHook(({ repository, projectId }) =>
      useWorkbenchEffectiveTopology({ ...context, repository, projectId }, "full", null, null, false),
    { initialProps: { repository: original, projectId: context.projectId } });
    await waitFor(() => expect(result.current.nodePath).toBe("/old"));
    const previous = result.current.summary.key;
    rerender({ repository: replacement, projectId: context.projectId });
    expect(result.current.summary.key).not.toBe(previous);
    expect(result.current.node).toBeNull();
    expect(result.current.summary.tree).toBeUndefined();
    rerender({ repository: replacement, projectId: "next" });
    await waitFor(() => expect(result.current.nodePath).toBe("/new"));
    await act(async () => { finish(tree([node("/late")])); await pending; });
    expect(result.current.nodePath).toBe("/new");
    expect(result.current.summary.tree?.projectId).toBe("next");
  });
});
