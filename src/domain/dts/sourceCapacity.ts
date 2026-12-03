/** Combined, mounted source inputs. A single upload has its own transport limits. */
export const dtsSourceCapacity = { maxFiles: 1024, maxTotalBytes: 128 * 1024 * 1024 } as const;
export const dtsMaxExpandedUnitBytes = 32 * 1024 * 1024;

export function dtsSourceCapacityProblem(scope: string, files: number, bytes: number): string | undefined {
  const { maxFiles, maxTotalBytes } = dtsSourceCapacity;
  if (files <= maxFiles && bytes <= maxTotalBytes) return;
  const exceeded = [
    ...(files > maxFiles ? ["文件数"] : []),
    ...(bytes > maxTotalBytes ? ["源码大小"] : []),
  ].join("和");
  return `${scope}的${exceeded}超过上限。已计入 ${files} 个文件、${bytes} 字节，上限为 ${maxFiles} 个文件、${maxTotalBytes / (1024 * 1024)} MiB。`;
}
