import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, it, vi } from "vitest";
import type { NotificationListResponse } from "@/domain/notifications/types";
import { TopBarNotifications } from "./TopBarNotifications";

beforeAll(async () => { await import("./NotificationPanel"); });

const item = {
  id: "review", title: "待审阅变更", body: "查看修改", category: "review", severity: "info" as const,
  actionUrl: "/parameter-review", readAt: null, createdAt: "2026-07-06T00:00:00Z"
};

function setup() {
  const client = {
    getUnreadCount: vi.fn(async () => ({ count: 1 })),
    listNotifications: vi.fn(async (): Promise<NotificationListResponse> => ({ items: [item], nextCursor: null })),
    markRead: vi.fn(async () => ({ ...item, readAt: "2026-07-06T01:00:00Z" })),
    markAllRead: vi.fn(async () => ({ updated: 1 }))
  };
  const navigate = vi.fn();
  render(<TopBarNotifications mockNotificationsClient={client} onNavigate={navigate} />);
  return { client, navigate };
}

it("restores keyboard focus, ignores a late list and follows the selected notification once", async () => {
  const { client, navigate } = setup();
  const user = userEvent.setup();
  let resolve!: (value: NotificationListResponse) => void;
  client.listNotifications.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const bell = await screen.findByRole("button", { name: "通知，1 条未读" });
  expect(client.listNotifications).not.toHaveBeenCalled();
  bell.focus();
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "通知面板" });
  expect(dialog).toHaveFocus();
  expect(within(dialog).getByRole("status")).toHaveTextContent("正在加载通知");
  await user.keyboard("{Escape}");
  expect(bell).toHaveFocus();
  await user.click(bell);
  const target = await screen.findByRole("button", { name: /未读，待审阅变更/ });
  await act(async () => resolve({ items: [], nextCursor: null }));
  expect(target).toBeVisible();
  await user.click(target);
  expect(client.markRead).toHaveBeenCalledExactlyOnceWith(item.id);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(item.actionUrl);
  expect(bell).toHaveAttribute("aria-expanded", "false");
});

it("announces a late read failure on the closed bell and clears it after a successful retry", async () => {
  const { client } = setup();
  const user = userEvent.setup();
  let reject!: (reason: Error) => void;
  client.markRead.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const bell = await screen.findByRole("button", { name: /通知，/ });
  await user.click(bell);
  await user.click(await screen.findByRole("button", { name: /未读，待审阅变更/ }));
  await act(async () => reject(new Error("write failed")));
  expect(bell).toHaveFocus();
  expect(bell).toHaveAccessibleDescription("标记已读失败，请重试。");
  expect(screen.getByRole("alert")).toHaveTextContent("标记已读失败");
  await user.click(bell);
  const dialog = await screen.findByRole("dialog", { name: "通知面板" });
  expect(within(dialog).getByRole("alert")).toHaveTextContent("标记已读失败");
  await user.click(await within(dialog).findByRole("button", { name: /未读，待审阅变更/ }));
  expect(client.markRead).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(bell).not.toHaveAttribute("aria-describedby");
});

it("refreshes once after a pending read when the inbox is reopened", async () => {
  const { client } = setup();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const readItem = { ...item, readAt: "2026-07-06T01:00:00Z" };
  client.markRead.mockImplementationOnce(async () => { await pending; return readItem; });
  const bell = await screen.findByRole("button", { name: /通知，/ });
  fireEvent.click(bell);
  fireEvent.click(await screen.findByRole("button", { name: /未读，待审阅变更/ }));
  fireEvent.click(bell);
  expect(await screen.findByRole("status")).toHaveTextContent("正在加载通知");
  expect(client.listNotifications).toHaveBeenCalledOnce();
  client.listNotifications.mockResolvedValueOnce({
    items: [{ ...item, id: "new", title: "新的变更" }, readItem], nextCursor: null
  });
  await act(async () => finish());
  expect(await screen.findByRole("button", { name: /未读，新的变更/ })).toBeEnabled();
  expect(client.listNotifications).toHaveBeenCalledTimes(2);
});

it("keeps list failures through count refresh and lets the user retry a failed write", async () => {
  const { client } = setup();
  client.listNotifications.mockRejectedValueOnce(new Error("列表暂不可用"));
  fireEvent.click(await screen.findByRole("button", { name: /通知，/ }));
  const error = await screen.findByRole("alert");
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(error).toHaveTextContent("列表暂不可用");
  const close = screen.getByRole("button", { name: "关闭通知面板" });
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(close).toHaveFocus();
  let reject!: (reason: Error) => void;
  client.markAllRead.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const markAll = await screen.findByRole("button", { name: "全部标为已读" });
  await userEvent.click(markAll);
  expect(close).toHaveFocus();
  expect(markAll).toBeDisabled();
  fireEvent.click(markAll);
  expect(client.markAllRead).toHaveBeenCalledOnce();
  await act(async () => reject(new Error("write failed")));
  expect(await screen.findByRole("alert")).toHaveTextContent("标记已读失败");
  expect(markAll).toBeEnabled();
  client.getUnreadCount.mockResolvedValue({ count: 0 });
  fireEvent.click(markAll);
  await waitFor(() => expect(markAll).not.toBeInTheDocument());
  expect(close).toHaveFocus();
  expect(screen.getByRole("button", { name: /已读，待审阅变更/ })).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
