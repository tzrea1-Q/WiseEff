const mib = 1024 * 1024;
/** Combined platform, shared and private source inputs, including pinned dependencies. */
export const dtsSourceCapacity = { maxFiles: 4096, maxTotalBytes: 128 * mib } as const;
export const dtsMaxExpandedUnitBytes = 32 * mib;

export const sharedDtsiImportLimits = {
  maxFiles: 1024, maxScannedFiles: 2048, maxFileBytes: 2 * mib, maxTotalBytes: 16 * mib,
  maxArchiveBytes: 8 * mib, maxDepth: 16,
} as const;

export const configSetPackageLimits = {
  maxFiles: dtsSourceCapacity.maxFiles, maxFileBytes: 2 * mib, maxTotalBytes: dtsSourceCapacity.maxTotalBytes,
  maxManifestBytes: 4 * mib, maxArchiveBytes: 17 * mib,
} as const;

export function dtsFileCountProblem(scope: string, files: number, limit: number): string {
  return `${scope}共 ${files} 个文件，上限为 ${limit} 个。`;
}

export function dtsByteSizeProblem(scope: string, bytes: number, limit: number): string {
  return `${scope}共 ${bytes} 字节，上限为 ${limit / mib} MiB。`;
}

export function dtsSourceCapacityProblem(scope: string, files: number, bytes: number): string | undefined {
  const { maxFiles, maxTotalBytes } = dtsSourceCapacity;
  if (files <= maxFiles && bytes <= maxTotalBytes) return;
  const exceeded = [
    ...(files > maxFiles ? ["文件数"] : []),
    ...(bytes > maxTotalBytes ? ["源码大小"] : []),
  ].join("和");
  return `${scope}的${exceeded}超过上限。已计入 ${files} 个文件、${bytes} 字节，上限为 ${maxFiles} 个文件、${maxTotalBytes / (1024 * 1024)} MiB。`;
}
