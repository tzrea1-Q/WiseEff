import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkLegacyUsage } from "./ui-legacy-usage";
import { checkUiSourceGraph } from "./ui-source-graph";
import {
  buildBaseline,
  collectUiStandardsViolations,
  compareWithBaseline,
  countByRule,
  formatComparisonReport,
  scanCssContent,
  scanTsContent,
  uiRuleIds,
  type UiStandardsBaseline,
  type UiViolation
} from "./check-ui-standards";

const tempRoots: string[] = [];

async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "wiseeff-ui-check-"));
  tempRoots.push(root);
  return root;
}

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const filePath = path.join(root, relativePath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function rules(violations: UiViolation[]): string[] {
  return violations.map((violation) => violation.rule);
}

describe("scanCssContent raw-color", () => {
  it("allows raw literals inside :root, .dark, and @theme token blocks", () => {
    const css = [
      ":root {",
      "  --accent: #0052cc;",
      "  --accent-hover: color-mix(in srgb, var(--accent) 88%, #000);",
      "}",
      "@theme inline {",
      "  --color-ring: oklch(0.708 0 0);",
      "}",
      ".dark {",
      "  --border: oklch(1 0 0 / 10%);",
      "}"
    ].join("\n");

    expect(scanCssContent("src/styles.css", css)).toEqual([]);
  });

  it("flags hex, rgb(), rgba(), hsl(), and oklch() literals outside token blocks", () => {
    const css = [
      ".card {",
      "  color: #111827;",
      "  background: rgba(15, 23, 42, 0.5);",
      "  border-color: hsl(210 40% 96%);",
      "  outline-color: oklch(0.7 0 0);",
      "}"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(rules(violations)).toEqual(["raw-color", "raw-color", "raw-color", "raw-color"]);
    expect(violations[0]).toMatchObject({ file: "src/styles.css", line: 2 });
  });

  it("allows color-mix over tokens but flags literals inside color-mix", () => {
    const css = [
      ".a { background: color-mix(in srgb, var(--accent) 12%, var(--surface)); }",
      ".b { background: color-mix(in srgb, var(--accent) 88%, #000); }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ rule: "raw-color", line: 2 });
  });

  it("ignores comments, keyword colors, and string contents such as data URIs", () => {
    const css = [
      "/* #ff0000 rgba(0,0,0,.5) */",
      ".a {",
      "  color: transparent;",
      "  caret-color: currentColor;",
      "  background-color: inherit;",
      '  background-image: url("data:image/svg+xml,%23fff #abcdef");',
      "  /* color: #123456; */",
      "}"
    ].join("\n");

    expect(scanCssContent("src/styles.css", css)).toEqual([]);
  });

  it("reports the starting line of multi-line declarations", () => {
    const css = [".a {", "  background: linear-gradient(", "    #ffffff,", "    var(--bg)", "  );", "}"].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ rule: "raw-color", line: 2 });
  });
});

describe("scanCssContent raw-z-index", () => {
  it("flags numeric z-index and calc escape hatches but allows var(--z-*)", () => {
    const css = [
      ".a { z-index: 60; }",
      ".b { z-index: var(--z-toast); }",
      ".c { z-index: calc(var(--z-toast) + 1); }",
      ".d { z-index: auto; }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations.map((violation) => violation.line)).toEqual([1, 3]);
    expect(rules(violations)).toEqual(["raw-z-index", "raw-z-index"]);
  });
});

describe("scanCssContent raw-font-size", () => {
  it("flags px/rem/em literals outside token blocks and allows var(--text-*)", () => {
    const css = [
      ":root { --text-base: 13px; }",
      ".a { font-size: 14px; }",
      ".b { font-size: 0.875rem; }",
      ".c { font-size: var(--text-sm); }",
      ".d { font-size: 0; }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations.map((violation) => violation.line)).toEqual([2, 3]);
    expect(rules(violations)).toEqual(["raw-font-size", "raw-font-size"]);
  });
});

describe("scanCssContent raw-shadow", () => {
  it("exempts pure var(--shadow-*)/var(--ring) combinations and none", () => {
    const css = [
      ".a { box-shadow: var(--shadow-1); }",
      ".b { box-shadow: var(--shadow-2), var(--ring); }",
      ".c { box-shadow: inset var(--shadow-1); }",
      ".d { box-shadow: none; }"
    ].join("\n");

    expect(scanCssContent("src/styles.css", css)).toEqual([]);
  });

  it("flags box-shadow declarations containing literal geometry or colors", () => {
    const css = [
      ".a { box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06); }",
      ".b { box-shadow: var(--shadow-1), 0 0 0 1px var(--border); }",
      ":root { --shadow-1: 0 1px 2px rgba(15, 23, 42, 0.06); }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    // Line 1 also produces one raw-color violation for the rgba literal.
    expect(violations.filter((violation) => violation.rule === "raw-shadow").map((violation) => violation.line)).toEqual([
      1, 2
    ]);
  });
});

describe("scanCssContent raw-spacing", () => {
  it("flags px/rem/em literals on spacing properties outside token blocks and allows var(--space-*)", () => {
    const css = [
      ":root { --space-2: 8px; }",
      ".a { padding: 8px; }",
      ".b { margin: 0.5rem; }",
      ".c { gap: var(--space-3); }",
      ".d { padding: 0; }",
      ".e { margin: auto; }",
      ".f { padding: 50%; }",
      ".g { padding: calc(8px + var(--space-2)); }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations.map((violation) => violation.line)).toEqual([2, 3, 8]);
    expect(rules(violations)).toEqual(["raw-spacing", "raw-spacing", "raw-spacing"]);
  });

  it("does not flag width, height, inset, or border-width lengths", () => {
    const css = [
      ".a { width: 8px; }",
      ".b { height: 16px; }",
      ".c { top: 4px; }",
      ".d { inset: 8px 16px; }",
      ".e { border-width: 2px; }"
    ].join("\n");

    expect(scanCssContent("src/styles.css", css)).toEqual([]);
  });
});

describe("scanCssContent raw-radius", () => {
  it("flags raw border-radius lengths outside token blocks and allows var(--radius-*)", () => {
    const css = [
      ":root { --radius-md: 8px; }",
      ".a { border-radius: 8px; }",
      ".b { border-top-left-radius: 12px; }",
      ".c { border-radius: var(--radius-lg); }",
      ".d { border-radius: 0; }",
      ".e { border-radius: 0px; }",
      ".f { border-radius: 10px; }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations.map((violation) => violation.line)).toEqual([2, 3, 7]);
    expect(rules(violations)).toEqual(["raw-radius", "raw-radius", "raw-radius"]);
  });
});

describe("scanCssContent ease-keyword", () => {
  it("flags bare ease/ease-in/ease-out/ease-in-out in transition and animation", () => {
    const css = [
      ".a { transition: all 0.2s ease; }",
      ".b { transition: opacity 120ms ease-in-out; }",
      ".c { animation-timing-function: ease-out; }",
      ".d { transition: opacity var(--duration-fast) var(--ease-out); }",
      ".e { animation: modal-enter var(--duration-slow) var(--ease-in-out); }",
      ".f { animation-name: release-ease; }"
    ].join("\n");

    const violations = scanCssContent("src/styles.css", css);
    expect(violations.map((violation) => violation.line)).toEqual([1, 2, 3]);
    expect(rules(violations)).toEqual(["ease-keyword", "ease-keyword", "ease-keyword"]);
  });
});

describe("scanTsContent", () => {
  it("rejects actual native JSX selects at zero baseline and gives the shared-control fix", () => {
    const source = [
      "export const Filters = () => (<>",
      "  <select",
      '    aria-label="协议"',
      "  ><option>全部</option></select>",
      "  <select />",
      "</>);"
    ].join("\n");
    const violations = scanTsContent("src/pages/Filters.tsx", source);

    expect(violations).toEqual([
      { rule: "native-select", file: "src/pages/Filters.tsx", line: 2, detail: "Native <select>" },
      { rule: "native-select", file: "src/pages/Filters.tsx", line: 5, detail: "Native <select>" }
    ]);
    const report = formatComparisonReport(compareWithBaseline(violations, { rules: {} }));
    expect(report.failed).toBe(true);
    expect(report.text).toContain("src/pages/Filters.tsx:2");
    expect(report.text).toContain("SelectControl");
    expect(report.text).toContain("ColumnFilter");
    expect(report.text).toContain("ModuleTreeSelect");
    for (const tag of [
      "< select />", "<\nselect />", "<select {...props} />",
      "< /* separator */ select />", "< // separator\nselect />",
      "<\\u0073elect />", "<se\\u006cect />",
    ]) {
      expect(scanTsContent("src/pages/Filters.tsx", `const Filters = () => ${tag};`).filter((violation) => violation.rule === "native-select"), tag).toHaveLength(1);
    }
  });

  it("allows shared controls, native buttons and select examples in non-JSX syntax", () => {
    const source = [
      'const example = "<select>";',
      "const template = `<select />`;",
      "// <select />",
      "/* <select /> */",
      "const matches = /<select/;",
      "export const Filters = () => (",
      '  <div title="<select>">',
      "    {/* <select /> */}",
      "    <SelectControl />",
      "    <ColumnFilter />",
      "    <ModuleTreeSelect />",
      "    <UI.select />",
      "    <selectable />",
      "    <button>编辑</button>",
      "  </div>",
      ");"
    ].join("\n");

    expect(scanTsContent("src/pages/Filters.tsx", source)).toEqual([]);
    expect(scanTsContent("scripts/check-ui-standards.test.ts", source)).toEqual([]);
  });

  it("exempts only the reviewed native fixture path, keeping other UI rules active", () => {
    const source = 'const NativeFixture = () => <select style={{ zIndex: 60 }} />;';

    expect(rules(scanTsContent("src/test/compactControls.test.tsx", source))).toEqual(["raw-z-index"]);
    expect(rules(scanTsContent("src/pages/compactControls.test.tsx", source))).toEqual([
      "native-select", "raw-z-index"
    ]);
  });

  it("flags window.confirm and window.alert calls but not comments or strings", () => {
    const source = [
      "export function remove() {",
      "  if (window.confirm(\"确认删除?\")) {",
      "    window.alert(\"done\");",
      "  }",
      "  // never call window.confirm( here",
      "  const hint = \"window.confirm(is forbidden)\";",
      "  return hint;",
      "}"
    ].join("\n");

    const violations = scanTsContent("src/foo.ts", source);
    expect(rules(violations)).toEqual(["window-confirm", "window-confirm"]);
    expect(violations.map((violation) => violation.line)).toEqual([2, 3]);
  });

  it("flags numeric zIndex literals in TSX but not token injection", () => {
    const source = [
      "const style = {",
      "  zIndex: 60,",
      "};",
      "const ok = { zIndex: \"var(--z-dropdown)\" };",
      "interface Props { zIndex: number }"
    ].join("\n");

    const violations = scanTsContent("src/Column.tsx", source);
    expect(rules(violations)).toEqual(["raw-z-index"]);
    expect(violations[0].line).toBe(2);
  });

  it("does not apply TSX-only rules to plain .ts files", () => {
    const violations = scanTsContent("src/foo.ts", "const style = { zIndex: 60 };");
    expect(violations).toEqual([]);
  });

  it("flags hand-rolled modal-backdrop divs outside ModalDialog", () => {
    const offending = '<div className="modal-backdrop wizard-backdrop">';
    const scoped = '<ModalDialog backdropClassName="param-admin-modal-backdrop" />';
    const query = "document.querySelector('.modal-backdrop');";

    expect(rules(scanTsContent("src/Wizard.tsx", offending))).toEqual(["hand-rolled-backdrop"]);
    expect(scanTsContent("src/Wizard.tsx", scoped)).toEqual([]);
    expect(scanTsContent("src/Wizard.tsx", query)).toEqual([]);
    expect(scanTsContent("src/components/common/ModalDialog.tsx", offending)).toEqual([]);
  });

  it("flags fixed english chrome residues in JSX text but not quoted data values", () => {
    const source = [
      "const user = { lastActive: \"just now\", seen: \"2h ago\" };",
      "export const Chrome = () => (",
      "  <div>",
      "    <span>Showing {from} of {total}</span>",
      "    <th>Report ID</th>",
      "    <td>just now</td>",
      "    <td>3h ago</td>",
      "  </div>",
      ");"
    ].join("\n");

    const violations = scanTsContent("src/Chrome.tsx", source);
    expect(rules(violations)).toEqual(["english-chrome", "english-chrome", "english-chrome", "english-chrome"]);
    expect(violations.map((violation) => violation.line)).toEqual([4, 5, 6, 7]);
  });
});

describe("collectUiStandardsViolations", () => {
  it("reports unused modules even in a disconnected cycle or when a test imports them", async () => {
    const root = await createTempRoot();
    await write(root, "src/main.tsx", 'import "./active";');
    await write(root, "src/active.ts", "export const active = true;");
    await write(root, "src/old.ts", 'export * from "./unused";');
    await write(root, "src/unused.ts", 'import "./old";');
    await write(root, "src/example.test.ts", 'import "./old";');
    await write(root, "src/globals.d.ts", "declare const name: string;");
    const findings = await collectUiStandardsViolations(root);
    expect(findings.map(item => item.file)).toEqual(["src/old.ts", "src/unused.ts"]);
    expect(findings.every(item => item.detail.includes("No source path"))).toBe(true);
  });

  it("follows lazy routes, re-exports, types, index files and worker URLs without following comments", () => {
    const files = new Map([
      ["src/main.tsx", 'import("@/feature"); // import("./dead")'],
      ["src/feature/index.ts", 'export * from "./screen.js";'],
      ["src/feature/screen.tsx", 'import type { T } from "../model"; new Worker(new URL("./fold.worker.ts", import.meta.url));'],
      ["src/feature/fold.worker.ts", 'import "/src/model.ts";'],
      ["src/model.ts", 'export type T = import("./api").T;'],
      ["src/api.ts", 'export type T = number;'],
      ["src/dead.ts", "export {};"]
    ]);
    expect(checkUiSourceGraph(files).map(item => item.file)).toEqual(["src/dead.ts"]);
  });

  it("blocks test-only modules before tree shaking and dynamic paths that hide dependencies", () => {
    const findings = checkUiSourceGraph(new Map([
      ["src/main.tsx", 'import "./view";'],
      ["src/view.ts", 'import "@/test/retired-ui.css";\nexport * from "./A.test";\nimport(viewPath);'],
      ["src/A.test.tsx", "export {};"]
    ]));
    expect(findings.map(item => item.line)).toEqual([1, 2, 3]);
    expect(findings[0].detail).toContain("test fixture");
    expect(findings[1].detail).toContain("test fixture");
    expect(findings[2].detail).toContain("explicit module path");
  });
  it("walks src css and ts/tsx files and reports repo-relative posix paths", async () => {
    const root = await createTempRoot();
    await write(root, "src/styles.css", ":root { --accent: #0052cc; }\n.a { color: #111827; }\n");
    await write(root, "src/components/Foo.tsx", "const s = { zIndex: 50 };\n");
    await write(root, "src/pages/Filters.tsx", "export const Filters = () => <select />;\n");
    await write(root, "scripts/fixture.tsx", "export const Fixture = () => <select />;\n");
    await write(root, "src/util.ts", "window.confirm(\"x\");\n");

    const violations = await collectUiStandardsViolations(root);

    expect(violations).toEqual([
      { rule: "raw-z-index", file: "src/components/Foo.tsx", line: 1, detail: "zIndex: 50" },
      { rule: "native-select", file: "src/pages/Filters.tsx", line: 1, detail: "Native <select>" },
      { rule: "raw-color", file: "src/styles.css", line: 2, detail: "color: … #111827 …" },
      { rule: "window-confirm", file: "src/util.ts", line: 1, detail: "window.confirm(…)" }
    ]);
  });
});

describe("compareWithBaseline", () => {
  const violation = (rule: UiViolation["rule"], file: string, line: number): UiViolation => ({
    rule,
    file,
    line,
    detail: "x"
  });

  it("fails a rule when its count exceeds the baseline and pinpoints grown files", () => {
    const baseline: UiStandardsBaseline = {
      rules: { "raw-color": { count: 2, files: { "src/styles.css": 2 } } }
    };
    const violations = [
      violation("raw-color", "src/styles.css", 10),
      violation("raw-color", "src/styles.css", 20),
      violation("raw-color", "src/new.css", 3)
    ];

    const comparisons = compareWithBaseline(violations, baseline);
    const rawColor = comparisons.find((comparison) => comparison.rule === "raw-color");

    expect(rawColor).toMatchObject({ current: 3, baseline: 2, status: "exceeded" });
    expect(rawColor?.newViolations).toEqual([violation("raw-color", "src/new.css", 3)]);
  });

  it("treats counts below baseline as improvements and equal counts as ok", () => {
    const baseline: UiStandardsBaseline = {
      rules: {
        "raw-color": { count: 3 },
        "ease-keyword": { count: 1 }
      }
    };
    const violations = [violation("raw-color", "src/styles.css", 1), violation("ease-keyword", "src/styles.css", 2)];

    const comparisons = compareWithBaseline(violations, baseline);

    expect(comparisons.find((comparison) => comparison.rule === "raw-color")?.status).toBe("improved");
    expect(comparisons.find((comparison) => comparison.rule === "ease-keyword")?.status).toBe("ok");
  });

  it("treats missing baseline entries as zero so hard-forbidden rules fail on first violation", () => {
    const comparisons = compareWithBaseline([violation("window-confirm", "src/a.tsx", 1)], { rules: {} });
    const windowConfirm = comparisons.find((comparison) => comparison.rule === "window-confirm");

    expect(windowConfirm).toMatchObject({ current: 1, baseline: 0, status: "exceeded" });
  });
});

describe("buildBaseline", () => {
  it("covers every rule, keeps notes, and records per-file counts for non-zero rules", () => {
    const previous: UiStandardsBaseline = {
      rules: { "window-confirm": { count: 0, note: "Hard-forbidden." } }
    };
    const violations: UiViolation[] = [
      { rule: "raw-color", file: "src/styles.css", line: 1, detail: "x" },
      { rule: "raw-color", file: "src/styles.css", line: 2, detail: "x" }
    ];

    const baseline = buildBaseline(violations, previous);

    expect(Object.keys(baseline.rules)).toEqual(uiRuleIds);
    expect(baseline.rules["raw-color"]).toEqual({ count: 2, files: { "src/styles.css": 2 } });
    expect(baseline.rules["window-confirm"]).toEqual({ count: 0, note: "Hard-forbidden." });
    expect(countByRule(violations)["raw-color"].count).toBe(2);
  });
});

describe("Ant Design boundary", () => {
  const path = "src/components/ParameterTablePager.tsx";
  const scan = (source: string, file = path) => scanTsContent(file, source).filter(item => item.rule === "design-system");
  it("keeps the app shell and feature controls separate", () => {
    expect(scan('import { Button } from "antd"; const x = <DesignProvider><Button /></DesignProvider>')).toEqual([]);
    expect(scan('import { Button } from "antd";', "src/App.tsx")).toHaveLength(1);
    expect(scan('export { Button } from "antd";', "src/ui.ts")).toHaveLength(1);
    expect(scan('const x = import("antd");', "src/main.tsx")).toHaveLength(1);
    expect(scan('const x = <button />;', "src/features/legacy.tsx")).toEqual([]);
    expect(scan('import "antd/dist/reset.css"; const x = <DesignProvider>content</DesignProvider>;')).toHaveLength(1);
    expect(scanCssContent("src/styles.css", '@import "antd/dist/reset.css";')).toHaveLength(1);
  });
  it("detects missing providers, mixed controls and direct native markup", () => {
    expect(scan('import { message as notify } from "antd"; const x = <DesignProvider>content</DesignProvider>;')).toHaveLength(1);
    expect(scan('import * as Ant from "antd"; const x = <DesignProvider>content</DesignProvider>;')).toHaveLength(1);
    expect(scan('import { DesignProvider } from "./DesignProvider.tsx";', "src/App.tsx")).toHaveLength(1);
    expect(scan('const x = <Button />;')[0]?.detail).toMatch(/Missing/);
    expect(scan('import { Button } from "@/components/ui/button"; const x = <DesignProvider><input /><button/></DesignProvider>')).toHaveLength(3);
  });
  it("protects parameter administration and the shared lazy debug form", () => {
    const action = 'import { Button } from "antd"; const x = <DesignProvider><Button /></DesignProvider>';
    for (const file of [
      "src/features/parameter-catalog/CatalogPage.tsx",
      "src/features/parameter-catalog-governance/BatchRegistrationTable.tsx",
      "src/components/admin/ProjectAdminFormDialog.tsx",
      "src/components/admin/ModuleDefinitionForm.tsx",
      "src/components/parameter-topology/ParameterSpecDetail.tsx",
      "src/components/parameters/StructuredValueEditor.tsx",
      "src/features/parameter-home/components/ProjectDestinationDialog.tsx",
      "src/components/parameter-topology/ModuleMoveDialog.tsx"
    ]) {
      expect(scan(action, file)).toEqual([]);
      expect(scan(action + "const y = <button />;", file)[0]?.detail).toMatch(/Native control/);
    }
    expect(scan(action, "src/components/admin/ModuleManagementTreeRows.tsx").length).toBeGreaterThan(0);
    const tip = 'import { Tooltip } from "antd"; const x = <DesignProvider><Tooltip /></DesignProvider>';
    expect(scan(tip, "src/components/parameter-topology/FieldInfoTip.tsx")).toHaveLength(1);
    expect(scan(tip, "src/features/log-skills/SkillWorkspace.tsx")).toEqual([]);
    expect(scan(tip, "src/features/shared-dtsi/SharedDtsiPage.tsx")).toEqual([]);
    expect(scan(tip, "src/components/admin/ModuleDefinitionForm.tsx")).toHaveLength(1);
  });
  it("keeps project and review controls inside the shared design boundary", () => {
    const controls = 'import { Button } from "antd"; const x = <DesignProvider><Button /></DesignProvider>';
    for (const file of [
      "src/ProjectParameterInitializationWizard.tsx",
      "src/components/parameter-topology/DtsBindingDetailDialog.tsx",
      "src/components/project-configuration-workbench/WorkbenchCommandBar.tsx",
      "src/components/project-configuration-workbench/WorkbenchTaskDock.tsx",
      "src/features/parameter-review/ReviewInboxActions.tsx"
    ]) {
      expect(scan(controls, file)).toEqual([]);
      expect(scan(controls + 'const y = <><input type="file" hidden /><button /></>;', file)).toHaveLength(2);
    }
  });
  it("limits dense log selections to one typed toggle in each designated editor", () => {
    const wrap = (children: string) => `const x = <DesignProvider>${children}</DesignProvider>`;
    const workspace = "src/features/log-skills/SkillWorkspace.tsx";
    const tooltip = 'import { Tooltip } from "antd";' + wrap("<Tooltip />");
    expect(scan(tooltip, workspace)).toEqual([]);
    for (const [name, className] of [
      ["FrameEditor", "skill-frame-byte"], ["SkillSamplePane", "skill-sample-line skill-sample-line--selectable"]
    ]) {
      const file = `src/features/log-skills/${name}.tsx`;
      const toggle = `<button type="button" className="${className}" aria-pressed={active} />`;
      expect(scan(wrap(toggle), file)).toEqual([]);
      expect(scan(wrap(toggle), workspace)).toHaveLength(1);
      expect(scan(tooltip, file)).toHaveLength(1);
      for (const invalid of [toggle + toggle, toggle.replace(className, "ordinary"), toggle.replace("aria-pressed", "title"),
        toggle.replace('type="button"', 'type="submit"'), toggle.replace("/>", "{...props} />")]) {
        expect(scan(wrap(invalid), file)).toHaveLength(1);
      }
    }
  });
  it("keeps native inputs out of logs and knowledge except for the shared OS picker", () => {
    const file = "src/components/common/FileDropZone.tsx";
    const wrap = (children: string) => `const x = <DesignProvider>${children}</DesignProvider>`;
    const picker = '<input {...props} type="file" />';
    expect(scan(wrap(picker), file)).toEqual([]);
    expect(scan(wrap(picker + picker), file)).toHaveLength(1);
    expect(scan(wrap('<input type="file" {...props} />'), file)).toHaveLength(1);
    expect(scan(wrap('<input type="text" />'), file)).toHaveLength(1);
    for (const page of ["src/LogAdminPage.tsx", "src/features/log-analysis/LogsPage.tsx",
      "src/features/log-skills/SkillWorkspace.tsx", "src/features/knowledge/KnowledgePage.tsx"]) {
      expect(scan(wrap(picker), page)[0]?.detail).toMatch(/Native control/);
    }
  });
  it("keeps feedback, audit and notification controls off the shell", () => {
    const controls = 'import { Button } from "antd"; const x = <DesignProvider><Button /></DesignProvider>';
    for (const file of ["src/features/product-feedback/FeedbackDialog.tsx", "src/features/product-feedback/MyFeedbackView.tsx",
      "src/components/admin/AuditWorkspace.tsx", "src/components/admin/AuditEventDetailDialog.tsx",
      "src/components/notifications/NotificationPanel.tsx"]) {
      expect(scan(controls, file)).toEqual([]);
      expect(scan(controls + "const y = <button />;", file)[0]?.detail).toMatch(/Native control/);
    }
    for (const file of ["src/components/notifications/NotificationBell.tsx", "src/components/notifications/TopBarNotifications.tsx"]) {
      expect(scan(controls, file)[0]?.detail).toMatch(/Out-of-scope/);
    }
  });
  it("only permits one hidden OS file picker inside member import", () => {
    const file = "src/features/organization/UserImportDialog.tsx";
    const picker = '<input type="file" hidden />';
    const wrap = (children: string) => `const x = <DesignProvider>${children}</DesignProvider>`;
    expect(scan(wrap(picker), file)).toEqual([]);
    expect(scan(wrap(picker + picker), file)).toHaveLength(1);
    expect(scan(wrap(picker), "src/UserPermissionsPage.tsx")).toHaveLength(1);
    for (const other of ['<input type="file" />', '<input type="text" hidden />', '<input type="file" hidden {...props} />']) {
      expect(scan(wrap(other), file)).toHaveLength(1);
    }
  });
  it("enables form, selection and feedback controls without a second overlay system", () => {
    expect(scan('import { Alert, Form, Select, Switch } from "antd"; const x = <DesignProvider><Form /></DesignProvider>')).toEqual([]);
    expect(scan('import { Modal } from "antd"; const x = <DesignProvider>content</DesignProvider>')).toHaveLength(1);
    expect(scan('import Button from "antd/es/button"; const x = <DesignProvider>content</DesignProvider>')).toHaveLength(1);
  });
});

describe("legacy UI inventory", () => {
  it("keeps the retired generator and styles out of the application", async () => {
    const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      expect(manifest[section] ?? {}).not.toHaveProperty("shadcn");
    }
    expect(scanCssContent("src/styles.css", '@import "shadcn/tailwind.css";')).toHaveLength(1);
    expect(scanTsContent("src/App.tsx", 'import "shadcn/tailwind.css";')).toHaveLength(1);
  });

  it("applies the same per-file limits to lazy imports, require and relative siblings", () => {
    const path = "src/features/ordinary.ts";
    for (const sample of [
      'const load = () => import("@/components/ui/button.tsx");',
      'const load = () => import(`../components/ui/tooltip`);',
      'const menu = require("radix-ui");',
      'export * from "@radix-ui/react-dialog";'
    ]) {
      expect(checkLegacyUsage(path, sample)).toEqual([expect.objectContaining({ rule: "design-system" })]);
    }
    expect(checkLegacyUsage(path, 'const hint = "import(\'radix-ui\')";')).toEqual([]);
    expect(checkLegacyUsage(path, 'const load = () => import("@/components/ui/tab-panel");')).toEqual([]);
    expect(checkLegacyUsage("src/components/common/AppFooter.tsx",
      'const Old = React.lazy(() => import("@/components/ui/button")); const a = <><Old/><Old/><Old/></>;'))
      .toEqual([expect.objectContaining({ detail: expect.stringContaining("import:dynamic:ui/button") })]);
    expect(checkLegacyUsage("src/components/ui/bridge.ts", 'export { Button } from "./button";')
      .map(issue => issue.detail)).toEqual([expect.stringContaining("primitive"), expect.stringContaining("import:ui/button")]);
  });
  it("requires the account layout to be rendered and keeps the shell free of new inputs", () => {
    const page = "src/features/account/ApiAuthPage.tsx";
    const layout = 'import { AccountAccessPage as Access } from "@/components/layout/AccountAccessPage";';
    expect(checkLegacyUsage(page, layout + "const view = <Access />;")).toEqual([]);
    expect(checkLegacyUsage(page, layout + "const view = <main />;")[0]?.detail).toMatch(/shared page template/);
    expect(checkLegacyUsage("src/App.tsx", "const field = <input />;")[0]?.detail).toMatch(/Legacy input/);
  });
  it.each(["AdminWorkspace", "WorkbenchLayout"])("requires the real %s layout and a rendered instance", name => {
    const page = "src/features/NewPage.tsx";
    const declaration = `import { ${name} as Layout } from "@/components/layout/${name}";`;
    const view = "const view = <Layout />;";
    expect(checkLegacyUsage(page, declaration + view)).toEqual([]);
    expect(checkLegacyUsage(page, declaration)).toHaveLength(1);
    expect(checkLegacyUsage(page, declaration.replace("@/", "@/copy/") + view)).toHaveLength(1);
    expect(checkLegacyUsage(page, declaration.replace("import {", "import { type") + view)).toHaveLength(1);
  });
  it("blocks indirect re-exports and reports lower limits without counting CSS", () => {
    expect(checkLegacyUsage("src/features/legacy.ts", 'export { Button } from "@/components/ui/button";')).toHaveLength(1);
    expect(checkLegacyUsage("src/app/routes.ts", 'import "@/components/ui/view-switch.css";')).toEqual([]);
    const reductions: string[] = [];
    checkLegacyUsage("src/components/common/FileDropZone.tsx", "export const panel = null", reductions);
    expect(reductions).toContain("src/components/common/FileDropZone.tsx input: 1 → 0");
  });
  it("rejects adding controls even when another control is removed in the same file", () => {
    const path = "src/components/common/FileDropZone.tsx";
    expect(checkLegacyUsage(path, 'import { AdminListPage as List } from "@/components/layout"; const x = <List><button /></List>'))
      .toEqual([expect.objectContaining({ detail: expect.stringContaining("Legacy button") })]);
  });
  it("checks actual page template usage and legacy JSX aliases, with isolated test fixtures", () => {
    const page = 'import { OverviewPage } from "@/components/layout"; import { Button as Save } from "@/components/ui/button"; const x = <Save/>';
    expect(checkLegacyUsage("src/features/NewPage.tsx", page).map(item => item.detail))
      .toEqual([expect.stringContaining("import:ui/button"), expect.stringContaining("Legacy ui/button"), "Use a shared page template"]);
    expect(checkLegacyUsage("src/features/NewPage.test.tsx", page)).toEqual([]);
    expect(checkLegacyUsage("src/components/ui/new.tsx", "export const New = () => null")).toHaveLength(1);
  });
  it("runs the growth check in the repository scan", async () => {
    const root = await createTempRoot();
    await write(root, "src/features/New.tsx", "const x = <textarea />");
    expect(await collectUiStandardsViolations(root)).toEqual([expect.objectContaining({ rule: "design-system" })]);
  });
});
