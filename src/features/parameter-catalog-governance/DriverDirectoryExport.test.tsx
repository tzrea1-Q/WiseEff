import JSZip from "jszip";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CATALOG_MODULE_ID, CATALOG_RELEASE_ID, registeredSubject, unregisteredSubject } from "@/application/parameter-catalog/fixtures";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { DriverDirectoryExport } from "./DriverDirectoryExport";

const modules = [
  { id: "parent", name: "Parent", parentId: null, sortOrder: 0 },
  { id: CATALOG_MODULE_ID, name: "Child", parentId: "parent", sortOrder: 0 },
];
const subjects = [
  { ...registeredSubject, id: "one", canonicalName: "driver:Acme/Power" },
  { ...registeredSubject, id: "two", canonicalName: "acme_power" },
  { ...registeredSubject, id: "node", canonicalType: "node-type" as const },
  { ...unregisteredSubject, id: "unplaced" },
];
const response = { item: { document: "# Driver", skipped: [] } };
const catalogReleaseDigest = "sha256:revision";
const props = { modules, subjects, catalogReleaseId: CATALOG_RELEASE_ID, catalogReleaseDigest, moduleId: "parent",
  latestCatalogHref: "/parameter-admin/specs?moduleNodeId=parent&organizationId=org" };
afterEach(() => vi.restoreAllMocks());

it("exports every canonical driver in a subtree into distinct, portable ZIP entries", async () => {
  const exportDocument = vi.fn(async (selection: string[] | { driverSubjectId: string }) => ({
    item: { ...response.item, document: "document for " + (Array.isArray(selection) ? selection.join(",") : selection.driverSubjectId) },
  }));
  const download = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:archive");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  render(<DriverDirectoryExport {...props} exportDocument={exportDocument} />);
  await userEvent.click(screen.getByRole("button", { name: "导出本目录驱动参数" }));
  await screen.findByText("已导出 2 份驱动文档。");
  expect(exportDocument.mock.calls).toEqual(["one", "two"].map(driverSubjectId => [
    { driverSubjectId, catalogReleaseDigest }, { catalogReleaseId: CATALOG_RELEASE_ID },
  ]));
  const archive = await JSZip.loadAsync(download.mock.calls[0]![0] as Blob, { checkCRC32: true });
  expect(Object.keys(archive.files)).toEqual(["Acme_Power.md", "acme_power-2.md"]);
  expect(await archive.file("acme_power-2.md")!.async("string")).toBe("document for two");
});

it("includes unregistered drivers at the root and only downloads after every read succeeds", async () => {
  const exportDocument = vi.fn().mockResolvedValue(response).mockResolvedValueOnce(response)
    .mockRejectedValueOnce(new Error("read failed"));
  const download = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:archive");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  render(<DriverDirectoryExport {...props} moduleId={null} exportDocument={exportDocument} />);
  const button = screen.getByRole("button", { name: "导出全目录驱动参数" });
  await userEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("导出失败");
  expect(download).not.toHaveBeenCalled();
  await userEvent.click(button);
  await screen.findByText("已导出 3 份驱动文档。");
  expect(exportDocument).toHaveBeenLastCalledWith({ driverSubjectId: "unplaced", catalogReleaseDigest }, { catalogReleaseId: CATALOG_RELEASE_ID });
  expect(download).toHaveBeenCalledTimes(1);
});

it("does not download an empty directory or deliver an outstanding download after leaving the scope", async () => {
  let finish!: (value: typeof response) => void;
  const exportDocument = vi.fn(() => new Promise<typeof response>(resolve => { finish = resolve; }));
  const download = vi.spyOn(URL, "createObjectURL");
  const view = render(<DriverDirectoryExport {...props} subjects={[]} exportDocument={exportDocument} />);
  await userEvent.click(screen.getByRole("button"));
  expect(await screen.findByRole("status")).toHaveTextContent("没有可导出的驱动");
  expect(exportDocument).not.toHaveBeenCalled();
  view.rerender(<DriverDirectoryExport {...props} exportDocument={exportDocument} />);
  await userEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(exportDocument).toHaveBeenCalledTimes(1));
  view.unmount();
  await act(async () => finish(response));
  expect(exportDocument).toHaveBeenCalledTimes(1);
  expect(download).not.toHaveBeenCalled();
});

it("offers an unpinned link to the same directory when the release changes", async () => {
  const exportDocument = vi.fn().mockRejectedValue(new WiseEffApiError("CONFLICT", "drift", { reason: "release-drift" }, "req"));
  render(<DriverDirectoryExport {...props} exportDocument={exportDocument} />);
  await userEvent.click(screen.getByRole("button"));
  expect(await screen.findByRole("link", { name: "载入最新目录" })).toHaveAttribute("href", props.latestCatalogHref);
});
