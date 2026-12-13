import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { ConfigProvider, theme, type ThemeConfig } from "antd";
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
function pilotTheme(dark: boolean): ThemeConfig {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string) => styles.getPropertyValue("--" + name).trim();
  const colors = {
    colorPrimary: read("accent"), colorText: read("text"), colorTextSecondary: read("text-secondary"),
    colorTextPlaceholder: read("text-muted"), colorBgContainer: read("surface"),
    colorBgElevated: read("surface-raised"), colorBorder: read("border-strong"),
    colorBorderSecondary: read("border"), colorError: read("danger"),
    colorSuccess: read("success"), colorWarning: read("warning"), fontFamily: read("font-sans")
  };
  // The app already uses compact typography. Ant's compactAlgorithm would shrink it a second time.
  const fontSize = parseInt(read("text-base"), 10) || 13;
  const fontSizeSM = parseInt(read("text-sm"), 10) || 12;
  const controlHeight = parseInt(read("space-8"), 10) || 32;
  return {
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      ...Object.fromEntries(Object.entries(colors).filter(([, value]) => value)),
      fontSize, fontSizeSM, controlHeight,
      controlHeightSM: controlHeight - (parseInt(read("space-1"), 10) || 4),
      borderRadius: parseInt(read("radius-md"), 10) || 8,
      motion: false
    },
    components: {
      Checkbox: { colorBorder: "var(--text-muted)", borderRadiusSM: parseInt(read("space-1"), 10) || 4 },
      Button: {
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

const InsidePilot = createContext(false);

// Pager and workbench can also be mounted independently.
export function PilotProvider({ children }: { children: ReactNode }) {
  return useContext(InsidePilot) ? children : (
    <InsidePilot.Provider value={true}><PilotBoundary>{children}</PilotBoundary></InsidePilot.Provider>
  );
}

function PilotBoundary({ children }: { children: ReactNode }) {
  const dark = useSyncExternalStore(observeTheme, isDark);
  const config = useMemo(() => pilotTheme(dark), [dark]);
  return (
    <ConfigProvider prefixCls="we-ant" locale={zhCN} theme={config} button={button} wave={wave}>
      {children}
    </ConfigProvider>
  );
}
