import { describe, expect, it } from "vitest";
import { dtsSourceCapacityProblem } from "./sourceCapacity";

describe("assembled DTS source capacity", () => {
  const limitBytes = 128 * 1024 * 1024;

  it("includes both upper boundaries", () => {
    expect(dtsSourceCapacityProblem("项目配置", 1024, limitBytes)).toBeUndefined();
  });

  it.each([
    { files: 1025, bytes: limitBytes, exceeded: "文件数" },
    { files: 1024, bytes: limitBytes + 1, exceeded: "源码大小" },
    { files: 1025, bytes: limitBytes + 1, exceeded: "文件数和源码大小" },
  ])("reports the dimension and measured totals at $files files and $bytes bytes", ({ files, bytes, exceeded }) => {
    expect(dtsSourceCapacityProblem("项目配置", files, bytes)).toBe(
      `项目配置的${exceeded}超过上限。已计入 ${files} 个文件、${bytes} 字节，上限为 1024 个文件、128 MiB。`,
    );
  });
});
