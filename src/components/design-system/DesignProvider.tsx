import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { Button, ConfigProvider, theme, type ThemeConfig } from "antd";
import { SettingsFormActionsContext, type SettingsFormActionsProps } from "@/components/layout/settingsFormActions";
import { actionStyle } from "./actionStyle";
import zhCN from "antd/locale/zh_CN";

function observeTheme(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

function isDark() {
  return document.documentElement.classList.contains("dark");
}

// Read resolved tokens only when the app theme changes. Ant's palette generator
// requires actual colors rather than CSS custom property references.
function designTheme(dark: boolean): ThemeConfig {
  const styles = typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
  const read = (name: string) => styles?.getPropertyValue("--" + name).trim() ?? "";
  const pixels = (name: string, fallback: number) => parseInt(read(name), 10) || fallback;
  const colors = {
    colorPrimary: read("accent"), colorText: read("text"), colorTextSecondary: read("text-secondary"),
    colorTextPlaceholder: read("text-muted"), colorBgContainer: read("surface"),
    colorBgElevated: read("surface-raised"), colorBorder: read("border-strong"),
    colorBorderSecondary: read("border"), colorError: read("danger"),
    colorSuccess: read("success"), colorWarning: read("warning"), colorInfo: read("info"),
    colorBgLayout: read("bg"), colorLink: read("accent"), fontFamily: read("font-sans"),
    fontFamilyCode: read("font-mono")
  };
  // The app already uses compact typography. Ant's compactAlgorithm would shrink it a second time.
  const fontSize = pixels("text-base", 13);
  const fontSizeSM = pixels("text-sm", 12);
  const unit = pixels("space-1", 4);
  const controlHeight = pixels("control-height-md", 32);
  const controlHeightSM = pixels("control-height-sm", 28);
  const controlHeightLG = pixels("control-height-lg", 36);
  return {
    // jsdom runs behavioral tests without application stylesheets. Avoid parsing
    // injected component CSS there. Browser and production builds keep real CSS.
    zeroRuntime: import.meta.env.MODE === "test" && typeof navigator !== "undefined" && navigator.userAgent.includes("jsdom"),
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      ...Object.fromEntries(Object.entries(colors).filter(([, value]) => value)),
      fontSize, fontSizeSM, controlHeight,
      sizeUnit: unit, controlHeightSM, controlHeightLG,
      borderRadius: pixels("radius-md", 8), borderRadiusSM: pixels("radius-sm", 6),
      borderRadiusLG: pixels("radius-lg", 12),
      zIndexPopupBase: pixels("z-dropdown", 60),
      motion: false
    },
    components: {
      Checkbox: { colorBorder: "var(--text-muted)", borderRadiusSM: unit },
      Form: { itemMarginBottom: pixels("space-4", 16), labelFontSize: fontSize },
      Select: { optionFontSize: fontSize, optionHeight: controlHeight, singleItemHeightLG: controlHeightLG },
      Input: { inputFontSize: fontSize, inputFontSizeSM: fontSizeSM },
      Button: {
        ...(colors.colorPrimary && { colorPrimary: colors.colorPrimary }),
        contentFontSize: fontSize,
        contentFontSizeSM: fontSizeSM,
        primaryColor: "var(--primary-foreground)",
        dangerColor: "var(--primary-foreground)"
      }
    }
  };
}

const button = { autoInsertSpace: false };
const wave = { disabled: true };

// Keep popup content inside the live modal's focus boundary and outside
// ordinary scrolling workbenches. A trigger may be absent for global calls.
function popupContainer(trigger?: HTMLElement) {
  return trigger?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') ?? document.body;
}

const InsideDesign = createContext(false);

function renderSettingsActions({ saving, saveDisabled, saveLabel, onDiscard }: SettingsFormActionsProps) {
  return <>
    <Button {...actionStyle("outline")} htmlType="button" disabled={saving} onClick={onDiscard}>放弃</Button>
    <Button {...actionStyle("primary")} htmlType="submit" disabled={saving || saveDisabled}>{saving ? "保存中…" : saveLabel}</Button>
  </>;
}

// Pager and workbench can also be mounted independently.
export function DesignProvider({ children }: { children: ReactNode }) {
  return useContext(InsideDesign) ? children : (
    <InsideDesign.Provider value={true}><DesignBoundary>{children}</DesignBoundary></InsideDesign.Provider>
  );
}

function DesignBoundary({ children }: { children: ReactNode }) {
  const dark = useSyncExternalStore(observeTheme, isDark, () => false);
  const config = useMemo(() => designTheme(dark), [dark]);
  return (
    <ConfigProvider prefixCls="we-ant" locale={zhCN} theme={config} button={button} wave={wave}
      getPopupContainer={popupContainer}>
      <SettingsFormActionsContext.Provider value={renderSettingsActions}>{children}</SettingsFormActionsContext.Provider>
    </ConfigProvider>
  );
}
