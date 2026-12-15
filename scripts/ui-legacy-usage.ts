import ts from "typescript";
import { posix } from "node:path";
import type { UiViolation } from "./check-ui-standards";
import inventory from "./ui-legacy-usage.json" with { type: "json" };

const limits: Record<string, Record<string, number>> = inventory;
const layouts = new Set([
  "AdminListPage", "SettingsFormPage", "OverviewPage", "NavigatorWorkbench", "AccountAccessPage",
  "AdminWorkspace", "WorkbenchLayout"
]);
const native = new Set(["button", "input", "textarea", "table"]);

// Resolve relative siblings as well as aliases. A lazy load or re-export
// introduces the same runtime dependency as a static import.
function legacyFamily(file: string, specifier: string) {
  const path = specifier.split(/[?#]/, 1)[0].replace(/\.[jt]sx?$/, "");
  const resolved = path.startsWith(".") ? posix.join(posix.dirname(file), path) : path;
  const old = resolved.match(/\/ui\/([\w-]+)$/)?.[1];
  if (old && old !== "view-switch" && old !== "tab-panel") return "ui/" + old;
  if (/^(?:radix-ui(?:\/|$)|@radix-ui\/)/.test(path)) return path;
}

// Count each control family independently. Moving a legacy control to another
// file or deleting an unrelated input must never buy a new hand-written button.
export function legacyUsage(file: string, content: string) {
  const counts = new Map<string, number[]>();
  if (/\.(test|spec)\.tsx?$/.test(file) || file.startsWith("src/test/")) return counts;
  if (!file.endsWith(".tsx") && !file.startsWith("src/components/ui/") && !/\/ui\/|radix-ui|\\/.test(content)) return counts;
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const aliases = new Map<string, string>();
  const templates = new Set<string>();
  let usesLayout = false;
  function record(kind: string, node: ts.Node) {
    const lines = counts.get(kind) ?? [];
    lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    counts.set(kind, lines);
  }

  if (file.startsWith("src/components/ui/")) record("primitive", source);
  for (const node of source.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node))) continue;
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const path = node.moduleSpecifier.text.replace(/\.[jt]sx?$/, "");
    const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
    if (clause?.isTypeOnly) continue;
    const bindings = clause?.namedBindings;
    const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : [];
    const resolved = path.startsWith(".") ? posix.join(posix.dirname(file), path) : path.replace(/^@\//, "src/");
    if (/^src\/components\/layout(?:\/|$)/.test(resolved)) {
      for (const item of named) {
        const imported = (item.propertyName ?? item.name).text;
        if (!item.isTypeOnly && layouts.has(imported) && [
          "src/components/layout", "src/components/layout/index", "src/components/layout/" + imported
        ].includes(resolved)) templates.add(item.name.text);
      }
    }
    const family = legacyFamily(file, node.moduleSpecifier.text);
    if (!family) continue;
    record("import:" + family, node);
    if (clause?.name) aliases.set(clause.name.text, family);
    if (bindings && ts.isNamespaceImport(bindings)) aliases.set(bindings.name.text, family);
    for (const item of named) if (!item.isTypeOnly) aliases.set(item.name.text, family);
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) {
        const family = legacyFamily(file, argument.text);
        // A loader can return a new JSX alias. No current owner needs a
        // dynamic legacy import, so it must not spend a static import slot.
        if (family) record("import:dynamic:" + family, node);
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (templates.has(tag)) usesLayout = true;
      if (native.has(tag)) record(tag, node);
      const family = aliases.get(tag.split(".")[0]);
      if (family) record(family, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (/Page\.tsx$/.test(file) && !file.startsWith("src/components/layout/") && !usesLayout) {
    record("missing-layout", source);
  }
  return counts;
}

export function checkLegacyUsage(file: string, content: string, reductions?: string[]): UiViolation[] {
  const violations: UiViolation[] = [];
  const usage = legacyUsage(file, content);
  if (reductions) {
    for (const [kind, previous] of Object.entries(limits[file] ?? {})) {
      const current = usage.get(kind)?.length ?? 0;
      if (current < previous) reductions.push(`${file} ${kind}: ${previous} → ${current}`);
    }
  }
  for (const [kind, lines] of usage) {
    const limit = limits[file]?.[kind] ?? 0;
    if (lines.length > limit) {
      violations.push({ rule: "design-system", file, line: lines[limit],
        detail: kind === "missing-layout" ? "Use a shared page template" :
          `Legacy ${kind}: ${lines.length} exceeds ${limit}. Use the design system.` });
    }
  }
  return violations;
}
