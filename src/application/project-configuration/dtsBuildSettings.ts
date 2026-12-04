import { dtsBuildInputsSchema, type DtsBuildInputs } from "@wiseeff/dto-schemas";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";

export const buildTexts = (input: DtsBuildInputs | undefined) => ({ paths: input?.includeSearchPaths.join("\n") ?? "",
  defines: Object.entries(input?.defines ?? {}).map(([name, value]) => `${name}=${value}`).join("\n") });
export function buildInputsFromText(paths: string, macros: string): DtsBuildInputs | undefined {
  const issues: { path: PropertyKey[]; message: string }[] = [];
  const entries = new Map<string, string>();
  const lines = macros.split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const at = line.indexOf("=");
    const name = line.slice(0, at).trim();
    const prefix = lines.length > 1 ? `第 ${index + 1} 行：` : "";
    if (at < 1 || !name) {
      issues.push({path:["defines"], message:prefix + "预处理宏每行填写 NAME=value。"});
    } else {
      if (entries.has(name)) issues.push({path:["defines"], message:prefix + "预处理宏名称重复，请保留一个明确的值。"});
      entries.set(name, line.slice(at + 1).trim());
    }
  }
  const parsed = dtsBuildInputsSchema.safeParse({
    includeSearchPaths: paths.split("\n").map(path => path.trim()).filter(Boolean),
    defines: Object.fromEntries(entries),
  });
  if (!parsed.success) issues.push(...parsed.error.issues);
  if (issues.length || !parsed.success) throw new WiseEffApiError("VALIDATION_FAILED", issues[0]?.message ?? "构建设置无效。", {issues}, "");
  return parsed.data.includeSearchPaths.length || Object.keys(parsed.data.defines).length ? parsed.data : undefined;
}
