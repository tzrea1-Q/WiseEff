import { memberAdditionDiagnosticSchema } from "@wiseeff/dto-schemas";
import { z } from "zod";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";

// Older validation failures also return switch conflicts and field issues.
const diagnosticSchema = memberAdditionDiagnosticSchema.partial().extend({
  message: z.string().min(1),
  column: z.number().int().positive().optional(),
  path: z.union([z.string(), z.array(z.union([z.string(), z.number()]))]).optional(),
});
export type PlatformDiagnostic = z.infer<typeof diagnosticSchema>;

function aliasKey(row: PlatformDiagnostic, ...messages: string[]) {
  return JSON.stringify([row.sourceName, row.line, row.column, row.node, row.property, row.path, ...messages]);
}

const identityFields = ["code", "severity", "fileId", "fileVersionId", "resourceId", "versionId", "memberId"] as const;
function compatibleIdentity(a: PlatformDiagnostic, b: PlatformDiagnostic) {
  return identityFields.every(key => a[key] === undefined || b[key] === undefined || a[key] === b[key]);
}

export function collectPlatformDiagnostics(cause: unknown): PlatformDiagnostic[] {
  if (!(cause instanceof WiseEffApiError)) return [];
  const items: PlatformDiagnostic[] = [];
  const prior = new Map<string, PlatformDiagnostic[]>();
  for (const collection of [cause.details.diagnostics, cause.details.switchConflicts, cause.details.issues]) {
    if (!Array.isArray(collection)) continue;
    const rows: PlatformDiagnostic[] = [];
    for (const item of collection) {
      const result = diagnosticSchema.safeParse(item);
      if (!result.success) continue;
      const row = result.data;
      const key = row.rawMessage && row.rawMessage !== row.message ? aliasKey(row, row.message, row.rawMessage) : aliasKey(row, row.message);
      if (!prior.get(key)?.some(other => compatibleIdentity(row, other))) {
        rows.push(row);
        items.push(row);
      }
    }
    // A legacy collection can echo either the displayed text or the native message.
    // Index after the collection so separate occurrences on one line stay visible.
    for (const row of rows) {
      const keys = [aliasKey(row, row.message)];
      if (row.rawMessage && row.rawMessage !== row.message) {
        keys.push(aliasKey(row, row.rawMessage), aliasKey(row, row.message, row.rawMessage));
      }
      for (const key of keys) {
        const matches = prior.get(key);
        if (matches) matches.push(row);
        else prior.set(key, [row]);
      }
    }
  }
  return items;
}

const ruleLabels = new Map([
  ["dtc-reg-format", "reg 长度"],
  ["dtc-unit-address", "节点单元地址"],
  ["dtc-unique-unit-address", "单元地址重复"],
  ["dtc-device-type-is-string", "device_type 类型"],
]);

function groupWarnings(warnings: PlatformDiagnostic[]) {
  const groups = new Map<string, PlatformDiagnostic[]>();
  for (const [index, row] of warnings.entries()) {
    const key = row.code && row.code !== "toolchain" && row.sourceName
      ? JSON.stringify([row.code, row.sourceName, row.resourceId, row.versionId, row.memberId, row.fileId, row.fileVersionId])
      : String(index);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function DiagnosticDetail({ item }: { item: PlatformDiagnostic }) {
  const location = item.sourceName
    ? [item.sourceName, item.line, item.line && item.column].filter(Boolean).join(":")
    : Array.isArray(item.path) ? item.path.join(".") : item.path;
  return <>
    {location && <code>{location}</code>}
    <p>{item.message}</p>
    {item.rawMessage && item.rawMessage !== item.message && <details>
      <summary>查看原始诊断</summary><pre>{item.rawMessage}</pre>
    </details>}
  </>;
}

export function WorkbenchPlatformDiagnostics({ items }: { items: PlatformDiagnostic[] }) {
  const errors = items.filter(row => row.severity !== "warning");
  const warnings = items.filter(row => row.severity === "warning");
  return <section aria-label="平台关联诊断" className="workbench-platform-diagnostics">
    <p className="workbench-platform-diagnostics__counts" role="status">
      <strong data-blocking={errors.length > 0}>阻断错误 {errors.length} 项</strong><span>告警 {warnings.length} 项</span>
    </p>
    {errors.length > 0 && <ul aria-label="平台关联检查结果">
      {errors.map((item, index) => <li key={index}><DiagnosticDetail item={item} /></li>)}
    </ul>}
    {warnings.length > 0 && <ul aria-label="平台关联告警">
      {Array.from(groupWarnings(warnings), ([key, group]) => {
        const first = group[0]!;
        return <li key={key}>{group.length === 1 ? <DiagnosticDetail item={first} /> : <details>
          <summary>{first.sourceName} · {ruleLabels.get(first.code!) ?? first.code} · {group.length} 项</summary>
          <ul>{group.map((item, index) => <li key={index}><DiagnosticDetail item={item} /></li>)}</ul>
        </details>}</li>;
      })}
    </ul>}
  </section>;
}
