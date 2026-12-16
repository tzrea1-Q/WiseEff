import { type ComponentProps, createContext, useContext } from "react";
import { CopilotChat, CopilotChatView } from "@copilotkit/react-core/v2";
import { XiaozePopupChrome } from "./XiaozePopupChrome";
import { XiaozePopupView } from "./XiaozePopupView";

type XiaozeCopilotPopupProps = ComponentProps<typeof CopilotChat> & {
  header?: ComponentProps<typeof XiaozePopupView>["header"];
  toggleButton?: ComponentProps<typeof XiaozePopupView>["toggleButton"];
  width?: ComponentProps<typeof XiaozePopupView>["width"];
  height?: ComponentProps<typeof XiaozePopupView>["height"];
  clickOutsideToClose?: ComponentProps<typeof XiaozePopupView>["clickOutsideToClose"];
  defaultOpen?: boolean;
};

type PopupOptions = Pick<XiaozeCopilotPopupProps, "header" | "toggleButton" | "width" | "height" | "clickOutsideToClose">;
const PopupOptionsContext = createContext<PopupOptions>({});

// Keep the view component stable so changing chrome does not remount the live chat.
function PopupView(viewProps: ComponentProps<typeof CopilotChatView>) {
  const options = useContext(PopupOptionsContext);
  const {
    header: viewHeader,
    toggleButton: viewToggleButton,
    width: viewWidth,
    height: viewHeight,
    clickOutsideToClose: viewClickOutsideToClose,
    defaultOpen: viewDefaultOpen,
    ...restProps
  } = viewProps as ComponentProps<typeof XiaozePopupView> & { defaultOpen?: boolean };

  return (
    <XiaozePopupView
      {...restProps}
      header={options.header ?? viewHeader}
      toggleButton={options.toggleButton ?? viewToggleButton}
      width={options.width ?? viewWidth}
      height={options.height ?? viewHeight}
      clickOutsideToClose={options.clickOutsideToClose ?? viewClickOutsideToClose}
    />
  );
}

const PopupViewOverride = Object.assign(PopupView, CopilotChatView);

export function XiaozeCopilotPopup({
  header,
  toggleButton,
  defaultOpen,
  width,
  height,
  clickOutsideToClose,
  ...chatProps
}: XiaozeCopilotPopupProps) {
  return (
    <PopupOptionsContext.Provider value={{ header, toggleButton, width, height, clickOutsideToClose }}>
      <XiaozePopupChrome />
      <CopilotChat
        welcomeScreen={XiaozePopupView.WelcomeScreen}
        {...chatProps}
        isModalDefaultOpen={defaultOpen ?? false}
        chatView={PopupViewOverride as typeof CopilotChatView}
      />
    </PopupOptionsContext.Provider>
  );
}

export type { XiaozeCopilotPopupProps };
