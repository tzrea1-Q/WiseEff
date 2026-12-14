import { createRef } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WorkbenchSourceTree, type WorkbenchSourceTreeProps } from "./WorkbenchSourceTree";

function sourceTree(count: number): WorkbenchSourceTreeProps {
  const members = Array.from({ length: count }, (_, i) => ({
    configSetId: "set", fileId: "file-" + i, fileName: "board/" + i + ".dtsi",
    role: "misc" as const, sortOrder: i, format: "dts" as const, currentVersionNumber: 1
  }));
  return {
    treeRegionRef: createRef(), searchInputRef: createRef(),
    selectedConfigSet: { id: "set", name: "default", organizationId: "org", projectId: "project", createdAt: "", updatedAt: "" },
    selectedMembers: members, selectedMember: members[0]!, onSelectMember: vi.fn(),
    searchDraft: "", searchHits: [], searchError: "", searchLoading: false, onSearchHit: vi.fn(),
    onSearchDraftChange: vi.fn(), onSearchSubmit: vi.fn(), membersLoading: false, membersError: "", onMembersRetry: vi.fn(),
    sourceWorkflowSetLoading: false, sourceWorkflowSetReady: true, sourceWorkflowSetError: "", sourceWorkflowSetCanonical: false,
    memberAddErrorsByFileId: {}, structureNodes: [], structureError: "", structureLoading: false, onStructureRetry: vi.fn(),
    selectedNodePath: null, selectedPropertyName: null, sessionDrafts: {}, onSelectStructureTarget: vi.fn(),
    canAdmin: false, filesLoading: false, filesError: "", onFilesRetry: vi.fn(), ungroupedFiles: [],
    pendingAction: null, onAssignUngroupedFile: vi.fn()
  };
}

describe("source file navigation", () => {
  it("bounds large trees and keeps browsing independent from the active file until keyboard selection", async () => {
    const user = userEvent.setup();
    const props = sourceTree(4096);
    const { rerender } = render(<WorkbenchSourceTree {...props} />);
    const pager = within(screen.getByRole("navigation", { name: "配置文件分页" }));
    expect(screen.getByLabelText("默认配置 配置文件").children).toHaveLength(50);
    pager.getByRole("button", { name: "下一页" }).focus();
    await user.keyboard("{Enter}");
    expect(pager.getByText("51–100 / 4096")).toBeVisible();
    rerender(<WorkbenchSourceTree {...props} searchDraft="query" />);
    expect(props.onSelectMember).not.toHaveBeenCalled();
    expect(props.onSelectStructureTarget).not.toHaveBeenCalled();
    const first = screen.getByLabelText("board/50.dtsi 其他 v1", { selector: '[role="treeitem"]' });
    expect(first).toHaveAttribute("aria-posinset", "51");
    expect(first).toHaveAttribute("aria-setsize", "4096");
    first.focus();
    await user.keyboard(" ");
    expect(props.onSelectMember).toHaveBeenCalledExactlyOnceWith("file-50");
    rerender(<WorkbenchSourceTree {...props} selectedMember={props.selectedMembers.at(-1)!} />);
    expect(pager.getByText("4051–4096 / 4096")).toBeVisible();
    expect(screen.getByLabelText("board/4095.dtsi 其他 v1", { selector: '[role="treeitem"]' })).toHaveAttribute("aria-selected", "true");
    rerender(<WorkbenchSourceTree {...props} selectedMembers={props.selectedMembers.slice(0, 50)} />);
    expect(screen.queryByRole("navigation", { name: "配置文件分页" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("默认配置 配置文件").children).toHaveLength(50);
  });

  it("returns to an active search hit after browsing away even if the target has not changed", async () => {
    const user = userEvent.setup();
    const props = sourceTree(51);
    const last = props.selectedMembers.at(-1)!;
    const hit = { fileId: last.fileId, fileName: last.fileName, nodePath: "/charger", versionId: "ver" };
    render(<WorkbenchSourceTree {...props} selectedMember={last} selectedNodePath={hit.nodePath} searchHits={[hit]} />);
    const pager = within(screen.getByRole("navigation", { name: "配置文件分页" }));
    await user.click(pager.getByRole("button", { name: "上一页" }));
    expect(screen.queryByTitle(last.fileName)).not.toBeInTheDocument();
    await user.click(screen.getByText(hit.nodePath));
    expect(screen.getByTitle(last.fileName)).toBeVisible();
    expect(props.onSearchHit).toHaveBeenCalledExactlyOnceWith(hit);
    expect(props.onSelectMember).not.toHaveBeenCalled();
  });
});
