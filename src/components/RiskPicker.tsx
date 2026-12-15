import type { KeyboardEvent } from "react";
import { Button } from "antd";
import { DesignProvider } from "./design-system/DesignProvider";
import { actionStyle } from "./design-system/actionStyle";
import type { RiskLevel } from "@/domain/prototype/types";

const ORDER: RiskLevel[] = ["High", "Medium", "Low"];
const LABEL: Record<RiskLevel, string> = { High: "高", Medium: "中", Low: "低" };
const CLASS_NAME: Record<RiskLevel, string> = { High: "high", Medium: "medium", Low: "low" };

export function RiskPicker({ value, onChange }: { value: RiskLevel; onChange: (next: RiskLevel) => void }) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = ORDER.indexOf(value);
    if (index < 0) {
      return;
    }

    const next = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % ORDER.length
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index - 1 + ORDER.length) % ORDER.length
      : event.key === "Home" ? 0 : event.key === "End" ? ORDER.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
    onChange(ORDER[next]);
  };

  return (
    <DesignProvider><div className="risk-picker" role="radiogroup" aria-label="风险" tabIndex={-1} onKeyDown={handleKeyDown}>
      {ORDER.map((level) => (
        <Button {...actionStyle("outline", "sm")}
          aria-checked={value === level}
          className={`risk-picker-option risk-${CLASS_NAME[level]}${value === level ? " active" : ""}`}
          key={level}
          role="radio"
          htmlType="button"
          tabIndex={value === level ? 0 : -1}
          onClick={() => onChange(level)}
        >
          <span aria-hidden="true">●</span>
          {LABEL[level]}
        </Button>
      ))}
    </div></DesignProvider>
  );
}
