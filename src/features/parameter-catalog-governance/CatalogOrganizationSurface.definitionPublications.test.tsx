import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { activeDefinition, catalogPublicationJob, CATALOG_ORGANIZATION_ID, CATALOG_RELEASE_ID, readyCatalogDocument } from "@/application/parameter-catalog/fixtures";
import { createMockCatalogPorts } from "@/application/parameter-catalog/mockAdapter";
import type { CatalogPageProps } from "@/features/parameter-catalog/CatalogPage";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { CatalogOrganizationSurface } from "./CatalogOrganizationSurface";
import { forgetDefinitionPublication, listDefinitionPublications, storeDefinitionPublication } from "./definitionPublicationRecovery";
import { reviewDraftOf } from "./DefinitionRevisionReview";

vi.mock("@/features/parameter-catalog", () => ({
  CatalogPage: (props: CatalogPageProps) => <>{props.notice}</>,
}));

const userId = "background-author";
const scope = [userId, CATALOG_ORGANIZATION_ID] as const;
const latest = { item: { ...readyCatalogDocument.item, catalogReleaseId: "crel_latest" } };
const active = { ...catalogPublicationJob, status: "active" as const, currentness: "active" as const, effective: true, isCurrent: true };
const baseSearch = "?q=current&cursor=old-page&catalogReleaseId=" + CATALOG_RELEASE_ID;

function submit(id: string) {
  const original = { ...activeDefinition, id, propertyKey: id, currentRevision: { ...activeDefinition.currentRevision, definitionId: id } };
  storeDefinitionPublication(...scope, { definitionId: id, catalogReleaseId: CATALOG_RELEASE_ID,
    job: { ...catalogPublicationJob, id: "job-" + id }, original, draft: reviewDraftOf(original), reason: "update " + id });
}

function setup(search = baseSearch) {
  const ports = createMockCatalogPorts({ scenario: "ready" });
  const props = { ...ports, currentPersonId: userId, organizationId: CATALOG_ORGANIZATION_ID,
    actor: "org-admin" as const, sessionPermissions: ["catalog:author", "catalog:publish"], search, onAnchorChange: vi.fn() };
  const view = render(<CatalogOrganizationSurface {...props} />);
  return { ...ports, props, view };
}
const tick = () => act(() => vi.advanceTimersByTimeAsync(1000));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  for (const row of listDefinitionPublications(...scope)) forgetDefinitionPublication(...scope, row.definitionId, row.job.id);
  vi.useRealTimers();
});

it("keeps an open editor on its baseline, then advances the list and links to the unsuccessful definition", async () => {
  submit("a");
  submit("b");
  const { catalog, props, view } = setup(baseSearch + "&definitionId=b");
  const read = vi.spyOn(catalog, "getPublication").mockImplementation(async id => ({ item: id === "job-a"
    ? { ...active, id }
    : { ...catalogPublicationJob, id, status: "needs-rebase", failure: { class: "lineage", reason: "needs-rebase" } } }));
  vi.spyOn(catalog, "getCatalog").mockImplementation(async query => query?.catalogReleaseId ? readyCatalogDocument : latest);
  const publish = vi.spyOn(catalog, "publishPublicationCandidate");
  await tick();
  expect(read.mock.calls).toEqual([["job-a"]]);
  expect(props.onAnchorChange).not.toHaveBeenCalled();
  expect(listDefinitionPublications(...scope)).toHaveLength(2);

  view.rerender(<CatalogOrganizationSurface {...props} search={baseSearch} />);
  await tick();
  await tick();
  expect(listDefinitionPublications(...scope).map(item => item.definitionId)).toEqual(["b"]);
  const [href, mode] = props.onAnchorChange.mock.calls[0]!;
  const url = new URL(href, "http://localhost");
  expect(mode).toBe("replace");
  expect(Object.fromEntries(url.searchParams)).toEqual({ q: "current", catalogReleaseId: latest.item.catalogReleaseId });
  view.rerender(<CatalogOrganizationSurface {...props} search="?q=current&cursor=history-page&cursorTrail=older&catalogReleaseId=before-b" />);
  const notice = screen.getByRole("region", { name: "待核对的内容修订" });
  fireEvent.click(within(notice).getByRole("button", { name: /核对.*\/ b/ }));
  const [reopen] = props.onAnchorChange.mock.lastCall!;
  expect(Object.fromEntries(new URL(reopen, "http://localhost").searchParams)).toEqual({
    q: "current", definitionId: "b", subjectId: activeDefinition.subject.id, catalogReleaseId: CATALOG_RELEASE_ID,
  });
  expect(publish).not.toHaveBeenCalled();
});

it("keeps an accepted job through a temporary catalog read failure and preserves an explicitly selected historical release", async () => {
  submit("a");
  const { catalog, props, view } = setup();
  vi.spyOn(catalog, "getPublication").mockResolvedValue({ item: { ...active, id: "job-a" } });
  let reads = 0;
  const current = vi.spyOn(catalog, "getCatalog").mockImplementation(async query => {
    if (query?.catalogReleaseId) return readyCatalogDocument;
    if (++reads === 1) throw new Error("offline");
    return latest;
  });
  await tick();
  expect(current).toHaveBeenCalledWith();
  expect(listDefinitionPublications(...scope)).toHaveLength(1);
  expect(props.onAnchorChange).not.toHaveBeenCalled();
  view.rerender(<CatalogOrganizationSurface {...props} search="?catalogReleaseId=historical" />);
  await tick();
  expect(listDefinitionPublications(...scope)).toHaveLength(0);
  expect(props.onAnchorChange).not.toHaveBeenCalled();
});

it("ignores a current-catalog read completing after a tenant switch", async () => {
  submit("a");
  const { catalog, props, view } = setup();
  vi.spyOn(catalog, "getPublication").mockResolvedValue({ item: { ...active, id: "job-a" } });
  let finish!: (result: typeof latest) => void;
  vi.spyOn(catalog, "getCatalog").mockImplementation(async query => query?.catalogReleaseId ? readyCatalogDocument
    : new Promise<typeof latest>(resolve => { finish = resolve; }));
  await tick();
  expect(finish).toBeTypeOf("function");
  view.rerender(<CatalogOrganizationSurface {...props} organizationId="other-org" />);
  await act(async () => finish(latest));
  expect(listDefinitionPublications(...scope)).toHaveLength(1);
  expect(props.onAnchorChange).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "待核对的内容修订" })).toBeNull();
});

it("stops retrying a denied job without erasing its author's recovery record", async () => {
  submit("a");
  const { catalog, props } = setup();
  const read = vi.spyOn(catalog, "getPublication")
    .mockRejectedValue(new WiseEffApiError("FORBIDDEN", "Forbidden", { retryable: false }, "request"));
  await tick();
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(listDefinitionPublications(...scope)).toHaveLength(1);
  expect(props.onAnchorChange).not.toHaveBeenCalled();
});

it("links to a missing job's saved input and hides the recovery from a session without publication capability", async () => {
  submit("a");
  const { catalog, props, view } = setup();
  const read = vi.spyOn(catalog, "getPublication")
    .mockRejectedValue(new WiseEffApiError("NOT_FOUND", "Not found", { retryable: false }, "request"));
  await tick();
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(listDefinitionPublications(...scope)[0]).toMatchObject({ jobMissing: true, reason: "update a" });
  expect(screen.getByRole("region", { name: "待核对的内容修订" })).toBeVisible();
  view.rerender(<CatalogOrganizationSurface {...props} sessionPermissions={["parameter:view"]} />);
  expect(screen.queryByRole("region", { name: "待核对的内容修订" })).toBeNull();
});
