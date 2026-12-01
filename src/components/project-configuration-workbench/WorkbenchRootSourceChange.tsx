import type { MemberAdditionPreview } from "@/infrastructure/http/canonicalMemberAdditionClient";

export function WorkbenchRootSourceChange({ edit }: { edit: NonNullable<MemberAdditionPreview["rootEdit"]> }) {
  if (edit.before === edit.after) return null;
  return <details><summary>项目根文件 include 变更：{edit.sourceName}</summary>
    <h4>当前源码</h4><pre aria-label="当前根文件源码">{edit.before}</pre>
    <h4>确认后源码</h4><pre aria-label="确认后根文件源码">{edit.after}</pre>
  </details>;
}
