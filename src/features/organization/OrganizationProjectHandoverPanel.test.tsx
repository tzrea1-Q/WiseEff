import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { OrganizationProjectHandoverPanel } from "./OrganizationProjectHandoverPanel";

afterEach(() => vi.unstubAllGlobals());

it("locks the takeover until the versioned write finishes, then opens the draft in the same organization", async () => {
  const draft = {
    id: "draft", kind: "parameter-draft", projectId: "beta", projectName: "Beta", title: "参数草稿",
    responsibleUserId: null, responsibleUserName: null, pending: true, version: "v3",
    historicalAttribution: { actors: {} }, candidates: [{ id: "admin", name: "管理员" }]
  };
  let finish!: (response: Response) => void;
  const request = new Promise<Response>(resolve => { finish = resolve; });
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => init?.method === "PATCH"
    ? request : new Response(JSON.stringify({ items: [draft] })));
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  render(<OrganizationProjectHandoverPanel currentUserId="admin" organizationId="target"
    pendingOnly onNavigate={onNavigate} refreshSignal={0} />);

  await user.click(await screen.findByRole("button", { name: "接管并继续" }));
  const form = screen.getByRole("form", { name: "接管项目草稿" });
  expect(within(form).getByRole("combobox", { name: "项目接任者" })).toBeDisabled();
  within(form).getByRole("button", { name: "确认接管并继续" }).focus();
  await user.keyboard("{Enter}{Escape}");
  fireEvent.submit(form);
  expect(within(form).getByRole("button", { name: "关闭" })).toBeDisabled();
  expect(requestSettingsLeave()).toBe(false);
  expect(onNavigate).not.toHaveBeenCalled();
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH");
  expect(writes).toHaveLength(1);
  expect(String(writes[0][0])).toContain("/project-handovers/parameter-draft/draft?organizationId=target");
  expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ responsibleUserId: "admin", expectedVersion: "v3" });

  finish(new Response(null, { status: 204 }));
  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("/parameters?project=beta&organizationId=target"));
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(form).not.toBeInTheDocument();
});
