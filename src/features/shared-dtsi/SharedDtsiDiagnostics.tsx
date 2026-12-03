import { z } from "zod";
import { Button } from "@/components/ui/button";

const coordinate = z.number().int().positive().optional().catch(undefined);
const sourceDiagnostic = z.object({
  message: z.string().min(1),
  sourceName: z.string().min(1).optional().catch(undefined),
  line: coordinate,
  column: coordinate,
  source: z.object({ resourceId: z.string().min(1), versionId: z.string().min(1), memberId: z.string().min(1) }).optional().catch(undefined),
});
export type SharedDtsiDiagnostic = z.infer<typeof sourceDiagnostic> & { memberPath?: boolean };

export function readSharedDtsiDiagnostics(value: unknown): SharedDtsiDiagnostic[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const result = sourceDiagnostic.safeParse(item);
    return result.success ? [result.data] : [];
  });
}

export function SharedDtsiDiagnostics({ diagnostics, members, sourceHref, onLocate }: {
  diagnostics: SharedDtsiDiagnostic[];
  members: { sourceName: string }[];
  sourceHref: (resourceId: string, versionId: string) => string;
  onLocate: (index: number, diagnostic: SharedDtsiDiagnostic) => void;
}) {
  const memberIndices = new Map(members.map((member, index) => [member.sourceName, index]));
  const locationControl = (diagnostic: SharedDtsiDiagnostic) => {
    const { sourceName, line, column, source } = diagnostic;
    if (!sourceName) return null;
    const location = [sourceName, line, line && column].filter(Boolean).join(":");
    if (source) {
      const base = sourceHref(source.resourceId, source.versionId);
      const params = new URLSearchParams({ member: source.memberId });
      if (line) params.set("line", String(line));
      if (line && column) params.set("column", String(column));
      return <a className="shared-dtsi-error__location" href={`${base}${base.includes("?") ? "&" : "?"}${params}`} target="_blank" rel="noreferrer">
        查看源码：{location}（新窗口）
      </a>;
    }
    const index = memberIndices.get(sourceName);
    return index === undefined ? <span>{location}</span> : <Button variant="outline" size="sm" className="shared-dtsi-error__location"
      onClick={() => onLocate(index, diagnostic)}>{diagnostic.memberPath ? "定位文件路径" : "定位源码"}：{location}</Button>;
  };
  return <>{diagnostics.length > 1 && <p>本次检查发现 {diagnostics.length} 项问题</p>}
    <ul className="shared-dtsi-diagnostics" aria-label="检查结果">
      {diagnostics.map((diagnostic, index) => <li key={index}><p>{diagnostic.message}</p>{locationControl(diagnostic)}</li>)}
    </ul>
  </>;
}
