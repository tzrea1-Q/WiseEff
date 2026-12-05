import { ApiError } from "../../shared/http/errors";
import type { SharedDtsiPlatformInclude } from "../contracts/dtoSchemas/sharedDtsi";

type SourceDiagnostic = { sourceName?: string; line?: number; column?: number; message: string; code?: string; platformInclude?: SharedDtsiPlatformInclude };
const diagnosticByteBudget = 1_048_576;

/** Locations are UTF-16 offsets in the frozen original members, including CRLF. */
export class SharedDtsiDiagnostics {
  private readonly issues = new Map<string, SourceDiagnostic>();
  private readonly starts = new Map<string, number[]>();
  private diagnosticBytes = 0;

  constructor(private readonly files: ReadonlyMap<string, { content: string }>) {}

  private lineStarts(name: string) {
    const cached = this.starts.get(name);
    if (cached) return cached;
    const content = this.files.get(name)!.content;
    const lines = [0];
    for (let i = content.indexOf("\n"); i !== -1; i = content.indexOf("\n", i + 1)) lines.push(i + 1);
    this.starts.set(name, lines);
    return lines;
  }

  location(name: string, offset: number) {
    const lines = this.lineStarts(name);
    let low = 0, high = lines.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lines[middle]! <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - lines[low]! + 1 };
  }

  offset(name: string, line: number, column: number) {
    return this.lineStarts(name)[line - 1]! + column - 1;
  }

  get size() { return this.issues.size; }

  add(sourceName: string | undefined, offset: number | undefined, message: string, code?: string, platformInclude?: SharedDtsiPlatformInclude) {
    const member = sourceName === undefined ? undefined : this.files.get(sourceName);
    const prefix = sourceName && [`${sourceName}：`, `${sourceName}:`].find(value => message.startsWith(value));
    const detail = prefix ? message.slice(prefix.length).replace(/^\d+(?::\d+)?[：:]\s*/u, "").trimStart() : message;
    const position = sourceName && member && offset !== undefined && Number.isInteger(offset) && offset >= 0 && offset <= member.content.length
      ? this.location(sourceName, offset) : undefined;
    const issue = { ...(sourceName && {sourceName}), ...position, message: detail, ...(code && {code}), ...(platformInclude && {platformInclude}) };
    const key = JSON.stringify(issue);
    if (this.issues.has(key)) return;
    this.diagnosticBytes += Buffer.byteLength(key);
    if (this.diagnosticBytes > diagnosticByteBudget) {
      this.issues.set("limit", {message: "诊断内容达到 1 MiB，本次检查已停止。请先修正列出的问题后再预览。"});
      this.throwIfAny();
    }
    this.issues.set(key, issue);
  }

  throwIfAny(): void {
    if (!this.size) return;
    const diagnostics = [...this.issues.values()];
    const first = diagnostics[0]!;
    const position = first.line === undefined ? "" : `:${first.line}:${first.column}`;
    const message = diagnostics.length > 1 ? `共享 DTSI 检查发现 ${diagnostics.length} 项问题。`
      : `${first.sourceName ? `${first.sourceName}${position}：` : ""}${first.message}`;
    throw new ApiError("VALIDATION_FAILED", message, {
      diagnostics, ...(diagnostics.length === 1 && first.code && { reason: first.code }),
    });
  }
}
