import { fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { XiaozeRuntimeSlot } from "./XiaozeRuntimeSlot";
import { dispatchXiaozeOpenHandoff, XIAOZE_OPEN_HANDOFF_EVENT } from "./xiaozeOpenHandoff";

const load = vi.hoisted(() => vi.fn());
vi.mock("./usePopupModule", () => ({ usePopupModule: load }));
const receive = vi.fn();
function XiaozeProvider() {
  useEffect(() => {
    window.addEventListener(XIAOZE_OPEN_HANDOFF_EVENT, receive);
    return () => window.removeEventListener(XIAOZE_OPEN_HANDOFF_EVENT, receive);
  }, []);
  return <div>对话已就绪</div>;
}

beforeEach(() => {
  load.mockReset();
  receive.mockClear();
});

const slot = (projectId: string, owner = "u1") =>
  <XiaozeRuntimeSlot key={owner} userId={owner} page={{ path: "/logs", pageKey: "logs", projectId }} />;

it("replays a pending handoff once after the composer subscribes", () => {
  const view = render(slot("a"));
  dispatchXiaozeOpenHandoff("待处理问题");
  load.mockReturnValue({ XiaozeProvider });
  view.rerender(slot("a"));
  view.rerender(slot("a"));
  expect(receive).toHaveBeenCalledTimes(1);
  expect(receive.mock.calls[0][0].detail).toEqual({ text: "待处理问题" });
});

it.each([["b", "u1"], ["a", "u2"]])("drops old handoffs when switching to %s/%s", (project, user) => {
  const view = render(slot("a"));
  dispatchXiaozeOpenHandoff("旧页面问题");
  view.rerender(slot(project, user));
  load.mockReturnValue({ XiaozeProvider });
  view.rerender(slot(project, user));
  expect(receive).not.toHaveBeenCalled();
});

it("lets the user retry a failed chat chunk", () => {
  load.mockReturnValue(null);
  const view = render(slot("a"));
  dispatchXiaozeOpenHandoff("重试问题");
  view.rerender(slot("a"));
  load.mockReturnValue({ XiaozeProvider });
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(screen.getByText("对话已就绪")).toBeVisible();
  expect(receive).toHaveBeenCalledTimes(1);
});
