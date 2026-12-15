import { posix } from "node:path";
import ts from "typescript";
import type { UiViolation } from "./check-ui-standards";

// This is source ownership, not a bundle-size metric. Type imports, barrels,
// lazy routes and worker entry points all count. Test imports never do.
function testOnly(path: string) {
  return path.startsWith("src/test/") || /\.(?:test|spec)\.tsx?$/.test(path);
}

function localPath(file: string, request: string) {
  const path = request.split(/[?#]/, 1)[0];
  if (path.startsWith("@/")) return posix.normalize("src/" + path.slice(2));
  if (path.startsWith("/src/")) return posix.normalize(path.slice(1));
  if (path.startsWith(".")) return posix.join(posix.dirname(file), path);
}

export function checkUiSourceGraph(files: ReadonlyMap<string, string>): UiViolation[] {
  const entry = "src/main.tsx";
  const violations: UiViolation[] = [];
  const reached = new Set([entry]);
  for (const file of reached) {
    const text = files.get(file);
    if (text === undefined) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    function report(node: ts.Node, detail: string) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      violations.push({ file, line, rule: "design-system", detail });
    }
    function follow(node: ts.Node | undefined) {
      if (!node || !ts.isStringLiteralLike(node)) return;
      const path = localPath(file, node.text);
      if (!path) return;
      const stem = path.replace(/\.jsx?$/, "");
      const target = [path, stem + ".ts", stem + ".tsx", path + "/index.ts", path + "/index.tsx"]
        .find(candidate => files.has(candidate));
      if (testOnly(target ?? path)) {
        report(node, "Production source references a test fixture: " + node.text);
      } else if (target) {
        reached.add(target);
      }
    }
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) follow(node.moduleSpecifier);
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) follow(node.argument.literal);
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        const request = node.arguments[0];
        if (request && !ts.isStringLiteralLike(request)) report(node, "Use an explicit module path for a lazy entry.");
        else follow(request);
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" &&
          node.arguments?.[1]?.getText(source) === "import.meta.url") {
        follow(node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  for (const file of files.keys()) {
    if (!reached.has(file) && !testOnly(file) && !file.endsWith(".d.ts")) {
      violations.push({ file, line: 1, rule: "design-system",
        detail: "No source path from src/main.tsx. Remove unused code or isolate test fixtures under src/test/." });
    }
  }
  return violations;
}
