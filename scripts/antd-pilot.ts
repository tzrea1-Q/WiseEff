import ts from "typescript";
import type { UiViolation } from "./check-ui-standards";

const provider = "src/components/antd-pilot/PilotProvider.tsx";
const surfaces = new Set([
  "src/components/parameter-admin-next/ProjectReviewRolesPanel.tsx",
  "src/features/parameter-catalog-governance/DefinitionEditorBody.tsx",
  "src/components/parameter-topology/DtsParameterWorkbench.tsx",
  "src/components/parameter-topology/DtsParameterWorkbenchTable.tsx",
  "src/components/ParameterTablePager.tsx"
]);

const components = new Set(["Button", "Checkbox", "Input", "Table", "Tag"]);

// Keep the experiment off the app entry and out of unrelated feature modules.
// Disallow deep imports, global resets and a second primitive family on migrated surfaces.
export function scanPilot(file: string, content: string): UiViolation[] {
  const surface = surfaces.has(file);
  const violations: UiViolation[] = [];
  if (file.endsWith(".css")) {
    for (const match of content.matchAll(/@import\s+(?:url\(\s*)?["']?~?antd\//gi)) {
      violations.push({ rule: "antd-pilot", file, line: content.slice(0, match.index).split("\n").length, detail: "Global Ant stylesheet" });
    }
    return violations;
  }
  if (!surface && !content.includes("antd") && !content.includes("PilotProvider")) return violations;
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const report = (node: ts.Node, detail: string) => {
    violations.push({ rule: "antd-pilot", file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, detail });
  };
  let hasProvider = false;
  function visit(node: ts.Node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const name = specifier.text;
      const pilotTest = file.startsWith("src/components/antd-pilot/") && file.endsWith(".test.tsx");
      if (/^antd(?:\/|$)/.test(name)) {
        if (surface && name === "antd" && ts.isImportDeclaration(node)) {
          const clause = node.importClause;
          const bindings = clause?.namedBindings;
          if (clause?.name || !bindings || !ts.isNamedImports(bindings) ||
              bindings.elements.some(item => !item.isTypeOnly && !components.has((item.propertyName ?? item.name).text))) {
            report(specifier, "Use named pilot controls only");
          }
        } else if (!((name === "antd" && (file === provider || pilotTest)) ||
            (name === "antd/locale/zh_CN" && file === provider))) {
          report(specifier, "Out-of-scope import " + name);
        }
      }
      if (/\/PilotProvider(?:\.[jt]sx?)?$/.test(name) && !surface && !pilotTest) report(specifier, "Out-of-scope provider");
      if (surface && /\/ui\/(button|input|textarea|table)$/.test(name)) report(specifier, "Mixed controls " + name);
    }
    if (surface && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tag = node.tagName.getText(source);
      if (tag === "PilotProvider" && ts.isJsxOpeningElement(node)) hasProvider = true;
      // Definition previews intentionally retain semantic tables with ProjectTree row groups.
      if (["button", "input", "textarea"].includes(tag) ||
          (tag === "table" && file.endsWith("/ProjectReviewRolesPanel.tsx"))) {
        report(node, "Native control " + tag);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (surface && !hasProvider) report(source, "Missing PilotProvider");
  return violations;
}
