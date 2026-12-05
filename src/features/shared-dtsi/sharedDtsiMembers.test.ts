import { describe, expect, it } from "vitest";
import { conflictingMembers, hasDuplicateMemberPaths, hasMemberPath, mergeSourceMembers, selectedMemberPath } from "./sharedDtsiMembers";

describe("shared DTSI member paths", () => {
  it("strips exactly the picked directory and preserves filename-only selections", () => {
    const file = {name:"device.dtsi", webkitRelativePath:"soc/soc/device.dtsi"};
    expect(selectedMemberPath(file, "soc")).toBe("soc/device.dtsi");
    expect(selectedMemberPath(file)).toBe("soc/soc/device.dtsi");
    expect(selectedMemberPath({...file, webkitRelativePath:""}, "")).toBe("device.dtsi");
  });

  it.each([
    ["..", "../device.dtsi"], [".", "./device.dtsi"], ["", "/device.dtsi"],
    ["C:", "C:/device.dtsi"], ["bad\\folder", "bad\\folder/device.dtsi"],
    ["soc", "soc/../device.dtsi"], ["soc", "soc//device.dtsi"], ["soc", "other/device.dtsi"],
    ["soc", "soc/other.dtsi"], ["soc", "device.dtsi"], ["soc", ""],
  ])("rejects inconsistent or unsafe directories before stripping %j from %j", (root, path) => {
    expect(selectedMemberPath({name:"device.dtsi", webkitRelativePath:path}, root)).toBeNull();
  });

  it("detects NFC-equivalent paths and preserves existing identities and order when merging", () => {
    const existing = [{ id: "one", sourceName: "café.dtsi", content: "old" }, { id: "two", sourceName: "keep.h", content: "keep" }];
    const incoming = [{ sourceName: "cafe\u0301.dtsi", content: "new" }, { sourceName: "extra.hpp", content: "extra" }];
    expect(hasMemberPath(existing, "cafe\u0301.dtsi")).toBe(true);
    expect(hasMemberPath(existing, "café.dtsi", 0)).toBe(false);
    expect(hasDuplicateMemberPaths([...existing, incoming[0]!])).toBe(true);
    expect(conflictingMembers(existing, incoming)).toEqual([incoming[0]]);
    expect(mergeSourceMembers(existing, incoming)).toEqual([
      { id: "one", sourceName: "café.dtsi", content: "new" },
      { id: "two", sourceName: "keep.h", content: "keep" },
      { sourceName: "extra.hpp", content: "extra" },
    ]);
    expect(existing[0]!.content).toBe("old");
  });
});
