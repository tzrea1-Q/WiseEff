import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectDeletionPreviewDialog } from "./ProjectDeletionPreviewDialog";
import type { ProjectDeletionPreview, ProjectDeletionStatus } from "@/domain/parameters/projectDeletionPreview";

const preview: ProjectDeletionPreview = { organizationId: "org", projectId: "old-project", projectName: "Old project",
  generatedAt: "2026-10-20T00:00:00Z", stateDigest: "a".repeat(64), executionAvailable: true,
  inventory: [{ key: "values", label: "项目值与历史", count: 12, disposition: "delete" },
    { key: "source-files", label: "项目源文件", count: 2, disposition: "delete" },
    { key: "canonical-bindings", label: "项目参数", count: 3, disposition: "delete" },
    { key: "config-revisions", label: "配置解析修订", count: 4, disposition: "delete" },
    { key: "source-versions", label: "源文件历史版本", count: 5, disposition: "delete" },
    { key: "deployment-evidence", label: "设备部署运行与证据", count: 1, disposition: "delete" }],
  storage: { exclusiveObjects: 1, sharedObjects: 2, totalBytes: 2048 }, blockers: [], notes: [] };
const pending: ProjectDeletionStatus = { projectId: preview.projectId, stateDigest: preview.stateDigest,
  database: "deleted", objects: "pending", pendingObjects: 1 };

describe("project deletion confirmation", () => {
  it("requires a fresh preview after a database failure and never reuses its confirmation", async () => {
    const user = userEvent.setup();
    const loadPreview = vi.fn().mockResolvedValue({ ...preview, stateDigest: "b".repeat(64) });
    const purgeProject = vi.fn().mockResolvedValue({ ...pending, phase: "queued", database: "pending" });
    const onClose = vi.fn();
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId}
      initialStatus={{ ...pending, database: "pending", phase: "failed", message: "清理超时" }}
      loadPreview={loadPreview} purgeProject={purgeProject} onClose={onClose} />);
    expect(screen.getByRole("status")).toHaveTextContent("清理超时");
    expect(screen.queryByRole("button", { name: "重试对象清理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "彻底删除" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新预览" }));
    expect(await screen.findByText("当前没有删除阻塞。")).toBeVisible();
    expect(purgeProject).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "彻底删除" }));
    expect(purgeProject).toHaveBeenCalledWith(preview.projectId, "b".repeat(64));
    expect(screen.getByRole("status")).toHaveTextContent("等待执行");
    expect(screen.getByRole("status")).not.toHaveTextContent("数据库清理：已完成");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("retries a failed object batch with the existing receipt and displays only confirmed progress", async () => {
    const loadPreview = vi.fn();
    const purgeProject = vi.fn().mockResolvedValue({ ...pending, phase: "objects", totalObjects: 10, pendingObjects: 3 });
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId} initialStatus={{ ...pending, phase: "failed" }}
      loadPreview={loadPreview} purgeProject={purgeProject} onClose={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "重试对象清理" }));
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "7");
    expect(screen.getByRole("status")).toHaveTextContent("已处理 7 / 10 个存储对象");
    expect(screen.queryByRole("button", { name: "重试对象清理" })).not.toBeInTheDocument();
    expect(loadPreview).not.toHaveBeenCalled();
  });

  it("keeps the destructive operation and its preview locked until a receipt arrives", async () => {
    const user = userEvent.setup();
    let resolve!: (receipt: ProjectDeletionStatus) => void;
    const purgeProject = vi.fn(() => new Promise<ProjectDeletionStatus>((done) => { resolve = done; }));
    const onClose = vi.fn();
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId} loadPreview={async () => preview}
      purgeProject={purgeProject} onClose={onClose} />);
    await screen.findByText("当前没有删除阻塞。");
    const button = screen.getByRole("button", { name: "彻底删除" });
    expect(button).toHaveAttribute("data-destructive", "true");
    await user.dblClick(button);
    await user.keyboard("{Escape}");
    expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: "关闭预览" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "刷新预览" })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(purgeProject).toHaveBeenCalledTimes(1);
    await act(async () => resolve(pending));
    expect(screen.getByRole("button", { name: "重试对象清理" })).toBeEnabled();
  });

  it("confirms with the destructive button and retries object cleanup using the same confirmation", async () => {
    const user = userEvent.setup();
    const purgeProject = vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, objects: "complete", pendingObjects: 0 });
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId} loadPreview={async () => preview}
      purgeProject={purgeProject} onClose={() => {}} />);
    // The disabled action is already present during the asynchronous inventory check.
    expect(await screen.findByText("已记录存储大小：2.0 KB。")).toBeVisible();
    const button = screen.getByRole("button", { name: "彻底删除" });
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByText(/永久删除项目配置、参数、历史修订、部署记录及离线迁移归档/)).toBeVisible();
    expect(screen.getByText("配置文件 2 个，参数 3 项，历史修订 9 项，部署记录 1 项。")).toBeVisible();
    expect(screen.getByText("项目值与历史")).not.toBeVisible();
    await user.click(screen.getByText("明细"));
    expect(screen.getByText("项目值与历史")).toBeVisible();
    expect(button).toBeEnabled();
    button.focus(); await user.keyboard("{Enter}");
    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent("数据库清理：已完成");
    expect(result).toHaveTextContent("尚有 1 个对象未完成");
    expect(result).not.toHaveTextContent("项目彻底删除已完成");
    await user.click(screen.getByRole("button", { name: "重试对象清理" }));
    expect(await screen.findByText(/项目彻底删除已完成/)).toBeInTheDocument();
    expect(purgeProject).toHaveBeenNthCalledWith(2, preview.projectId, preview.stateDigest);
  });

  it("preserves the confirmed preview after a request failure and offers refresh or retry", async () => {
    const user = userEvent.setup();
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId} loadPreview={async () => preview}
      purgeProject={async () => { throw new Error("Network unavailable"); }} onClose={() => {}} />);
    await screen.findByText("当前没有删除阻塞。");
    await user.click(screen.getByRole("button", { name: "彻底删除" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "彻底删除" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "重试预览" }));
    expect(await screen.findByText("当前没有删除阻塞。")).toBeVisible();
  });

  it("keeps deletion disabled while work is in progress", async () => {
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId} loadPreview={async () => ({ ...preview,
      executionAvailable: false, blockers: [{ code: "pending-review", count: 1, message: "有待处理的审核。", action: "请先处理。" }] })}
      purgeProject={vi.fn()} onClose={() => {}} />);
    expect(await screen.findByText("请先处理。")).toBeVisible();
    expect(screen.getByRole("button", { name: "彻底删除" })).toBeDisabled();
  });

  it("loads a persisted cleanup receipt without attempting to read the deleted project", async () => {
    const loadPreview = vi.fn();
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId} initialStatus={pending}
      loadPreview={loadPreview} purgeProject={async () => pending} onClose={() => {}} />);
    expect(within(screen.getByRole("status")).getByText(/尚有 1 个对象/)).toBeInTheDocument();
    expect(loadPreview).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "重试对象清理" })).toBeEnabled();
  });

  it("describes a completed historical receipt as cleanup status", () => {
    const loadPreview = vi.fn();
    render(<ProjectDeletionPreviewDialog projectId={preview.projectId}
      initialStatus={{ ...pending, objects: "complete", pendingObjects: 0 }}
      loadPreview={loadPreview} onClose={() => {}} />);
    expect(screen.getByRole("dialog", { name: "项目清理状态" })).toBeVisible();
    expect(screen.getByText("数据库清理与存储对象清理的当前结果。")).toBeVisible();
    expect(screen.queryByText(/永久删除项目配置/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeEnabled();
    expect(loadPreview).not.toHaveBeenCalled();
  });
});
