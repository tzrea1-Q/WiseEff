import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileDialog } from "./features/account/ProfileDialog";
import { initialState } from "@/infrastructure/mock/prototypeState";

const user = initialState.users[0];
afterEach(cleanup);
describe("authentication-aware profile dialog", () => {
  it("keeps keyboard focus in the form during a failed save and allows retry", async () => {
    const keyboard = userEvent.setup();
    let fail!: (error: Error) => void;
    const onSave = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }))
      .mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(<ProfileDialog user={user} onSave={onSave} onCancel={onCancel} onChangePassword={vi.fn()} />);
    const title = screen.getByLabelText("职务");
    await keyboard.clear(title);
    await keyboard.type(title, "负责人{Enter}");
    expect(title).toHaveFocus();
    expect(title).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "更新密码" })).toBeDisabled();
    await keyboard.keyboard("{Escape}{Enter}");
    expect(onCancel).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledOnce();
    fail(new Error("offline"));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    expect(title).toHaveFocus();
    expect(title).not.toHaveAttribute("readonly");
    await keyboard.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenLastCalledWith({ name: user.name, title: "负责人" });
    expect(onSave).toHaveBeenCalledTimes(2);
  });
  it("lets an OIDC user edit application display fields without offering a local password or an invented identity-provider URL", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined), onChangePassword = vi.fn();
    render(<ProfileDialog user={user} onCancel={vi.fn()} onSave={onSave} onChangePassword={onChangePassword}
      getAuthConfig={async () => ({ provider: "oidc", selfRegisterEnabled: false, hasLocalAdmin: true, evaluationOrganizationName: null })} />);
    expect(await screen.findByText(/密码由身份提供方管理/)).toBeVisible();
    expect(screen.queryByLabelText("当前密码")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "Application display name" } });
    fireEvent.change(screen.getByLabelText("职务"), { target: { value: "Application title" } });
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith({ name: "Application display name", title: "Application title" });
    expect(onChangePassword).not.toHaveBeenCalled();
  });
  it("waits for actual local capability, retains failed password input, and clears it after a successful retry", async () => {
    let resolve!: (value: { provider: "local"; selfRegisterEnabled: boolean; hasLocalAdmin: boolean; evaluationOrganizationName: null }) => void;
    const getAuthConfig = () => new Promise<{ provider: "local"; selfRegisterEnabled: boolean; hasLocalAdmin: boolean; evaluationOrganizationName: null }>((done) => { resolve = done; });
    const onChangePassword = vi.fn().mockRejectedValueOnce(new Error("wrong password")).mockResolvedValue(undefined);
    render(<ProfileDialog user={user} onCancel={vi.fn()} onSave={vi.fn()} onChangePassword={onChangePassword} getAuthConfig={getAuthConfig} />);
    expect(screen.queryByLabelText("当前密码")).toBeNull();
    resolve({ provider: "local", selfRegisterEnabled: true, hasLocalAdmin: true, evaluationOrganizationName: null });
    fireEvent.change(await screen.findByLabelText("当前密码"), { target: { value: "old-password" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "new-password" } });
    fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: "new-password" } });
    await userEvent.click(screen.getByRole("button", { name: "更新密码" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("修改密码失败");
    expect(screen.getByLabelText("当前密码")).toHaveFocus();
    expect(screen.getByLabelText("当前密码")).toHaveValue("old-password");
    await userEvent.click(screen.getByRole("button", { name: "更新密码" }));
    await waitFor(() => expect(screen.getByLabelText("当前密码")).toHaveValue(""));
    expect(onChangePassword).toHaveBeenCalledTimes(2);
  });
  it("clears passwords when the same user switches authentication clients and returns", async () => {
    const config = { provider: "local" as const, selfRegisterEnabled: true, hasLocalAdmin: true, evaluationOrganizationName: null };
    const first = async () => config;
    const second = async () => config;
    const onChangePassword = vi.fn();
    const ui = (getAuthConfig: typeof first) => <ProfileDialog user={user} onCancel={vi.fn()}
      onSave={vi.fn()} onChangePassword={onChangePassword} getAuthConfig={getAuthConfig} />;
    const view = render(ui(first));
    fireEvent.change(await screen.findByLabelText("当前密码"), { target: { value: "first-password" } });
    view.rerender(ui(second));
    expect(await screen.findByLabelText("当前密码")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "second-password" } });
    view.rerender(ui(first));
    expect(await screen.findByLabelText("新密码")).toHaveValue("");
    expect(screen.getByLabelText("当前密码")).toHaveValue("");
    expect(onChangePassword).not.toHaveBeenCalled();
  });

  it("keeps profile editing usable while capability loading fails, and retries without assuming a local password service", async () => {
    const getAuthConfig = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ provider: "oidc", selfRegisterEnabled: false, hasLocalAdmin: true, evaluationOrganizationName: null });
    render(<ProfileDialog user={user} onCancel={vi.fn()} onSave={vi.fn()} onChangePassword={vi.fn()} getAuthConfig={getAuthConfig} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("无法确认密码修改能力");
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
    expect(screen.queryByLabelText("当前密码")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重试账号能力" }));
    expect(await screen.findByText(/密码由身份提供方管理/)).toBeVisible();
    expect(screen.getByRole("heading", { name: "个人资料" })).toHaveFocus();
  });
});
