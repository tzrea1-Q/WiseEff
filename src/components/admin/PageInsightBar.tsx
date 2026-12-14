import { Button } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { AlertCircle, Info, Lightbulb, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type PageInsightAction = {
  label: string;
  onClick: () => void;
  variant?: "primary" | "subtle";
};

export type PageInsightBarProps = {
  variant: "info" | "warn" | "error";
  icon?: ReactNode;
  headline: string;
  description?: string;
  actions: PageInsightAction[];
  onDismiss?: () => void;
  className?: string;
};

const VARIANT_STYLES = {
  info: {
    bg: "border-primary/20 bg-primary/5",
    text: "text-foreground",
    icon: Lightbulb,
    iconColor: "text-primary"
  },
  warn: {
    bg: "border-[var(--warning)] bg-[var(--warning-soft)]",
    text: "text-[var(--warning)]",
    icon: Info,
    iconColor: "text-[var(--warning)]"
  },
  error: {
    bg: "border-destructive/30 bg-destructive/5",
    text: "text-foreground",
    icon: AlertCircle,
    iconColor: "text-destructive"
  }
} as const;

export function PageInsightBar({
  variant,
  icon,
  headline,
  description,
  actions,
  onDismiss,
  className
}: PageInsightBarProps) {
  const styles = VARIANT_STYLES[variant];
  const DefaultIcon = styles.icon;
  const role = variant === "error" ? "alert" : "status";

  return (
    <DesignProvider><div role={role} className={cn("flex items-start gap-3 rounded-lg border p-3.5", styles.bg, styles.text, className)}>
      <div className={cn("mt-0.5 shrink-0", styles.iconColor)}>{icon ?? <DefaultIcon className="size-5" />}</div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{headline}</p>
        {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
        {actions.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {actions.map((action, index) => (
              <Button
                key={`${action.label}-${index}`}
                htmlType="button"
                onClick={action.onClick}
                {...actionStyle(action.variant === "primary" ? "primary" : "ghost", "sm")}
              >
                {action.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {onDismiss ? (
        <Button
          htmlType="button"
          {...actionStyle("ghost", "sm")}
          onClick={onDismiss}
          aria-label="关闭提示"
          className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <X className="size-4" />
        </Button>
      ) : null}
    </div></DesignProvider>
  );
}
