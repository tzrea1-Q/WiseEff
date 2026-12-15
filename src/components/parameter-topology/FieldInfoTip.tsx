import { CircleHelp } from "lucide-react";
import { useId } from "react";
import { Tooltip } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";

export type FieldInfoTipProps = {
  label: string;
  description: string;
};

/**
 * Compact ⓘ control for form labels. Hover/focus shows the field description.
 * Renders as a non-button span so it can live inside `<label>` without nested interactives.
 */
export function FieldInfoTip({ label, description }: FieldInfoTipProps) {
  const descriptionId = useId();
  return (
    <DesignProvider>
      <Tooltip title={description} trigger={["hover", "focus"]} placement="topLeft"
        mouseEnterDelay={0.2} classNames={{ root: "param-admin-field-info-tip__content" }}>
        <span
          className="param-admin-field-info-tip"
          tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- The tooltip icon inside a label needs keyboard focus to expose its help text. */}
          role="img"
          aria-label={`${label}帮助`}
          aria-describedby={descriptionId}
        >
          <CircleHelp size={14} strokeWidth={2} aria-hidden="true" />
        </span>
      </Tooltip>
      <span className="sr-only" id={descriptionId}>{description}</span>
    </DesignProvider>
  );
}
