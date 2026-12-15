import { describe, expect, it } from "vitest";
import { getPageByPath, getXiaozeContextSummary, navigationItems, utilityItems } from "./appConfig";

describe("WiseEff prototype configuration", () => {
  it("describes the project participation route with project-specific guidance", () => {
    expect(getPageByPath("/organization/projects")).toMatchObject({ path: "/organization/projects", title: "项目权限", subtitle: "按项目管理参数编辑、审核与合入权限" });
  });
  it("keeps the skill workspace deep link under the log-admin page gate", () => {
    expect(getPageByPath("/log-admin/skills/skill-charging")).toMatchObject({ key: "log-admin", path: "/log-admin/skills/skill-charging", title: "分析技能工作区" });
    expect(getPageByPath("/log-admin/skills/skill-charging/extra").path).toBe("/");
    expect(navigationItems.filter((item) => item.key === "log-admin")).toHaveLength(1);
  });
  it("names the personal workflow for both pending and completed submissions", () => {
    expect(getPageByPath("/parameter-changes")).toMatchObject({ label: "变更中心", title: "变更中心" });
    expect(getPageByPath("/parameter-submissions")).toMatchObject({ label: "我的提交", title: "我的提交" });
    expect(getPageByPath("/parameter-review")).toMatchObject({ label: "变更审阅", title: "变更审阅" });
  });
  it("keeps personal feedback deep links outside the sidebar navigation", () => {
    expect(getPageByPath("/feedback")).toMatchObject({ key: "feedback", title: "我的反馈" });
    expect([...navigationItems, ...utilityItems].map((item) => item.path)).not.toContain("/feedback");
  });
  it("exposes a single parameter admin sidebar entry with in-page project routes", () => {
    expect(navigationItems.map((item) => item.path)).toEqual([
      "/",
      "/parameter-home",
      "/parameters/definitions",
      "/parameters",
      "/parameter-changes",
      "/parameter-admin",
      "/dts-reload",
      "/node-debugging",
      "/debugging-admin",
      "/logs",
      "/log-admin",
      "/knowledge",
      "/knowledge-admin"
    ]);
    expect(navigationItems.filter((item) => item.key === "parameter-admin")).toHaveLength(1);
  });

  it("keeps one debugging-admin page key while resolving scope peers", () => {
    const parameter = getPageByPath("/debugging-admin");
    const nodes = getPageByPath("/debugging-admin/nodes");

    expect(parameter.key).toBe("debugging-admin");
    expect(parameter.subtitle).toContain("重载配置");
    expect(nodes.key).toBe("debugging-admin");
    expect(nodes.path).toBe("/debugging-admin/nodes");
    expect(nodes.subtitle).toContain("可调节点");
    expect(getXiaozeContextSummary("/debugging-admin")).toContain("重载配置");
    expect(getXiaozeContextSummary("/debugging-admin/nodes")).toContain("可调节点");
  });

  it("keeps one admin page key while resolving project deep links", () => {
    const organization = getPageByPath("/parameter-admin");
    const projects = getPageByPath("/parameter-admin/projects");
    const projectFiles = getPageByPath("/parameter-admin/projects/aurora/files");
    const projectConfiguration = getPageByPath("/parameter-admin/projects/aurora/configuration");

    expect(organization.key).toBe("parameter-admin");
    expect(organization.label).toBe("参数后台");
    expect(organization.title).toContain("参数管理后台");
    expect(getXiaozeContextSummary("/parameter-admin")).toContain("参数定义管理");

    expect(projects.key).toBe("parameter-admin");
    expect(projects.path).toBe("/parameter-admin/projects");
    expect(getXiaozeContextSummary("/parameter-admin/projects")).toContain("配置工作台");

    expect(projectFiles.key).toBe("parameter-admin");
    expect(projectFiles.path).toBe("/parameter-admin/projects/aurora/files");
    expect(projectFiles.subtitle).toBe("配置工作台");
    expect(projectConfiguration.key).toBe("parameter-admin");
    expect(projectConfiguration.path).toBe("/parameter-admin/projects/aurora/configuration");
    expect(projectConfiguration.subtitle).toBe("配置工作台");
  });

  it.each(["specs", "specs/identity-mapping", "modules", "modules/queue", "sources", "projects"])(
    "uses the parameter admin default subtitle on %s", (route) => {
      const adminNavigation = navigationItems.find((item) => item.key === "parameter-admin");
      expect(getPageByPath(`/parameter-admin/${route}`).subtitle).toBe(adminNavigation?.subtitle);
    }
  );

  it("does not resolve the retired construction routes", () => {
    expect(getPageByPath("/parameter-admin-next").path).toBe("/");
    expect(getPageByPath("/parameter-admin-next/projects").path).toBe("/");
  });

  it("returns page-specific Xiaoze context summaries", () => {
    expect(getXiaozeContextSummary("/parameters")).toContain("快充电流");
    expect(getXiaozeContextSummary("/logs")).toContain("日志");
    expect(getXiaozeContextSummary("/node-debugging")).toContain("HDC");
  });

  it("can resolve unknown paths back to the home page", () => {
    expect(getPageByPath("/missing").path).toBe("/");
  });

  it("uses the latest WiseEff brand theme on the home page", () => {
    const homePage = getPageByPath("/");

    expect(homePage.title).toBe("雷泽");
    expect(homePage.subtitle).toBe("业务流程里的 AI 协同工作系统");
  });

  it("redirects the former dashboard to the log back office with only two log navigation entries", () => {
    const page = getPageByPath("/log-dashboard");

    expect(page.key).toBe("log-admin");
    expect(page.path).toBe("/log-admin");
    expect(page.label).toBe("日志后台");
    expect(page.group).toBe("日志分析");
    expect(navigationItems.filter((item) => item.group === "日志分析").map((item) => item.label)).toEqual(["智能分析", "日志后台"]);
  });

  it("labels the parameter homepage as the user workbench and the logs admin as the back office", () => {
    const parameterHome = getPageByPath("/parameter-home");
    const logAdmin = getPageByPath("/log-admin");

    expect(parameterHome.label).toBe("我的工作台");
    expect(parameterHome.group).toBe("参数管理");
    expect(parameterHome.title).toBe("我的工作台");
    expect(parameterHome.subtitle).toBe("");
    expect(logAdmin.label).toBe("日志后台");
    expect(logAdmin.group).toBe("日志分析");
  });

  it("exposes a dedicated node debugging route", () => {
    const page = getPageByPath("/node-debugging");
    expect(page.key).toBe("node-debugging");
    expect(page.label).toBe("节点调试");
    expect(page.group).toBe("调试平台");
    expect(getXiaozeContextSummary("/node-debugging")).toContain("HDC");
  });

  it("resolves organization administration peers and permanently redirects the retired user-permissions path", () => {
    const page = getPageByPath("/organization");
    const members = getPageByPath("/organization/members");
    const legacy = getPageByPath("/user-permissions");

    expect(page.key).toBe("user-permissions");
    expect(page.path).toBe("/organization");
    expect(page.subtitle).toContain("统计");
    expect(members.key).toBe("user-permissions");
    expect(members.path).toBe("/organization/members");
    expect(members.subtitle).toContain("成员");
    expect(legacy.path).toBe("/organization/members");
    expect(getXiaozeContextSummary("/organization")).toContain("统计");
    expect(getXiaozeContextSummary("/organization/members")).toContain("成员");
    expect(navigationItems.map((item) => item.path)).not.toContain("/organization");
    expect(navigationItems.map((item) => item.path)).not.toContain("/user-permissions");
  });

  it("keeps the retired parameter debugging route resolvable outside normal navigation", () => {
    expect(navigationItems.map((item) => item.path)).not.toContain("/debugging");
    expect(navigationItems.map((item) => item.path)).toEqual(expect.arrayContaining(["/node-debugging"]));
    const page = getPageByPath("/debugging");

    expect(page.key).toBe("debugging");
    expect(page.path).toBe("/debugging");
    expect(page.title).toBe("页面暂时不可用");
    expect(getXiaozeContextSummary("/debugging")).toContain("下线");
  });

  it("keeps the retired comparison route resolvable outside normal navigation", () => {
    const page = getPageByPath("/parameter-comparison");

    expect(navigationItems.map((item) => item.path)).not.toContain("/parameter-comparison");
    expect(page.key).toBe("parameter-comparison");
    expect(page.path).toBe("/parameter-comparison");
    expect(page.title).toBe("页面不可用");
    expect(getXiaozeContextSummary("/parameter-comparison")).toContain("已下线");
  });

  it("makes organization administration a utility route", () => {
    const organizationAdmin = utilityItems.find((item) => item.label.includes("组织管理"));

    expect(organizationAdmin?.path).toBe("/organization");
  });

  it("keeps admin utilities discoverable", () => {
    expect(utilityItems.map((item) => item.label)).toEqual(["工作流发布", "反馈管理", "审计中心", "组织管理"]);
    expect(getPageByPath("/platform/organizations")).toMatchObject({ key: "platform-organizations", title: "组织目录" });
  });

  it("does not expose a disabled Agent utility item", () => {
    expect(utilityItems.map((item) => item.label)).not.toContain("Agent 能力");
  });
});

describe("retired platform console", () => {
  it("has no navigation entry or dedicated route", () => {
    expect([...navigationItems, ...utilityItems].map(item => item.path)).not.toContain("/platform-console");
    expect(getPageByPath("/platform-console")).toEqual(getPageByPath("/"));
  });
});
