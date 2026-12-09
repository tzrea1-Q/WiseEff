import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { WorkbenchDriverDiscovery } from "./WorkbenchDriverDiscovery";

afterEach(cleanup);

it("discovers only on request, reports new evidence and keeps review in the selected organization", async () => {
  let complete!: (response: Response) => void;
  const fetchImpl = vi.fn<typeof fetch>(() => new Promise(resolve => { complete = resolve; }));
  const api = createApiClient({ baseUrl:"", fetchImpl });
  render(<WorkbenchDriverDiscovery api={api} projectId="p/1" configSetId="set-a" revisionId="rev-a" organizationId="org-a" />);
  const button = screen.getByRole("button", { name:"发现未登记驱动" });
  expect(fetchImpl).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button).toBeDisabled();
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
  expect(fetchImpl.mock.calls[0]).toMatchObject([
    "/api/v2/projects/p%2F1/config-sets/set-a/revisions/rev-a/driver-discovery?organizationId=org-a",
    { method:"POST", body:"{}" },
  ]);
  complete(Response.json({ item: { candidateCount:3, newEvidenceCount:2 } }));
  expect(await screen.findByRole("status")).toHaveTextContent("发现 3 条未登记驱动或子节点证据，本次新增 2 条。");
  expect(screen.getByRole("link", { name:"查看复核队列" })).toHaveAttribute("href", "/parameter-admin/specs?review=open&organizationId=org-a");
  fireEvent.click(button);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
  complete(Response.json({ item:{ candidateCount:3, newEvidenceCount:0 } }));
  expect(await screen.findByRole("status")).toHaveTextContent("本次新增 0 条");
});
