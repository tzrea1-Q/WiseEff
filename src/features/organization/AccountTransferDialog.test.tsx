import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AccountTransferDialog } from "./AccountTransferDialog";

const item = { user: { id: "member", name: "工程师", username: "engineer", isActive: true }, source: { id: "source", name: "源组织" }, target: { id: "target", name: "目标组织" },
    version: "a".repeat(64), supported: true, unavailableReason: null, platformAdministrator: false, oidcIdentity: null, roles: [{ roleId: "software-user", projectId: null }], teams: [], projectMemberships: [], personalAccess: { sessions: 2, pairings: 1, pairingCodes: 0 }, retainedWork: { project: 3, knowledge: 1, feedback: 0 } };
it("requires a new preview after changing the target roles by keyboard", async () => {
  const user = userEvent.setup();
  const client = { listTargets: vi.fn(async () => [item.target]), preview: vi.fn(async () => item), transfer: vi.fn() };
  render(<AccountTransferDialog user={item.user} client={client} onClose={vi.fn()} onTransferred={vi.fn()} />);
  await user.click(await screen.findByRole("combobox", { name: "目标组织" }));
  await user.click(screen.getByRole("option", { name: "目标组织（target）" }));
  await user.click(screen.getByRole("button", { name: "预览影响" }));
  expect(await screen.findByRole("button", { name: "确认调动" })).toBeEnabled();
  const developer = screen.getByRole("checkbox", { name: "软件开发" });
  developer.focus();
  await user.keyboard("[Space]");
  expect(developer).toBeChecked();
  expect(developer).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "取消" }));
  await user.click(await screen.findByRole("button", { name: "继续编辑" }));
  expect(developer).toBeChecked();
  expect(screen.queryByRole("button", { name: "确认调动" })).not.toBeInTheDocument();
  expect(client.transfer).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "预览影响" }));
  await user.click(await screen.findByRole("button", { name: "确认调动" }));
  expect(client.preview).toHaveBeenCalledTimes(2);
  expect(client.transfer).toHaveBeenCalledWith("member", { targetOrganizationId: "target", targetRoles: ["guest", "software-user"], expectedVersion: item.version });
});

it("requires an impact preview, retains a failed confirmation, and refreshes before retrying", async () => {
  const client = { listTargets: vi.fn(async () => [{ id: "target", name: "目标组织" }]), preview: vi.fn(async () => item), transfer: vi.fn().mockRejectedValueOnce(new Error("账号已变化")).mockResolvedValue({}) };
  const onTransferred = vi.fn();
  render(<AccountTransferDialog user={{ id: "member", name: "工程师" }} client={client} onClose={vi.fn()} onTransferred={onTransferred} />);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "目标组织" })).toBeEnabled());
  await userEvent.click(screen.getByRole("combobox", { name: "目标组织" }));
  await userEvent.click(screen.getByRole("option", { name: "目标组织（target）" }));
  expect(screen.queryByRole("button", { name: "确认调动" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "预览影响" }));
  expect(await screen.findByText("项目草稿与待办：3" )).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "确认调动" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("账号已变化");
  expect(screen.queryByRole("button", { name: "确认调动" })).not.toBeInTheDocument();
  expect(client.transfer).toHaveBeenCalledWith("member", { targetOrganizationId: "target", targetRoles: ["guest"], expectedVersion: item.version });
  fireEvent.click(screen.getByRole("button", { name: "预览影响" }));
  expect(await screen.findByRole("button", { name: "确认调动" })).toBeEnabled();
  expect(client.preview).toHaveBeenCalledTimes(2);
  await userEvent.click(screen.getByRole("button", { name: "确认调动" }));
  expect(onTransferred).toHaveBeenCalledWith(item.target);
});
