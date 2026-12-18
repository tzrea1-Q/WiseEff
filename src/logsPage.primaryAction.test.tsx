import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getContextQuery } from "@/workbenchUi";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { LogAnalysisRepository, LogJobSnapshot } from "@/application/ports/LogAnalysisRepository";
import { initialState } from "@/infrastructure/mock/prototypeState";
import {
  createTestAuthClient,
  createTestDebuggingGateway,
  createTestLogAnalysisRepository,
  createTestParameterRepository,
  renderApp
} from "./test/harness";

// Keep cold transformation of both lazy pages and the separately loaded
// authenticated chat runtime outside the interaction waits.
beforeAll(async () => {
  await Promise.all([
    import("@/features/log-analysis/LogsPage"),
    import("@/ParametersPage"),
    import("@/features/agent/XiaozeProvider")
  ]);
});

const userState = { ...initialState, activeRoleId: "user" };
const completeLog = initialState.logs.find((log) => log.id === "log-auth") ?? initialState.logs[1];
const processingRerunLog = {
  ...completeLog,
  status: "Processing" as const,
  stage: "parse" as const,
  confidence: 16,
  updatedAtIso: "2026-05-26T09:00:00.000Z"
};
const queuedJob: LogJobSnapshot = {
  id: "job-rerun",
  kind: "log-analysis",
  logId: completeLog.id,
  runId: "run-rerun",
  status: "queued",
  progress: 0,
  currentStage: "parse",
  error: null,
  updatedAt: "2026-05-26T09:00:00.000Z"
};

function createAuthClient() {
  return createTestAuthClient({
    user: {
      id: "user-api",
      organizationId: "org-api",
      name: "API User",
      email: "api@example.com",
      title: "Engineer",
      isActive: true
    },
    organization: { id: "org-api", name: "API Org" },
    roles: [{ projectId: userState.activeProjectId, roleId: "hardware-user" }],
    permissions: ["logs:view", "logs:upload"]
  });
}

function createLogRepository(overrides: Partial<LogAnalysisRepository> = {}): LogAnalysisRepository {
  return createTestLogAnalysisRepository(initialState.logs, {
    getLog: vi.fn().mockResolvedValue(processingRerunLog),
    getJob: vi.fn().mockResolvedValue({ ...queuedJob, status: "complete", progress: 100, currentStage: "report" }),
    rerunLog: vi.fn().mockResolvedValue({ log: processingRerunLog, job: queuedJob }),
    ...overrides
  });
}

function renderApiLogs(repository = createLogRepository()) {
  renderApp({
    path: "/logs",
    initialAppState: userState,
    runtimeMode: "api",
    ports: {
      authClient: createAuthClient(),
      debuggingGateway: createTestDebuggingGateway({
        listDevices: vi.fn().mockResolvedValue([]),
        listParameters: vi.fn().mockResolvedValue([]),
        detectTargets: vi.fn().mockResolvedValue([])
      }),
      logAnalysisRepository: repository,
      parameterRepository: createTestParameterRepository({
        listProjects: vi.fn().mockResolvedValue([]),
        listParameters: vi.fn().mockResolvedValue([]),
        getParameter: vi.fn().mockResolvedValue(initialState.parameters[0])
      })
    }
  });
  return repository;
}

async function waitForApiRuntime(repository: LogAnalysisRepository) {
  await waitFor(() => expect(repository.listLogs).toHaveBeenCalled());
  await waitFor(() => expect(document.querySelector(".api-runtime-sync-banner")).not.toBeInTheDocument());
}

async function selectReportAction(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "更多" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("LogsPage api rerun wiring", () => {
  it("navigates a verified canonical link to its exact project Binding", async () => {
    const linkedLog = { ...completeLog, relatedParameterId: "binding-exact", relatedParameterProjectId: "project-exact" };
    const repository = renderApiLogs(createLogRepository({
      listLogs: vi.fn().mockResolvedValue(initialState.logs.map((log) => log.id === linkedLog.id ? linkedLog : log)),
      getLog: vi.fn().mockResolvedValue(linkedLog)
    }));
    await waitForApiRuntime(repository);

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    fireEvent.click(screen.getByRole("button", { name: "查看关联参数" }));
    expect(window.location.pathname).toBe("/parameters");
    expect(window.location.search).toContain("project=project-exact");
    expect(window.location.search).toContain("bindingId=binding-exact");
    expect(window.location.search).not.toContain("parameter=");
  });

  it("does not route an unverified legacy association into a current Binding", async () => {
    const linkedLog = { ...completeLog, relatedParameterId: "legacy-binding-id" };
    const repository = renderApiLogs(createLogRepository({
      listLogs: vi.fn().mockResolvedValue(initialState.logs.map((log) => log.id === linkedLog.id ? linkedLog : log)),
      getLog: vi.fn().mockResolvedValue(linkedLog)
    }));
    await waitForApiRuntime(repository);

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    expect(screen.queryByRole("button", { name: "查看关联参数" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "更多" }));
    expect(screen.queryByRole("menuitem", { name: "生成参数修改请求" })).not.toBeInTheDocument();
  });

  it("Complete log api rerun action calls repository rerunLog", async () => {
    const repository = renderApiLogs();
    await waitForApiRuntime(repository);

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    await selectReportAction("重新分析");

    expect(repository.rerunLog).toHaveBeenCalledWith({
      logId: "log-auth",
      analysisQuestion: completeLog.analysisQuestion
    });
  });

  it("shows an inline failure when api rerun rejects", async () => {
    const repository = renderApiLogs(createLogRepository({ rerunLog: vi.fn().mockRejectedValue(new Error("boom")) }));
    await waitForApiRuntime(repository);

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    await selectReportAction("重新分析");

    expect(repository.rerunLog).toHaveBeenCalledWith({
      logId: "log-auth",
      analysisQuestion: completeLog.analysisQuestion
    });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("服务暂时不可用，请稍后重试。"));
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("explains unavailable canonical context without replacing the old report", async () => {
    const repository = renderApiLogs(createLogRepository({
      rerunLog: vi.fn().mockRejectedValue(new WiseEffApiError("CONFLICT", "Unavailable", {
        reason: "related-parameter-unavailable"
      }, "request-904"))
    }));
    await waitForApiRuntime(repository);
    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    const reportBefore = document.querySelector(".logs-conclusion-actions")?.parentElement?.textContent;
    await selectReportAction("重新分析");
    await waitFor(() => expect(document.body).toHaveTextContent("关联参数已删除或其规范值、来源快照不可用"));
    expect(document.body).toHaveTextContent("已有报告保持不变");
    expect(document.querySelector(".logs-conclusion-actions")?.parentElement?.textContent).toBe(reportBefore);
  });
});

describe("getContextQuery", () => {
  it("accepts the binding alias without replacing an explicit bindingId", () => {
    expect(getContextQuery("?project=aurora&binding=binding-1")).toMatchObject({
      projectId: "aurora", bindingId: "binding-1", parameterId: ""
    });
    expect(getContextQuery("?bindingId=binding-1&binding=binding-2").bindingId).toBe("binding-1");
  });

  it("keeps an exact Binding target separate from the legacy parameter id", () => {
    const query = getContextQuery("?project=aurora&bindingId=binding-1&logId=log-1");

    expect(query).toMatchObject({ projectId: "aurora", bindingId: "binding-1", parameterId: "", logId: "log-1" });
  });

  it("返回 logId 字段", () => {
    const query = getContextQuery("?logId=log-active&project=aurora");

    expect(query.logId).toBe("log-active");
    expect(query.projectId).toBe("aurora");
  });

  it("无 logId 时返回空字符串", () => {
    const query = getContextQuery("?project=aurora");

    expect(query.logId).toBe("");
  });
});

describe("LogsPage · 主行动", () => {
  it("canonical 关联日志跳到精确项目 Binding", async () => {
    renderApp({
      path: "/logs",
      initialAppState: {
        ...userState,
        logs: userState.logs.map((log) => log.id === completeLog.id
          ? { ...log, relatedParameterId: "pbind-exact", relatedParameterProjectId: "project-exact" }
          : log)
      }
    });

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    fireEvent.click(screen.getByRole("button", { name: "查看关联参数" }));

    expect(window.location.pathname).toBe("/parameters");
    expect(window.location.search).toContain("project=project-exact");
    expect(window.location.search).toContain("bindingId=pbind-exact");
    expect(window.location.search).not.toContain("parameter=");
  });

  it("mock 关联日志以查看关联参数作为唯一主行动", async () => {
    renderApp({
      path: "/logs",
      initialAppState: {
        ...userState,
        logs: userState.logs.map((log) => log.id === completeLog.id
          ? { ...log, relatedParameterId: "aurora-battery-temp-target" }
          : log)
      }
    });

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    fireEvent.click(screen.getByRole("button", { name: "查看关联参数" }));

    expect(window.location.pathname).toBe("/parameters");
    expect(window.location.search).toContain("parameter=aurora-battery-temp-target");
    expect(window.location.search).toContain("logId=log-auth");
  });

  it("Complete 日志从更多菜单生成参数修改请求且 URL 带 logId", async () => {
    renderApp({ path: "/logs", initialAppState: userState });

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    await selectReportAction("生成参数修改请求");

    expect(window.location.pathname).toBe("/parameters");
    expect(window.location.search).toContain("logId=log-auth");
    expect(window.location.search).not.toContain("project=");
  });

  it("从日志跳到参数页后，修改原因预填日志结论", async () => {
    renderApp({ path: "/logs", initialAppState: userState });

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    await selectReportAction("生成参数修改请求");

    const reason = await screen.findByLabelText("修改原因");
    expect(reason).toHaveValue("依据日志 usb_pd_negotiation_20260503.log 分析：PD 协商在 9V/3A 档位稳定完成，未出现握手重试。");
  });

  it("点击导出报告会创建 Markdown 下载", async () => {
    renderApp({ path: "/logs", initialAppState: userState });

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    await selectReportAction("导出报告");

    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it("点击复制链接会写入包含 logId 的分享链接", async () => {
    renderApp({ path: "/logs", initialAppState: userState });

    const history = await screen.findByRole("complementary", { name: "历史日志记录" });
    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation/ }));
    await selectReportAction("复制链接");

    expect(await navigator.clipboard.readText()).toContain("logId=log-auth");
  });
});
