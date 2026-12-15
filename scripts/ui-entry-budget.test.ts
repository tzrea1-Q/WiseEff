import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkEntryBudget } from "./ui-entry-budget";

describe("production UI entry", () => {
  const shell = { imports: ["shared"], moduleIds: ["src/App.tsx"], code: "app()" };
  const shared = { imports: ["entry"], moduleIds: ["src/shared.ts"], code: "shared()" };
  const ant = { imports: [], moduleIds: ["C:\\app\\node_modules\\antd\\es\\button.js"], code: "button()" };

  it("allows lazy dependencies and counts shared cyclic imports once", () => {
    const chunks = new Map([["entry", shell], ["shared", shared], ["lazy", ant]]);
    expect(checkEntryBudget(["entry"], chunks)).toBe(checkEntryBudget(["entry", "shared"], chunks));
    expect(checkEntryBudget(["entry"], chunks)).toBeGreaterThan(0);
    chunks.set("shared", { ...shared, imports: ["lazy"] });
    expect(() => checkEntryBudget(["entry"], chunks)).toThrow("Ant Design");
  });

  it.each([
    ["entry", "/repo/src/test/retired-debugging/DebuggingPage.tsx"],
    ["lazy", "/repo/src/test/empty.css"],
    ["lazy", "/repo/src/components/Tree.test.tsx?import"],
    ["lazy", "C:\\repo\\src\\test\\retired-debugging\\DebugParameterLibraryTable.tsx"],
    ["shared", "src/test/harness/fixture.ts"]
  ])("blocks test fixtures in the %s chunk", (name, moduleId) => {
    const chunks = new Map([["entry", shell], ["shared", shared], ["lazy", ant]]);
    chunks.set(name, { ...shared, moduleIds: [moduleId] });
    expect(() => checkEntryBudget(["entry"], chunks)).toThrow("Test fixture reached production via " + name);
  });

  it("blocks excessive compressed entry size independent of framework", () => {
    const large = { ...shell, code: randomBytes(1024 * 1024).toString("base64") };
    expect(() => checkEntryBudget(["entry"], new Map([["entry", large]]))).toThrow("860 KiB");
  });
});
