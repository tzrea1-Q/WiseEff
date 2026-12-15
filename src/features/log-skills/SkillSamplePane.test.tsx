import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillSamplePane } from "./SkillSamplePane";
import { mockSkillSample } from "@/infrastructure/mock/logSkills";

afterEach(cleanup);
describe("skill sample pane", () => {
  it("allows selecting a complete long sample line with the keyboard", async () => {
    const content = "日志".repeat(50);
    const onLineSelect = vi.fn();
    render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={{ getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, content, lineCount: 1 }) }} onLineSelect={onLineSelect} />);
    const line = await screen.findByRole("button", { name: `选择样例第 1 行：${content}` });
    line.focus();
    await userEvent.keyboard("{Enter}");
    expect(onLineSelect).toHaveBeenCalledWith(1);
    expect(line.querySelector("code")).toHaveTextContent(content);
  });
  it("scrolls a repeated hit request to the already highlighted line", async () => {
    const repository = { getSkillSample: vi.fn().mockResolvedValue(mockSkillSample) };
    const { rerender } = render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={repository} highlightedLine={2} highlightRequest={1} />);
    const line = (await screen.findByText("ERROR charging timeout code=E_TIMEOUT")).parentElement!;
    const scrollIntoView = vi.fn();
    Object.defineProperty(line, "scrollIntoView", { value: scrollIntoView });
    rerender(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={repository} highlightedLine={2} highlightRequest={2} />);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(line).toHaveAttribute("data-highlighted", "true");
  });
  it("keeps one tab stop and a bounded page while navigating and selecting among 5,000 lines", async () => {
    const content = Array.from({ length: 5000 }, (_, i) => `message ${i + 1}`).join("\n");
    const onLineSelect = vi.fn();
    const repository = { getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, content, lineCount: 5000 }) };
    const props = { skillId: "skill-charging", apiMode: true, canEdit: false, repository, onLineSelect };
    const { rerender } = render(<SkillSamplePane {...props} />);
    const pane = await screen.findByRole("region", { name: "样例内容" });
    expect(pane.children).toHaveLength(100);
    expect(pane.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(screen.getByRole("button", { name: "上一页样例" })).toBeDisabled();
    const jump = screen.getByRole("spinbutton", { name: "跳转到样例行" });
    fireEvent.change(jump, { target: { value: "100" } });
    fireEvent.keyDown(jump, { key: "Enter", keyCode: 13 });
    expect(pane.lastElementChild).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(pane.firstElementChild).toHaveFocus();
    expect(document.activeElement).toHaveAccessibleName("选择样例第 101 行：message 101");
    await userEvent.keyboard("{PageDown}");
    expect(document.activeElement).toHaveTextContent("message 201");
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toHaveTextContent("message 5000");
    expect(screen.getByRole("button", { name: "下一页样例" })).toBeDisabled();
    expect(onLineSelect).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(onLineSelect).toHaveBeenCalledExactlyOnceWith(5000);
    rerender(<SkillSamplePane {...props} selectedLine={5000} />);
    expect(pane.lastElementChild).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("{Home}");
    expect(screen.getByText("message 1").parentElement).toHaveFocus();
    expect(pane.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(repository.getSkillSample).toHaveBeenCalledTimes(1);
  });
  it("locates external hits across pages without stealing focus, including overlapping multiline events", async () => {
    const content = Array.from({ length: 105 }, (_, i) => `message ${i + 1}`).join("\n");
    const repository = { getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, content, lineCount: 105 }) };
    const extractors = ["current", "voltage"].map(id => ({ id, pattern: "message", fields: {} }));
    const events = extractors.map(({ id }) => ({ v: 1 as const, source: "declarative" as const,
      file: "charging.log", line: 100, endLine: 102, extractor: id, fields: {} }));
    const highlightPreview = { valid: true, truncated: false, issues: [], events,
      counts: { total: 2, byExtractor: { current: 1, voltage: 1 }, errors: {} }, unmatchedLineCount: 102 };
    const props = { skillId: "skill-charging", apiMode: true, canEdit: true, repository, highlightPreview, extractors };
    const { rerender } = render(<SkillSamplePane {...props} />);
    const pane = await screen.findByRole("region", { name: "样例内容" });
    expect(pane.lastElementChild).toHaveTextContent("抽取规则 1抽取规则 2");
    const jump = screen.getByRole("spinbutton", { name: "跳转到样例行" });
    jump.focus();
    rerender(<SkillSamplePane {...props} highlightedLine={102} highlightRequest={1} />);
    expect(jump).toHaveFocus();
    expect(pane.children).toHaveLength(5);
    expect(pane.children[1]).toHaveAttribute("data-highlighted", "true");
    expect(pane.children[1]).toHaveTextContent("抽取规则 1抽取规则 2");
    expect(pane.children[2]).not.toHaveAttribute("data-extractor-match");
    await userEvent.click(screen.getByRole("button", { name: "上一页样例" }));
    expect(pane.children).toHaveLength(100);
    rerender(<SkillSamplePane {...props} highlightedLine={102} highlightRequest={2} />);
    expect(pane.children[1]).toHaveAttribute("data-highlighted", "true");
  });
  it.each(["one\ntwo\n", "one\r\ntwo\r\n", "one\rtwo\r"])("omits the phantom row after a final newline in %j", async (content) => {
    render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={{ getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, content, lineCount: 2 }) }} />);
    const pane = await screen.findByRole("region", { name: "样例内容" });
    expect(pane.children).toHaveLength(2);
    expect(pane.children[1]).toHaveTextContent("two");
  });
  it.each([[0, "0 B"], [13005, "12.7 KB"], [2097152, "2.0 MB"]])("formats %s bytes with the shared binary units", async (sizeBytes, size) => {
    render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={{
      getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, sizeBytes, lineCount: 400 })
    }} />);
    expect(await screen.findByText(`${size} · 400 行`)).toBeInTheDocument();
  });
  it("offers one upload action for an empty sample", async () => {
    render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={{ getSkillSample: vi.fn().mockResolvedValue(null) }} />);
    expect(await screen.findByText("上传样例日志，后续解析与信号规则会用它实时预览。")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "上传样例日志" })).toBeEnabled();
  });
  it("renders numbered text, full metadata, truncation and confirms deletion", async () => {
    const repository = { getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, truncated: true, lineCount: 5001 }), deleteSkillSample: vi.fn().mockResolvedValue(undefined) };
    render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={repository} />);
    expect(await screen.findByText("charging.log")).toBeInTheDocument();
    expect(screen.getByText("仅显示前 5000 行")).toBeInTheDocument();
    expect(screen.getByText(/5,001 行/)).toBeInTheDocument();
    const content = screen.getByRole("region", { name: "样例内容" });
    expect(content).toHaveTextContent("INFO charging started");
    expect(content).toHaveAttribute("data-sample-scroll");
    expect(screen.getByText("1")).toHaveAttribute("aria-hidden", "true");
    await userEvent.click(screen.getByRole("button", { name: "删除样例" }));
    expect(repository.deleteSkillSample).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole("dialog", { name: "删除样例日志？" })).getByRole("button", { name: "取消" }));
    expect(repository.deleteSkillSample).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "删除样例" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除样例" }));
    await waitFor(() => expect(repository.deleteSkillSample).toHaveBeenCalledWith("skill-charging"));
    expect(await screen.findByRole("button", { name: "上传样例日志" })).toBeInTheDocument();
  });
  it("shows a seeded sample with disabled writes in mock mode", async () => {
    render(<SkillSamplePane skillId="skill-charging" apiMode={false} canEdit />);
    expect(await screen.findByText("charging.log")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "替换样例" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除样例" })).toBeDisabled();
  });
  it("clears the previous sample after replacement and retries only the failed read", async () => {
    const replacement = { ...mockSkillSample, fileName: "new.log", content: "new content" };
    const repository = {
      getSkillSample: vi.fn().mockResolvedValueOnce(mockSkillSample).mockRejectedValueOnce(new Error("private"))
        .mockResolvedValueOnce(replacement),
      replaceSkillSample: vi.fn().mockResolvedValue(undefined)
    };
    const onSampleChange = vi.fn();
    render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={repository} onSampleChange={onSampleChange} />);
    await screen.findByText("charging.log");
    expect(onSampleChange).toHaveBeenLastCalledWith(mockSkillSample);
    fireEvent.change(screen.getByTestId("file-drop-zone-input"), { target: { files: [new File(["new content"], "new.log")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("样例已上传，但无法读取新内容。");
    expect(screen.queryByText("charging.log")).not.toBeInTheDocument();
    expect(onSampleChange).toHaveBeenLastCalledWith(null);
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("new.log");
    expect(onSampleChange).toHaveBeenLastCalledWith(replacement);
    expect(repository.replaceSkillSample).toHaveBeenCalledTimes(1);
    expect(repository.getSkillSample).toHaveBeenCalledTimes(3);
  });
  it("discards an open deletion confirmation when editing is revoked", async () => {
    const repository = { getSkillSample: vi.fn().mockResolvedValue(mockSkillSample), deleteSkillSample: vi.fn() };
    const props = { skillId: "skill-charging", apiMode: true, repository };
    const { rerender } = render(<SkillSamplePane {...props} canEdit />);
    await userEvent.click(await screen.findByRole("button", { name: "删除样例" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("charging.log");
    rerender(<SkillSamplePane {...props} canEdit={false} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除样例" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "替换样例" })).toBeDisabled();
    rerender(<SkillSamplePane {...props} canEdit />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(repository.deleteSkillSample).not.toHaveBeenCalled();
  });
  it("ignores an old pending deletion when switching repositories", async () => {
    let finish!: () => void;
    const deleted = new Promise<void>(resolve => { finish = resolve; });
    const repository = { getSkillSample: vi.fn().mockResolvedValue(mockSkillSample), deleteSkillSample: vi.fn(() => deleted) };
    const next = { getSkillSample: vi.fn().mockResolvedValue({ ...mockSkillSample, fileName: "other.log" }) };
    const { rerender } = render(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={repository} />);
    await userEvent.click(await screen.findByRole("button", { name: "删除样例" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除样例" }));
    expect(repository.deleteSkillSample).toHaveBeenCalledTimes(1);
    rerender(<SkillSamplePane skillId="skill-charging" apiMode canEdit repository={next} />);
    await screen.findByText("other.log");
    await act(async () => { finish(); await deleted; });
    expect(screen.getByText("other.log")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("invalidates pending replacements and rejects a mismatched response when changing skills", async () => {
    let finish!: () => void;
    const uploaded = new Promise<void>(resolve => { finish = resolve; });
    const next = { ...mockSkillSample, skillId: "other", fileName: "other.log" };
    const repository = { getSkillSample: vi.fn().mockResolvedValueOnce(mockSkillSample)
      .mockResolvedValueOnce(mockSkillSample).mockResolvedValueOnce(next), replaceSkillSample: vi.fn(() => uploaded) };
    const onSampleChange = vi.fn();
    const props = { apiMode: true, canEdit: true, repository, onSampleChange };
    const { rerender } = render(<SkillSamplePane {...props} skillId="skill-charging" />);
    await screen.findByText("charging.log");
    fireEvent.change(screen.getByTestId("file-drop-zone-input"), { target: { files: [new File(["data"], "pending.log")] } });
    expect(screen.getByTestId("file-drop-zone-input")).toBeDisabled();
    rerender(<SkillSamplePane {...props} skillId="other" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("无法加载样例日志");
    expect(screen.queryByText("charging.log")).not.toBeInTheDocument();
    expect(onSampleChange).toHaveBeenLastCalledWith(null);
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("other.log");
    await act(async () => { finish(); await uploaded; });
    expect(onSampleChange).toHaveBeenLastCalledWith(next);
    expect(repository.getSkillSample.mock.calls).toEqual([["skill-charging"], ["other"], ["other"]]);
  });
});
