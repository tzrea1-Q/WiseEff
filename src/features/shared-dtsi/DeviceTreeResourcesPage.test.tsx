import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { DeviceTreeResourcesPage } from "./DeviceTreeResourcesPage";

it("switches the resource list, filters and empty state together", async () => {
  const apiClient = createApiClient({
    baseUrl: "",
    fetchImpl: async () => new Response(JSON.stringify({ items: [], total: 0 }))
  });
  const props = { apiClient, canWrite: false, onNavigate: vi.fn() };
  const { rerender } = render(<DeviceTreeResourcesPage {...props} search="" />);
  const packages = screen.getByRole("region", { name: "共享 DTSI" });
  expect(within(packages).getByRole("group", { name: "共享 DTSI筛选" })).toBeVisible();
  expect(await within(packages).findByText("暂无可用资源包")).toBeVisible();

  rerender(<DeviceTreeResourcesPage {...props} search="?kind=platform" />);
  expect(packages).not.toBeInTheDocument();
  const platforms = screen.getByRole("region", { name: "平台 config.dts" });
  expect(within(platforms).getByRole("group", { name: "平台 config.dts筛选" })).toBeVisible();
  expect(await within(platforms).findByText("暂无平台配置")).toBeVisible();
});
