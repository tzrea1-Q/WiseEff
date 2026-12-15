import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import App from "./App";
import { ToastProvider } from "@/components/common/toast/ToastProvider";
import { LogsPage } from "@/features/log-analysis/LogsPage";
import type { KnowledgeCapability } from "@/domain/knowledge/rules";
import { initialState } from "@/infrastructure/mock/prototypeState";

// The deep link still goes through the real router and knowledge repository.
beforeAll(async () => { await import("@/features/knowledge/KnowledgePage"); });

const userState = { ...initialState, activeRoleId: "user" };

type LogsPageRuntime = NonNullable<Parameters<typeof LogsPage>[0]["runtime"]>;

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

async function renderLogsPage(path = "/logs") {
  window.history.replaceState(null, "", path);
  render(<App initialAppState={userState} />);
  await screen.findByRole("complementary", { name: "历史日志记录" });
}

function selectCompleteLog() {
  const history = screen.getByRole("complementary", { name: "历史日志记录" });
  fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
}

function renderStandaloneLogsPage(options: {
  relatedToLog: () => Promise<{ items: unknown[]; retrieval: unknown }>;
  capability?: KnowledgeCapability;
  canOpenKnowledge?: boolean;
}) {
  const runtime = {
    knowledgeRepository: { relatedToLog: options.relatedToLog }
  } as unknown as LogsPageRuntime;
  render(
    <ToastProvider>
      <LogsPage
        state={userState}
        dispatch={() => undefined}
        onNavigate={() => undefined}
        search=""
        runtime={runtime}
        knowledgeCapability={options.capability ?? { userId: "u-xu-yun", canView: true, canEdit: false, canManage: false }}
        canOpenKnowledge={options.canOpenKnowledge}
      />
    </ToastProvider>
  );
  selectCompleteLog();
}

describe("LogsPage · 相关知识", () => {
  it("知识库未开放时保留只读参考，不提供进入知识库的按钮", async () => {
    renderStandaloneLogsPage({
      canOpenKnowledge: false,
      relatedToLog: async () => ({
        items: [{ entryId: "entry-1", title: "只读排查参考", excerpt: "这段已发布经验仍可用于日志分析。" }],
        retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false }
      })
    });
    const section = within(await screen.findByRole("region", { name: "相关知识" }));
    expect(await section.findByText("只读排查参考")).toBeVisible();
    expect(section.getByText("这段已发布经验仍可用于日志分析。")).toBeVisible();
    expect(section.queryByRole("button")).not.toBeInTheDocument();
    expect(section.queryByRole("link")).not.toBeInTheDocument();
  });

  it.each(["history", "deep-link"])("Complete 日志从 %s 在报告中展示相关已发布知识,深链进入条目详情", async (source) => {
    const log = initialState.logs.find((record) => record.fileName.includes("usb_pd_negotiation"))!;
    await renderLogsPage(source === "deep-link" ? `/logs?logId=${log.id}` : "/logs");
    if (source === "history") selectCompleteLog();
    expect(screen.getByRole("tab", { name: "报告", selected: true })).toBeInTheDocument();

    const section = await screen.findByRole("region", { name: "相关知识" });
    expect(section).toBeVisible();
    const entryLink = await within(section).findByRole("button", { name: /PD 快充协议兼容性排查手册/ });
    expect(within(section).queryByText(/检索模式|仅全文检索/)).not.toBeInTheDocument();
    // Draft and archived fixtures never appear (published-only invariant).
    expect(within(section).queryByText(/小泽沉淀/)).not.toBeInTheDocument();
    expect(within(section).queryByText(/已归档/)).not.toBeInTheDocument();

    expect(screen.queryByRole("tab", { name: "相关" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "相关知识" })).toBeVisible();

    fireEvent.click(entryLink);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/knowledge");
    });
    expect(window.location.search).toContain("entryId=mock-kb-8");
    const detail = await screen.findByRole("dialog", { name: /PD 快充协议兼容性排查手册/ });
    expect(within(detail).getByText("已发布")).toBeInTheDocument();
  });

  it("Processing 日志不渲染相关知识区块", async () => {
    await renderLogsPage();

    const history = screen.getByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /charging_thermal_trace/ }));

    expect(screen.queryByRole("region", { name: "相关知识" })).not.toBeInTheDocument();
  });

  it("无 knowledge:view 能力时隐藏相关知识区块", () => {
    renderStandaloneLogsPage({
      relatedToLog: async () => ({ items: [], retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false } }),
      capability: { userId: "u-xu-yun", canView: false, canEdit: false, canManage: false }
    });

    expect(screen.queryByRole("region", { name: "相关知识" })).not.toBeInTheDocument();
  });

  it("没有相关条目时隐藏相关知识区", async () => {
    renderStandaloneLogsPage({
      relatedToLog: async () => ({ items: [], retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false } })
    });

    const section = await screen.findByRole("region", { name: "相关知识" });
    await waitFor(() => expect(section).not.toBeInTheDocument());
  });

  it("加载失败时展示错误态与重试入口", async () => {
    let failures = 0;
    renderStandaloneLogsPage({
      relatedToLog: async () => {
        if (failures === 0) {
          failures += 1;
          throw new Error("检索服务不可用");
        }
        return { items: [], retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false } };
      }
    });

    const section = await screen.findByRole("region", { name: "相关知识" });
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent("检索服务不可用");

    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(section).not.toBeInTheDocument());
  });
});
