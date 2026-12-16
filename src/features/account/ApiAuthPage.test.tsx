import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { deferred } from "@/test/deferred";
import type { AuthSessionDto, LocalAuthPublicConfigDto } from "@/infrastructure/http/authClient";
import { ApiAuthPage } from "./ApiAuthPage";

it("keeps focus on failed login and isolates passwords when switching account forms by keyboard", async () => {
  const user = userEvent.setup();
  let fail!: (reason: Error) => void;
  const login = vi.fn(() => new Promise<never>((_, reject) => { fail = reject; }));
  const register = vi.fn();
  render(<ApiAuthPage error="" onAuthenticated={vi.fn()} authClient={{ getCurrentAuthContext: vi.fn(), login, register }} />);
  const loginTab = screen.getByRole("tab", { name: "登录" });
  const registerTab = screen.getByRole("tab", { name: "注册" });
  await user.type(screen.getByLabelText("用户名"), "sample");
  const password = screen.getByLabelText("密码");
  await user.type(password, "example-login{Enter}");
  expect(password).toHaveFocus();
  expect(password).toHaveAttribute("readonly");
  expect(registerTab).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(login).toHaveBeenCalledOnce();
  fail(new Error("offline"));
  await screen.findByRole("alert");
  expect(password).toHaveFocus();
  expect(password).toHaveValue("example-login");
  loginTab.focus();
  await user.keyboard("{ArrowRight}");
  await waitFor(() => expect(registerTab).toHaveFocus());
  await user.keyboard("{Enter}");
  expect(screen.getByRole("tabpanel", { name: "注册" })).toBeVisible();
  expect(screen.getByLabelText("用户名")).toHaveValue("sample");
  expect(screen.getByLabelText("密码")).toHaveValue("");
  await user.type(screen.getByLabelText("密码"), "example-registration");
  await user.click(loginTab);
  expect(screen.getByLabelText("密码")).toHaveValue("");
  expect(register).not.toHaveBeenCalled();
});

it("drops registration permissions and passwords while a replacement client loads its own configuration", async () => {
  const user = userEvent.setup();
  const initial = { getCurrentAuthContext: vi.fn(), login: vi.fn(), register: vi.fn() };
  const next = deferred<LocalAuthPublicConfigDto>();
  const replacement = { ...initial, getLocalAuthConfig: () => next.promise };
  const view = render(<ApiAuthPage error="" onAuthenticated={vi.fn()} authClient={initial} />);
  await user.click(screen.getByRole("tab", { name: "注册" }));
  await user.type(screen.getByLabelText("密码"), "first-registration");
  view.rerender(<ApiAuthPage error="" onAuthenticated={vi.fn()} authClient={replacement} />);
  expect(screen.queryByRole("tab", { name: "注册" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("密码")).toHaveValue("");
  await act(async () => next.resolve({
    provider: "local", selfRegisterEnabled: true, hasLocalAdmin: true, evaluationOrganizationName: null
  }));
  expect(await screen.findByRole("tab", { name: "登录" })).toHaveAttribute("aria-selected", "true");
  expect(initial.register).not.toHaveBeenCalled();
});

it.each(["login", "register"] as const)("ignores a late %s after replacing the client and returning to the original one", async (mode) => {
  const pending = deferred<AuthSessionDto>();
  const client = { getCurrentAuthContext: vi.fn(), login: vi.fn(() => pending.promise), register: vi.fn(() => pending.promise) };
  const onAuthenticated = vi.fn();
  const ui = (authClient: typeof client) => <ApiAuthPage error="" onAuthenticated={onAuthenticated} authClient={authClient} />;
  const view = render(ui(client));
  if (mode === "register") {
    await userEvent.click(screen.getByRole("tab", { name: "注册" }));
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "测试用户" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "test-password" } });
  }
  fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "sample" } });
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: mode === "login" ? "登录" : "注册" }));
  expect(client[mode]).toHaveBeenCalledOnce();
  view.rerender(ui({ ...client }));
  expect(screen.getByLabelText("密码")).toHaveValue("");
  view.rerender(ui(client));
  expect(screen.getByLabelText("密码")).toHaveValue("");
  expect(screen.getByLabelText("密码")).not.toHaveAttribute("readonly");
  await act(async () => pending.resolve({
    token: "late", expiresAt: "2030-01-01T00:00:00Z",
    auth: {
      user: { id: "user", name: "sample", title: "", organizationId: "org", isActive: true },
      organization: { id: "org", name: "Org" }, roles: [], permissions: []
    }
  }));
  expect(onAuthenticated).not.toHaveBeenCalled();
});
