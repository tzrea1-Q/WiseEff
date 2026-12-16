import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SharedMemberPendingOperations } from "./SharedMemberPendingOperations";

const pending={id:"intent",clientMutationId:"mutation",projectId:"project",projectName:"项目甲",configSetId:"config",configSetName:"default",status:"pending" as const};

it.each(["stop", "acknowledge"] as const)("ignores a late %s after leaving and revisiting a configuration", async action => {
  const user = userEvent.setup(), onResolved = vi.fn();
  const applied = { ...pending, status: "applied" as const };
  const item = action === "stop" ? pending : applied;
  let finishOld!: (result: typeof applied) => void;
  let finishNew!: (result: typeof applied) => void;
  const client = {
    register: vi.fn(), list: vi.fn(), stop: vi.fn(), acknowledge: vi.fn(),
    target: vi.fn(async (_project: string, config: string) => config === "config"
      ? { items: [item], total: 1 } : { items: [], total: 0 })
  };
  client[action].mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  const panel = (configSetId: string) => <SharedMemberPendingOperations client={client} scope="u:o" refresh={0}
    focus={{ projectId: "project", configSetId }} onResolved={onResolved} />;
  const start = async () => {
    await user.click(await screen.findByRole("button", { name: "核对" }));
    await user.click(screen.getByRole("button", { name: action === "stop" ? "确认停止" : "知道了" }));
  };
  const { rerender } = render(panel("config"));
  await start();
  rerender(panel("another"));
  expect(await screen.findByText("此配置没有待核对操作。")).toBeVisible();
  rerender(panel("config"));
  await start();
  await act(async () => finishOld(applied));
  expect(onResolved).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "正在核对…" })).toBeDisabled();
  await act(async () => finishNew(applied));
  expect(onResolved).toHaveBeenCalledOnce();
});

it("clears the confirmation when the client changes within the same scope", async () => {
  const user = userEvent.setup();
  const client = { register: vi.fn(), target: vi.fn(), stop: vi.fn(), acknowledge: vi.fn(),
    list: vi.fn(async () => ({ items: [pending], total: 1 })) };
  const props = { client, scope: "u:o", refresh: 0, onResolved: vi.fn() };
  const { rerender } = render(<SharedMemberPendingOperations {...props} />);
  await user.click(await screen.findByRole("button", { name: "核对" }));
  expect(screen.getByRole("button", { name: "确认停止" })).toBeVisible();
  rerender(<SharedMemberPendingOperations {...props} client={{ ...client }} />);
  expect(await screen.findByRole("button", { name: "核对" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "确认停止" })).not.toBeInTheDocument();
});

it("retries only the focused configuration before offering to show all pending operations", async () => {
  const user = userEvent.setup(), onClearFocus = vi.fn();
  const client = {
    register: vi.fn(), list: vi.fn(), stop: vi.fn(), acknowledge: vi.fn(),
    target: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ items: [], total: 0 })
  };
  render(<SharedMemberPendingOperations client={client} scope="user-a:org-a" refresh={0} onResolved={vi.fn()}
    focus={{ projectId: "project", configSetId: "config" }} onClearFocus={onClearFocus} />);
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(retry).toHaveAttribute("data-variant", "outline");
  retry.focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("此配置没有待核对操作。")).toBeVisible();
  expect(client.target.mock.calls).toEqual([["project", "config"], ["project", "config"]]);
  expect(client.list).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "查看全部" }));
  expect(onClearFocus).toHaveBeenCalledOnce();
});

it("requires an explicit stop and reports an already-applied operation accurately",async()=>{
  const user=userEvent.setup(),applied={...pending,status:"applied" as const};
  const client={register:vi.fn(),target:vi.fn(),list:vi.fn(async()=>({items:[pending],total:1})),stop:vi.fn(async()=>applied),acknowledge:vi.fn(async()=>applied)};
  render(<SharedMemberPendingOperations client={client} scope="user-a:org-a" refresh={0} onResolved={vi.fn()}/>);
  await user.click(await screen.findByRole("button",{name:"核对"}));expect(client.stop).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button",{name:"确认停止"}));expect(client.stop).toHaveBeenCalledOnce();
  expect(await screen.findByText("操作已应用。")).toBeVisible();await user.click(screen.getByRole("button",{name:"知道了"}));expect(client.acknowledge).toHaveBeenCalledWith(applied);
});

it("never presents the prior user's late results or actions after scope changes",async()=>{
  let complete!:(value:{items:typeof pending[];total:number})=>void;
  const client={register:vi.fn(),target:vi.fn(),list:vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;})).mockResolvedValue({items:[],total:0}),stop:vi.fn(),acknowledge:vi.fn()};
  const view=render(<SharedMemberPendingOperations client={client} scope="user-a:org-a" refresh={0} onResolved={vi.fn()}/>);
  view.rerender(<SharedMemberPendingOperations client={client} scope="user-b:org-a" refresh={0} onResolved={vi.fn()}/>);
  await act(async()=>complete({items:[pending],total:1}));expect(screen.queryByText("项目甲")).not.toBeInTheDocument();expect(screen.queryByRole("button",{name:"核对"})).not.toBeInTheDocument();
});
