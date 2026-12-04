import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApiClient, type ApiClient } from "@/infrastructure/http/apiClient";
import { PlatformConfigPage } from "./PlatformConfigPage";

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

const name = "nanchang / CMM & AL10";
const stamp = "2026-12-02T05:31:00Z";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const pin = (n: number, mountPath: string) => ({ resourceId: uuid(n + 10), versionId: uuid(n + 20), mountPath });
const pins = [pin(1, "nanchang"), pin(2, "")];
const summary = (version: number, platform = name) => ({ id: uuid(version), name: platform, version, pins,
  buildInputs: { includeSearchPaths: ["vendor/include"], defines: { BOARD: "2" } }, createdAt: stamp });
const immutable = (version: number, platform = name) => ({ ...summary(version, platform), configSource: `/ { chip = <${version}>; };` });
const draft = { id: uuid(33), name, revision: 7, configSource: "/ { saved; };", pins: [], baseVersionId: null,
  buildInputs: { includeSearchPaths: [], defines: {} }, updatedAt: stamp };
const response = (json: unknown) => new Response(JSON.stringify(json));

function renderPage(apiClient: ApiClient, initialSearch: string, canWrite = false) {
  function Harness() {
    const [search, setSearch] = useState(initialSearch);
    return <PlatformConfigPage apiClient={apiClient} canWrite={canWrite} search={search}
      onNavigate={path => setSearch(new URL(path, "http://wiseeff.test").search)} />;
  }
  return render(<Harness />);
}

function apiFor(read: (url: URL) => unknown | Promise<unknown>) {
  const fetchImpl = vi.fn(async (url: RequestInfo | URL) => response(await read(new URL(String(url), "http://wiseeff.test"))));
  return { api: createApiClient({ baseUrl: "", fetchImpl }), fetchImpl };
}

describe("organization platform config views", () => {
  it("opens a paged immutable version with its own source, ordered exact package links and inherited organization scope", async () => {
    const user = userEvent.setup();
    const { api, fetchImpl } = apiFor(url => {
      if (url.pathname.endsWith("/dts-platforms")) return { items: [{ name, currentVersion: summary(2), draftRevision: null, updatedAt: stamp }], total: 1 };
      if (url.pathname.endsWith("/dts-platform-versions")) {
        expect(url.searchParams.get("name")).toBe(name);
        return { items: [summary(url.searchParams.get("offset") === "20" ? 1 : 2)], total: 21 };
      }
      if (url.pathname.endsWith(uuid(2))) return { item: immutable(2) };
      if (url.pathname.endsWith(uuid(1))) return { item: immutable(1) };
      const index = pins.findIndex(item => url.pathname.endsWith(`/${item.resourceId}/detail`));
      if (index >= 0) {
        const resource = pins[index]!, resourceName = index === 0 ? "平台包" : "公共包";
        return { item: { resourceId: resource.resourceId, name: resourceName, updatedAt: stamp, draftRevision: null,
          currentVersion: { id: resource.versionId, resourceId: resource.resourceId, version: 7, name: resourceName,
            changeDescription: "发布", digest: "sha256:test", createdAt: stamp, createdByUserId: "author" } } };
      }
      throw new Error(`Unexpected read ${url.pathname}`);
    });
    renderPage(api, "?kind=platform&organizationId=my-org&platformQuery=nan");
    const listLink = await screen.findByRole("link", { name });
    expect(new URL(listLink.getAttribute("href")!, "http://wiseeff.test").searchParams.get("platform")).toBe(name);
    await user.click(listLink);
    await screen.findByText(/v2 · 最新发布版本/);
    await user.click(screen.getByRole("link", { name: "版本历史" }));
    await user.click(await screen.findByRole("button", { name: "下一页" }));
    const old = await screen.findByRole("link", { name: "v1" });
    expect(old).toHaveAttribute("href", expect.stringContaining(`version=${uuid(1)}`));
    await user.click(old);
    expect(await screen.findByLabelText("config.dts 源码")).toHaveTextContent("chip = <1>");
    expect(screen.getByText(/v1 · 历史版本/)).toBeVisible();
    const ordered = within(screen.getByRole("region", { name: "固定 DTSI 资源包" }));
    await ordered.findByRole("link", { name: "公共包 · v7" });
    const rows = ordered.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("平台包 · v7挂载目录 · nanchang");
    expect(rows[1]).toHaveTextContent("公共包 · v7挂载目录 · 资源原路径");
    const target = new URL(within(rows[0]!).getByRole("link").getAttribute("href")!, "http://wiseeff.test");
    expect(Object.fromEntries(target.searchParams)).toEqual({ organizationId: "my-org", resource: pins[0]!.resourceId, version: pins[0]!.versionId });
    expect(screen.getByText("vendor/include")).toBeVisible();
    expect(screen.getByText("BOARD=2")).toBeVisible();
    expect(screen.queryByRole("link", { name: "编辑平台配置" })).not.toBeInTheDocument();
    expect(fetchImpl.mock.calls.some(([path]) => String(path).includes("/draft"))).toBe(false);
  });

  it("reads draft-only resources without offering writes, including when following an editor link with read permission", async () => {
    const user = userEvent.setup();
    let published = false;
    const { api } = apiFor(url => {
      if (url.pathname.endsWith("/draft")) return { item: draft };
      if (url.pathname.endsWith("/dts-platform-versions")) return { items: published ? [summary(2)] : [], total: published ? 1 : 0 };
      return { items: [{ name, currentVersion: null, draftRevision: draft.revision, updatedAt: stamp }], total: 1 };
    });
    const list = renderPage(api, "?kind=platform");
    expect(await screen.findByText("尚未发布")).toBeVisible();
    expect(screen.queryByRole("link", { name: "新建平台" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "查看草稿" }));
    expect(await screen.findByLabelText("config.dts 源码")).toHaveAttribute("aria-readonly", "true");
    expect(screen.getByText(/草稿 · 修订 7/)).toBeVisible();
    list.unmount();
    published = true;
    renderPage(api, `?kind=platform&edit=1&platform=${encodeURIComponent(name)}`);
    expect(await screen.findByLabelText("config.dts 源码")).toHaveTextContent("saved");
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
  });

  it("rejects a version linked under a different platform name and recovers after retry without exposing foreign source", async () => {
    let reads = 0;
    const { api } = apiFor(url => url.pathname.endsWith("/dts-platform-versions") ? { items: [summary(2)], total: 2 }
      : { item: { ...immutable(1, ++reads === 1 ? "other" : name), pins: [], configSource: reads === 1 ? "foreign-source" : "correct-source" } });
    renderPage(api, `?kind=platform&platform=${encodeURIComponent(name)}&version=${uuid(1)}`, true);
    expect(await screen.findByRole("alert")).toHaveTextContent("所选版本不属于此平台");
    expect(screen.queryByText("foreign-source")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByLabelText("config.dts 源码")).toHaveTextContent("correct-source");
    expect(screen.queryByRole("link", { name: "编辑平台配置" })).not.toBeInTheDocument();
  });

  it("keeps an older scoped list response from replacing the active search and filters on the server", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const { api, fetchImpl } = apiFor(async url => {
      const q = url.searchParams.get("q");
      if (!q) await pending;
      return { items: [{ name: q || "previous", currentVersion: null, draftRevision: 1, updatedAt: stamp }], total: 1 };
    });
    renderPage(api, "?kind=platform");
    await waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "搜索平台" }), "new");
    expect(await screen.findByRole("link", { name: "new" })).toBeVisible();
    await act(async () => { finish(); await pending; });
    expect(screen.queryByRole("link", { name: "previous" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "new" })).toBeVisible();
  });
});
