import { describe, expect, it } from "vitest";
import { conflictingMembers, hasDuplicateMemberPaths, hasMemberPath, mergeSourceMembers, sameMembers, selectedMemberPath, withContent } from "./sharedDtsiMembers";

describe("shared DTSI member paths", () => {
  it("compares the ordered identities, paths and contents and reuses an unchanged editor snapshot", () => {
    const member = { id: "a", sourceName: "shared.dtsi", content: "abc" };
    const second = { id: "b", sourceName: "second.dtsi", content: "def" };
    const members = [member, second];
    const form = { name: "Shared", sourceName: member.sourceName, content: member.content, changeDescription: "", members };
    expect(withContent(form, 0, "abc")).toBe(form);
    expect(sameMembers(members, [{ ...member }, second])).toBe(true);
    expect(sameMembers(members, [second, member])).toBe(false);
    for (const change of [{ id: "c" }, { sourceName: "changed.h" }, { content: "changed" }]) {
      expect(sameMembers(members, [{ ...member, ...change }, second])).toBe(false);
    }
    expect(withContent(form, 1, "abc").members?.[1]?.content).toBe("abc");
  });

  it("indexes paths in linear work even when large directories overlap in reverse order", () => {
    let reads = 0;
    const batch = (start: number) => Array.from({ length: 2000 }, (_, i) => ({
      get sourceName() { reads++; return `drivers/${start + i}.dtsi`; }, content: String(start)
    }));
    const existing = batch(0), incoming = batch(1000).reverse();
    expect(conflictingMembers(existing, incoming)).toHaveLength(1000);
    const merged = mergeSourceMembers(existing, incoming);
    expect(merged).toHaveLength(3000);
    expect(merged[0]).toBe(existing[0]);
    expect(merged[1000]).toEqual({ sourceName: "drivers/1000.dtsi", content: "1000" });
    expect(merged[2000]).toBe(incoming[0]);
    expect(reads).toBeLessThan(4 * (existing.length + incoming.length));
  });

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
