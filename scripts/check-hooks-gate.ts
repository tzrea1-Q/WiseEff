import path from "node:path";
import baseline from "./react-hooks-baseline.json" with { type: "json" };

type LintFile = {
  filePath: string;
  messages: readonly { severity: number; ruleId?: string | null }[];
};

export function hookRegressions(
  files: readonly LintFile[],
  ceilings: Record<string, Record<string, number>> = baseline,
  root = process.cwd()
): string[] {
  const failures: string[] = [];
  for (const file of files) {
    const name = path.relative(root, file.filePath).split(path.sep).join("/");
    const counts = new Map<string, number>();
    for (const { severity, ruleId } of file.messages) {
      if (severity === 1 && ruleId?.startsWith("react-hooks/")) {
        counts.set(ruleId, (counts.get(ruleId) ?? 0) + 1);
      }
    }
    for (const [rule, count] of counts) {
      const limit = ceilings[name]?.[rule] ?? 0;
      if (count > limit) failures.push(`${name}: ${rule} warnings ${count} exceed baseline ${limit}`);
    }
  }
  return failures;
}
