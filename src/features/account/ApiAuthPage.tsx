import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useScopeKey } from "@/hooks/useScopeKey";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import type { WiseEffAuthClient } from "@/app/appRuntime";
import { retainAccountFocus } from "./retainAccountFocus";
import { presentError } from "@/infrastructure/http/presentError";
import { AccountAccessPage } from "@/components/layout/AccountAccessPage";
import { SelectControl } from "@/components/common/SelectControl";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TabPanel } from "@/components/ui/tab-panel";
import { platformRoles, type PlatformRoleId } from "@/domain/users/types";
import type {
  AuthSessionDto, LocalAuthPublicConfigDto, PendingRegistrationDto, RegisterLocalAccountResponseDto
} from "@/infrastructure/http/authClient";

function isPendingRegistrationResponse(response: RegisterLocalAccountResponseDto): response is PendingRegistrationDto {
  return "status" in response && response.status === "pending_approval";
}

const selfRegistrationRoleIds = new Set<PlatformRoleId>([
  "guest",
  "hardware-user",
  "software-user",
  "hardware-committer",
  "software-committer"
]);

const selfRegistrationRoleHints: Record<string, string> = {
  guest: "访客只能查看参数页面。",
  "hardware-user": "注册后可登录。修改参数需要管理员授予对应项目的参数编辑权限。",
  "software-user": "注册后可登录。修改参数需要管理员授予对应项目的参数编辑权限。",
  "hardware-committer": "硬件MDE 注册后需管理员批准才能登录。",
  "software-committer": "软件MDE 注册后需管理员批准才能登录。"
};

type ApiAuthPageProps = {
  authClient: WiseEffAuthClient;
  error: string;
  onAuthenticated: (session: AuthSessionDto) => Promise<void>;
};

export function ApiAuthPage(props: ApiAuthPageProps) {
  const key = useScopeKey(props.authClient, props.authClient.getLocalAuthConfig);
  return <AuthSession key={key} {...props} />;
}

function AuthSession({ authClient, error, onAuthenticated }: ApiAuthPageProps) {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [roleId, setRoleId] = useState<PlatformRoleId>("hardware-user");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState("");
  const [pendingRegistration, setPendingRegistration] = useState<PendingRegistrationDto | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [localConfig, setLocalConfig] = useState<LocalAuthPublicConfigDto | null>(() => authClient.getLocalAuthConfig
    ? null
    : { provider: "local", selfRegisterEnabled: Boolean(authClient.register), hasLocalAdmin: true, evaluationOrganizationName: null });
  const roleOptions = useMemo(
    () => platformRoles.filter((role) => selfRegistrationRoleIds.has(role.id)).map((role) => ({ value: role.id, label: role.name })),
    []
  );
  const pendingRequestedRoleName = pendingRegistration
    ? (platformRoles.find((role) => role.id === pendingRegistration.requestedRoleId)?.name ?? pendingRegistration.requestedRoleId)
    : "";
  const pendingAssignedRoleName = pendingRegistration
    ? (platformRoles.find((role) => role.id === pendingRegistration.assignedRoleId)?.name ?? pendingRegistration.assignedRoleId)
    : "";
  const canSelfRegister =
    Boolean(authClient.register) &&
    (authClient.getLocalAuthConfig ? Boolean(localConfig?.selfRegisterEnabled) : true);

  useEffect(() => {
    if (!authClient.getLocalAuthConfig) return;
    let cancelled = false;
    const accept = (config: LocalAuthPublicConfigDto) => {
      if (!cancelled) setLocalConfig(config);
    };
    void authClient.getLocalAuthConfig().then(accept).catch(() => accept({
      provider: "local", selfRegisterEnabled: false, hasLocalAdmin: true, evaluationOrganizationName: null
    }));
    return () => { cancelled = true; };
  }, [authClient]);

  if (!canSelfRegister && mode === "register") {
    setMode("login");
    setPassword("");
    setConfirmPassword("");
    setPendingRegistration(null);
  }

  function changeMode(nextMode: "login" | "register") {
    if (submitting || nextMode === mode) return;
    setMode(nextMode);
    setPassword("");
    setConfirmPassword("");
    setFormError("");
    setPendingRegistration(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || (mode === "register" && !canSelfRegister)) return;
    setFormError("");
    setPendingRegistration(null);
    retainAccountFocus(event.currentTarget);
    setSubmitting(true);

    try {
      if (mode === "login") {
        if (!authClient.login) {
          throw new Error("本地账号登录未启用。");
        }
        const session = await authClient.login({ username, password });
        if (active.current) await onAuthenticated(session);
      } else {
        if (!authClient.register) {
          throw new Error("本地账号注册未启用。");
        }
        if (password !== confirmPassword) {
          setFormError("两次输入的密码不一致。");
          return;
        }
        const response = await authClient.register({
          name,
          username,
          roleId,
          password
        });
        if (!active.current) return;
        if (isPendingRegistrationResponse(response)) {
          setPendingRegistration(response);
          setPassword("");
          setConfirmPassword("");
          return;
        }
        await onAuthenticated(response);
      }
    } catch (submitError) {
      if (active.current) setFormError(presentError(submitError, mode === "login" ? "登录失败，请稍后重试。" : "注册失败，请稍后重试。"));
    } finally {
      if (active.current) setSubmitting(false);
    }
  }

  return (
    <DesignProvider>
      <AccountAccessPage titleId="auth-title" title={mode === "login" ? "登录雷泽" : "注册雷泽"}>
        {localConfig?.hasLocalAdmin === false ? (
          <section className="auth-pending-notice" aria-labelledby="auth-bootstrap-title">
            <p className="eyebrow">首次开通</p>
            <h2 id="auth-bootstrap-title">还没有管理员账号</h2>
            <p>请先在服务器上创建首位管理员，再使用该账号登录。自助注册不能创建管理员。</p>
            <pre className="auth-bootstrap-command">
              npm run admin:bootstrap -- --username … --password … --name …
            </pre>
          </section>
        ) : null}

        {canSelfRegister ? (
          <ViewSwitch variant="tabs" ariaLabel="认证方式" value={mode}
            onValueChange={(value) => changeMode(value === "register" ? "register" : "login")}
            items={[
              { id: "login-tab", panelId: "login-panel", value: "login", label: "登录", disabled: submitting },
              { id: "register-tab", panelId: "register-panel", value: "register", label: "注册", disabled: submitting }
            ]} />
        ) : null}

        <TabPanel id={`${mode}-panel`} className="auth-content" role={canSelfRegister ? "tabpanel" : "region"}
          aria-labelledby={canSelfRegister ? `${mode}-tab` : "auth-title"}>
          {!canSelfRegister && localConfig ? <p className="auth-help">加入组织请联系管理员获取邀请链接或创建账号。</p> : null}

          {mode === "register" ? (
            <p className="auth-help">
              {`${
                localConfig?.evaluationOrganizationName
                  ? `新账号将加入体验组织「${localConfig.evaluationOrganizationName}」。`
                  : "新账号将加入指定体验组织。"
              } 用户名须为 3–64 个字符，仅限字母、数字、点、下划线和连字符。`}
            </p>
          ) : null}

          {pendingRegistration ? (
            <section className="auth-pending-notice" aria-labelledby="auth-pending-title">
              <p className="eyebrow">注册审批</p>
              <h2 id="auth-pending-title">注册申请已提交</h2>
              <p>
                {pendingRegistration.user.username} 已提交 {pendingRequestedRoleName} 申请。管理员批准前账号不会登录到工作台，
                批准后可使用当前用户名和密码登录。
              </p>
              <dl>
                <div>
                  <dt>申请角色</dt>
                  <dd>{pendingRequestedRoleName}</dd>
                </div>
                <div>
                  <dt>基础角色</dt>
                  <dd>{pendingAssignedRoleName}</dd>
                </div>
              </dl>
            </section>
          ) : null}

          {!pendingRegistration ? (
            <form className="auth-form" onSubmit={submit}>
              {mode === "register" ? (
                <>
                  <label>
                    <span>姓名</span>
                    <Input readOnly={submitting} value={name} onChange={(event) => setName(event.target.value)} required />
                  </label>
                  <div className="auth-form-field">
                    <label>
                      <span>角色</span>
                      <SelectControl
                        id="local-auth-role"
                        disabled={submitting}
                        value={roleId}
                        onValueChange={setRoleId}
                        options={roleOptions}
                        ariaLabel="角色"
                        className="auth-select-control"
                      />
                    </label>
                    <span className="auth-field-hint" id="local-auth-role-hint">
                      {selfRegistrationRoleHints[roleId] ?? "管理员不能自助注册，需由现有管理员创建。"}
                    </span>
                  </div>
                </>
              ) : null}
              <div className="auth-form-field">
                <label>
                  <span>用户名</span>
                  <Input readOnly={submitting}
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    autoComplete="username"
                    minLength={3}
                    maxLength={64}
                    aria-describedby={mode === "register" ? "local-auth-username-hint" : undefined}
                    required
                  />
                </label>
                {mode === "register" ? (
                  <span className="auth-field-hint" id="local-auth-username-hint">
                    3–64 个字符，仅限字母、数字、点、下划线和连字符。
                  </span>
                ) : null}
              </div>
              <label>
                <span>密码</span>
                <Input readOnly={submitting}
                  type="password"
                  value={password}
                  minLength={8}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  required
                />
              </label>
              {mode === "register" ? (
                <label>
                  <span>确认密码</span>
                  <Input readOnly={submitting}
                    type="password"
                    value={confirmPassword}
                    minLength={8}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </label>
              ) : null}
              {formError || error ? (
                <p role="alert" className="auth-error">{formError || error}</p>
              ) : null}
              <Button {...actionStyle("primary")} className="auth-submit" htmlType="submit" disabled={submitting}>
                {submitting ? "处理中" : mode === "login" ? "登录" : "注册"}
              </Button>
            </form>
          ) : null}
        </TabPanel>
        {canSelfRegister && <div role="tabpanel" hidden id={mode === "login" ? "register-panel" : "login-panel"}
          aria-labelledby={mode === "login" ? "register-tab" : "login-tab"} />}
      </AccountAccessPage>
    </DesignProvider>
  );
}
