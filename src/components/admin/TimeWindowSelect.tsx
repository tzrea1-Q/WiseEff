import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { cn } from "@/lib/utils";
import type { TimeWindow } from "@/domain/logs/types";

export type { TimeWindow } from "@/domain/logs/types";

export type TimeWindowOption = {
  value: TimeWindow;
  label: string;
};

export type TimeWindowSelectProps = {
  value: TimeWindow;
  onChange: (value: TimeWindow) => void;
  options?: TimeWindowOption[];
  className?: string;
};

const DEFAULT_OPTIONS: TimeWindowOption[] = [
  { value: "all", label: "全部" },
  { value: "today", label: "今日" },
  { value: "7d", label: "7 日" },
  { value: "30d", label: "30 日" }
];

export function TimeWindowSelect({ value, onChange, options = DEFAULT_OPTIONS, className }: TimeWindowSelectProps) {
  return (
    <DesignProvider><div
      role="group"
      aria-label="时间窗口"
      className={cn("inline-flex items-center rounded-lg border border-border bg-background p-0.5", className)}
    >
      {options.map((option) => {
        const isActive = option.value === value;

        return (
          <Button
            key={option.value}
            htmlType="button" size="small" type={isActive ? "primary" : "text"}
            aria-pressed={isActive}
            onClick={() => {
              if (!isActive) {
                onChange(option.value);
              }
            }}
          >
            {option.label}
          </Button>
        );
      })}
    </div></DesignProvider>
  );
}
