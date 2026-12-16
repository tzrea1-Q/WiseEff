import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import { createApiClient } from "@/infrastructure/http/apiClient";
import * as intents from "@/infrastructure/http/memberAdditionIntentClient";
import { useWorkbenchMemberIntents } from "./useWorkbenchMemberIntents";
import { useWorkbenchMemberOperations } from "./useWorkbenchMemberOperations";

const scope = { apiMode: true, canAdmin: true, currentUserId: "alice", organizationId: "org", projectId: "p", configSetId: "config" };
const member: DtsConfigSetMemberFile = {
  configSetId: "config", fileId: "file", fileName: "source.dtsi", format: "dts", role: "misc", sortOrder: 0,
  currentVersionId: "current",
  sharedReference: { resourceId: "resource", referenceId: "ref", versionId: "original", version: 1, memberId: "member", digest: "digest", readOnly: true }
};
const key = "wiseeff.shared-switch:alice:org:p:config";
const draft = { versionId: "new", reason: "switch" };

function setup() {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (id: string) => entries.get(id) ?? null,
    setItem: vi.fn((id: string, value: string) => { entries.set(id, value); }),
    removeItem: (id: string) => entries.delete(id)
  };
  vi.stubGlobal("sessionStorage", storage);
  const options = {
    targetMode: "standalone" as const, sourceRevisionId: "rev", resumeSwitch: true,
    returnTo: "/parameter-admin/sources?view=projects", onLocate: vi.fn(), onError: vi.fn(),
    refreshMembers: vi.fn(), refreshSources: vi.fn()
  };
  const view = renderHook((owner: typeof scope) => useWorkbenchMemberOperations(owner, options), { initialProps: scope });
  return { ...view, storage, options };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("workbench member operations", () => {
  it("offers reference edits only once the configuration supports them", () => {
    type TargetMode = Parameters<typeof useWorkbenchMemberOperations>[1]["targetMode"];
    const { result, rerender } = renderHook<ReturnType<typeof useWorkbenchMemberOperations>, TargetMode>(targetMode =>
      useWorkbenchMemberOperations(scope, {
        targetMode, sourceRevisionId: "rev", resumeSwitch: false, returnTo: null,
        onLocate: vi.fn(), onError: vi.fn(), refreshMembers: vi.fn(), refreshSources: vi.fn()
      }), { initialProps: "initial" });
    expect(result.current.actions.onCanonicalAdd).toBeDefined();
    expect(result.current.actions.onSwitchSharedVersion).toBeUndefined();
    expect(result.current.actions.onRemoveSharedReference).toBeUndefined();
    expect(result.current.actions.onConvertShared).toBeUndefined();
    rerender("standalone");
    expect(result.current.actions.onSwitchSharedVersion).toBeDefined();
    expect(result.current.actions.onRemoveSharedReference).toBeDefined();
    expect(result.current.actions.onConvertShared).toBeDefined();
    rerender("platform");
    expect(result.current.actions.onSwitchSharedVersion).toBeUndefined();
  });

  it("keeps conversion, removal and switching mutually exclusive even if the same member is reused", () => {
    const { result, storage, options } = setup();
    act(() => result.current.actions.onConvertShared!(member));
    expect(result.current.dialog?.conversionSource?.configRevisionId).toBe("rev");
    act(() => result.current.actions.onSwitchSharedVersion!(member));
    expect(result.current.dialog?.conversionSource).toBeUndefined();
    expect(result.current.dialog?.switchReference?.versionId).toBe("original");
    act(() => result.current.actions.onRemoveSharedReference!(member));
    expect(result.current.dialog?.switchReference).toBeUndefined();
    expect(result.current.dialog?.removeReference?.resourceId).toBe("resource");
    act(() => result.current.dialog!.onDismiss());
    expect(storage.getItem(key)).toBeNull();
    expect(options.refreshMembers).toHaveBeenCalledOnce();
    expect(result.current.dialog).toBeNull();
  });

  it("saves only the draft before leaving, resumes after returning to the same scope and preserves nested links", () => {
    const { result, rerender, storage, options } = setup();
    act(() => result.current.actions.onSwitchSharedVersion!(member));
    act(() => result.current.dialog!.onRecoverSwitch({
      message: "conflict", sourceName: "shared", resourceId: "resource", versionId: "new",
      line: 98, node: "/i2c@1", property: "charge", identity: true, memberId: "member"
    }, draft));
    expect(result.current.dialog).toBeNull();
    expect(JSON.parse(storage.getItem(key)!)).toMatchObject({ scope: key, draft });
    const [path, line] = options.onLocate.mock.calls[0]!;
    const params = new URL(path, "https://example.org").searchParams;
    expect(line).toBe(98);
    expect(params.get("tab")).toBe("recognition");
    const project = new URL(params.get("projectContext")!, "https://example.org");
    expect(project.searchParams.get("node")).toBe("/i2c@1");
    expect(project.searchParams.get("returnTo")).toBe(options.returnTo);
    expect(project.searchParams.get("sharedSwitch")).toBe("resume");
    rerender({ ...scope, currentUserId: "bob" });
    expect(result.current.dialog).toBeNull();
    rerender(scope);
    expect(result.current.dialog?.switchDraft).toEqual(draft);
    expect(result.current.dialog?.switchReference?.versionId).toBe("original");
  });

  it("does not leave the editor when the draft cannot be saved", () => {
    const { result, storage, options } = setup();
    act(() => result.current.actions.onSwitchSharedVersion!(member));
    act(() => result.current.dialog!.onSwitchDraftChange(draft));
    storage.setItem.mockImplementation(() => { throw Error("quota"); });
    act(() => result.current.dialog!.onRecoverSwitch({ fileId: "file", message: "conflict", sourceName: "local" }, draft));
    expect(options.onError).toHaveBeenCalledOnce();
    expect(options.onLocate).not.toHaveBeenCalled();
    expect(result.current.dialog?.switchDraft).toEqual(draft);
  });

  it("never acknowledges a late registration after returning to the same project", async () => {
    const apiClient = createApiClient({ baseUrl: "" });
    const registered = { id: "intent", projectId: "p", projectName: "project", configSetId: "config",
      configSetName: "config", status: "pending" as const, clientMutationId: "current" };
    let finish!: (value: intents.MemberAdditionIntent) => void;
    const delayed = new Promise<intents.MemberAdditionIntent>(resolve => { finish = resolve; });
    const register = vi.fn().mockReturnValueOnce(delayed).mockResolvedValueOnce(registered);
    const acknowledge = vi.fn().mockResolvedValue(registered);
    vi.spyOn(intents, "createMemberAdditionIntentClient").mockReturnValue({
      register, acknowledge, list: vi.fn(), target: vi.fn(), stop: vi.fn()
    });
    const { result, rerender } = renderHook((projectId: string) => useWorkbenchMemberIntents({ ...scope, apiClient, projectId }), { initialProps: "p" });
    const old = result.current.register("prior", "config");
    rerender("other");
    rerender("p");
    await expect(result.current.register("current", "config")).resolves.toBe("current");
    finish({ ...registered, clientMutationId: "prior" });
    await expect(old).rejects.toThrow("Operation scope changed");
    await act(async () => result.current.callbacks.onOperationResolved());
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith(registered);
    expect(result.current.pending?.focus).toBeUndefined();
  });
});
