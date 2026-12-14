import { z } from "zod";
import { sharedDtsiPlatformIncludeKey, sharedDtsiPlatformIncludeSchema, type SharedDtsiPlatformInclude } from "@wiseeff/dto-schemas";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { Button } from "antd";

const coordinate = z.number().int().positive().optional().catch(undefined);
const sourceDiagnostic = z.object({
  message: z.string().min(1),
  sourceName: z.string().min(1).optional().catch(undefined),
  line: coordinate,
  column: coordinate,
  source: z.object({ resourceId: z.string().min(1), versionId: z.string().min(1), memberId: z.string().min(1) }).optional().catch(undefined),
  platformInclude: sharedDtsiPlatformIncludeSchema.optional().catch(undefined),
});
export type SharedDtsiDiagnostic = z.infer<typeof sourceDiagnostic> & { memberPath?: boolean };

export function readSharedDtsiDiagnostics(value: unknown): SharedDtsiDiagnostic[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const result = sourceDiagnostic.safeParse(item);
    return result.success ? [result.data] : [];
  });
}

export function SharedDtsiDiagnostics({ diagnostics, members, sourceHref, onLocate, platformIncludes, onProvide }: {
  diagnostics: SharedDtsiDiagnostic[];
  members: { sourceName: string; id?: string }[];
  sourceHref: (resourceId: string, versionId: string) => string;
  onLocate: (index: number, diagnostic: SharedDtsiDiagnostic) => void;
  platformIncludes?: SharedDtsiPlatformInclude[];
  onProvide?: (include: SharedDtsiPlatformInclude) => void;
}) {
  const memberIndices = new Map(members.map((member, index) => [member.sourceName, index]));
  const memberIds = new Map(members.map(member => [member.sourceName, member.id]));
  const declared = new Set(platformIncludes?.map(sharedDtsiPlatformIncludeKey));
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
    return index === undefined ? <span>{location}</span> : <Button {...actionStyle("outline", "sm")} htmlType="button" className="shared-dtsi-error__location"
      onClick={() => onLocate(index, diagnostic)}>{diagnostic.memberPath ? "定位文件路径" : "定位源码"}：{location}</Button>;
  };
  return <DesignProvider>{diagnostics.length > 1 && <p>本次检查发现 {diagnostics.length} 项问题</p>}
    <ul className="shared-dtsi-diagnostics" aria-label="检查结果">
      {diagnostics.map((diagnostic, index) => {
        const include = diagnostic.platformInclude;
        const canProvide = !diagnostic.source && include && include.sourceName === diagnostic.sourceName
          && memberIds.get(include.sourceName) === include.memberId;
        return <li key={index}><p>{diagnostic.message}</p>{locationControl(diagnostic)}
          {canProvide && onProvide && (declared.has(sharedDtsiPlatformIncludeKey(include))
            ? <span>已标记由平台提供，请重新检查。</span>
            : <Button {...actionStyle("outline", "sm")} htmlType="button" className="shared-dtsi-error__location" aria-label={`将 ${include.sourceName}:${include.line}:${include.column} 的 ${include.target} 标记为由平台提供`}
              onClick={() => onProvide(include)}>由平台提供</Button>)}
        </li>;
      })}
    </ul>
  </DesignProvider>;
}
