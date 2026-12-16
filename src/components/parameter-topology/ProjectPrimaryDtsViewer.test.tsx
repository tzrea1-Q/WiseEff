import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { declarationsFor, readStylesheet } from "@/test/cssAssertions";
import { ProjectPrimaryDtsViewer } from "./ProjectPrimaryDtsViewer";

describe("ProjectPrimaryDtsViewer", () => {
  it("advances across multiple hits per line and resets a retained find token on file and query changes", () => {
    const view = (fileName: string, findQuery: string, findNextToken: number) =>
      <ProjectPrimaryDtsViewer fileName={fileName} text={"abc abc\nabc\ndef def"} findQuery={findQuery} findNextToken={findNextToken} />;
    const { container, rerender } = render(view("a.dts", "abc", 0));
    const activeIndex = () => Array.from(container.querySelectorAll("mark")).findIndex(mark => mark.classList.contains("is-active"));
    expect(activeIndex()).toBe(0);
    rerender(view("a.dts", "abc", 1));
    expect(activeIndex()).toBe(1);
    rerender(view("a.dts", "abc", 2));
    expect(activeIndex()).toBe(2);
    rerender(view("b.dts", "abc", 2));
    expect(activeIndex()).toBe(0);
    rerender(view("b.dts", "def", 2));
    expect(activeIndex()).toBe(0);
  });

  it("renders line numbers, source text and read-only source provenance", () => {
    render(
      <ProjectPrimaryDtsViewer
        fileName="aurora-board.dts"
        versionNumber={3}
        text={"line-one\nline-two\nline-three"}
      />
    );
    expect(screen.queryByText(/aurora-board\.dts · v3/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("aurora-board.dts · v3")).toBeInTheDocument();
    expect(screen.getByText("aurora-board.dts")).toBeVisible();
    expect(screen.getByText("版本 3")).toBeVisible();
    expect(screen.getByText("只读来源")).toBeVisible();
    expect(screen.getByText("line-two")).toBeInTheDocument();
    expect(screen.getByLabelText("DTS 源码")).toBeInTheDocument();
  });

  it("uses source-canvas theme tokens for provenance inside the dark configuration canvas", () => {
    const styles = readStylesheet("src/components/project-configuration-workbench/configuration-workbench.css");
    const meta = declarationsFor(styles, ".configuration-workbench__source .project-primary-dts-viewer__meta");
    expect(meta.color).toBe("var(--configuration-source-text-secondary)");
    expect(meta["border-bottom-color"]).toBe("var(--configuration-source-outline)");
  });

  it("marks focusLine as highlighted", () => {
    const { container } = render(
      <ProjectPrimaryDtsViewer
        fileName="aurora-board.dts"
        versionNumber={1}
        text={"a\nb\nc"}
        focusLine={2}
      />
    );
    expect(container.querySelector('[data-line="2"]')).toHaveAttribute("data-focused", "true");
  });

  it("highlights a multi-line focusSpan and keeps find-next available", () => {
    const { container } = render(
      <ProjectPrimaryDtsViewer
        fileName="aurora-board.dts"
        versionNumber={1}
        text={"alpha\nbeta\ngamma\ndelta"}
        focusSpan={{ startLine: 2, endLine: 3 }}
        findQuery="a"
      />
    );
    expect(container.querySelector('[data-line="2"]')).toHaveAttribute("data-focused", "true");
    expect(container.querySelector('[data-line="3"]')).toHaveClass("is-focused");
    expect(container.querySelector('[data-line="1"]')).not.toHaveClass("is-focused");
    expect(container.querySelectorAll("mark.project-primary-dts-viewer__find-match").length).toBeGreaterThan(0);
  });
});
