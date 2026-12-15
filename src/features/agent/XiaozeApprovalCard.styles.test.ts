import { describe, expect, it } from "vitest";

import { declarationFor, hasRule, readStylesheet } from "../../test/cssAssertions";

/**
 * GOV-01: the Xiaoze approval card portals to <body>, so it must outrank the
 * chat popup or the scrim buries it. These checks pin the stacking scale and
 * the approval-specific overrides so a future edit cannot silently drop the
 * card back under the popup.
 */
function stylesheet(): string {
  return readStylesheet("src/styles.css");
}

describe("Xiaoze approval card stacking", () => {
  it("declares business modals above the modeless popup and approval above both", () => {
    const styles = stylesheet();
    const value = (name: string) => Number(declarationFor(styles, ":root", name));

    const popup = value("--z-xiaoze-popup");
    const modal = value("--z-modal-backdrop");
    const approval = value("--z-xiaoze-approval");
    const toast = value("--z-toast");

    expect(Number.isNaN(approval)).toBe(false);
    expect(modal).toBeGreaterThan(popup);
    expect(approval).toBeGreaterThan(modal);
    expect(approval).toBeGreaterThan(popup);
    expect(toast).toBeGreaterThan(approval);
  });

  it("routes the approval overlay and content through the approval layer", () => {
    const css = stylesheet();

    // ModalDialog owns one stacking context containing the entire card.
    expect(
      declarationFor(
        css,
        ".modal-backdrop.xiaoze-approval-backdrop",
        "z-index"
      )
    ).toBe("var(--z-xiaoze-approval)");
    expect(declarationFor(css, '[data-testid="xiaoze-approval-card"]', "grid-template-rows"))
      .toBe("auto minmax(0, 1fr) auto");
    expect(hasRule(css, ".xiaoze-approval-overlay")).toBe(false);
    expect(hasRule(css, ".xiaoze-approval-dialog")).toBe(false);
  });
});
