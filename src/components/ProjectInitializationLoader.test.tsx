import { useState, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { ProjectInitializationLoader } from "./ProjectInitializationLoader";

afterEach(cleanup);

type Load = NonNullable<ComponentProps<typeof ProjectInitializationLoader>["load"]>;
const loaded = { ProjectParameterInitializationWizard: () => <div>初始化内容</div> };
function Host({ load }: { load: Load }) {
  const [open, setOpen] = useState(true);
  return <><div>当前项目</div>
    {open && <ProjectInitializationLoader state={initialState} dispatch={vi.fn()} load={load} onClose={() => setOpen(false)} />}
  </>;
}

it("can close a pending request and ignores its late result", async () => {
  let finish!: (module: Awaited<ReturnType<Load>>) => void;
  const pending = new Promise<Awaited<ReturnType<Load>>>(resolve => { finish = resolve; });
  render(<Host load={() => pending} />);
  const dialog = screen.getByRole("dialog", { name: "打开项目初始化向导" });
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await act(async () => finish(loaded));
  expect(dialog).not.toBeInTheDocument();
  expect(screen.queryByText("初始化内容")).toBeNull();
});

it("retries a failed import in place without remounting the shell", async () => {
  const load = vi.fn<Load>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(loaded);
  render(<Host load={load} />);
  const original = screen.getByText("当前项目");
  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  expect(await screen.findByText("初始化内容")).toBeVisible();
  expect(screen.getByText("当前项目")).toBe(original);
  expect(load).toHaveBeenCalledTimes(2);
});
