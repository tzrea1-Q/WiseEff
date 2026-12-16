import { useScopeKey } from "@/hooks/useScopeKey";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import type { WiseEffAuthClient } from "@/app/appRuntime";
import { retainAccountFocus } from "./retainAccountFocus";
import { presentError } from "@/infrastructure/http/presentError";
import { ModalDialog } from "@/components/common/ModalDialog";
import type { User } from "@/domain/prototype/types";
import type {
  ChangeCurrentUserPasswordInput, LocalAuthPublicConfigDto, UpdateCurrentUserProfileInput
} from "@/infrastructure/http/authClient";
import { userAccountIdentifier } from "./userAccountIdentifier";

type ProfileDialogProps = {
  user: User;
  onCancel: () => void;
  onSave: (input: UpdateCurrentUserProfileInput) => Promise<void>;
  onChangePassword?: (input: ChangeCurrentUserPasswordInput) => Promise<void>;
  getAuthConfig?: WiseEffAuthClient["getLocalAuthConfig"];
};

export function ProfileDialog(props: ProfileDialogProps) {
  const key = useScopeKey(props.user.id, props.getAuthConfig, props.onChangePassword);
  return <ProfileSession key={key} {...props} />;
}

function ProfileSession({
  user,
  onCancel,
  onSave,
  onChangePassword,
  getAuthConfig
}: ProfileDialogProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [capabilityAttempt, setCapabilityAttempt] = useState(0);
  const scope = capabilityAttempt;
  const [capability, setCapability] = useState<{ scope: number; provider: LocalAuthPublicConfigDto["provider"] | null }>();
  const result = capability?.scope === scope ? capability : undefined;
  const provider = getAuthConfig ? result?.provider ?? null : onChangePassword ? "local" : "development";
  const capabilityError = result?.provider === null;
  useEffect(() => {
    if (!getAuthConfig) return;
    let active = true;
    void getAuthConfig().then((config) => {
      if (active) setCapability({ scope, provider: config.provider });
    }).catch(() => {
      if (active) setCapability({ scope, provider: null });
    });
    return () => { active = false; };
  }, [getAuthConfig, scope]);
  const [name, setName] = useState(user.name);
  const [title, setTitle] = useState(user.title);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordSubmitting, setPasswordSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    retainAccountFocus(event.currentTarget);
    setSubmitting(true);
    try {
      await onSave({ name, title });
    } catch (saveError) {
      setError(presentError(saveError, "保存失败，请稍后重试。"));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!onChangePassword) {
      return;
    }
    setPasswordError("");
    if (newPassword !== confirmNewPassword) {
      setPasswordError("两次输入的密码不一致。");
      return;
    }
    retainAccountFocus(event.currentTarget);
    setPasswordSubmitting(true);
    try {
      await onChangePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
    } catch (saveError) {
      setPasswordError(presentError(saveError, "修改密码失败，请稍后重试。"));
    } finally {
      setPasswordSubmitting(false);
    }
  }

  const busy = submitting || passwordSubmitting;

  return (
    <DesignProvider><ModalDialog open onDismiss={busy ? undefined : onCancel} className="profile-dialog">
      {({ titleId }) => (
        <div className="modal-form-contents">
          <form onSubmit={submit}>
            <header>
              <span className="eyebrow">账号</span>
              <h2 ref={heading} tabIndex={-1} id={titleId}>个人资料</h2>
              <p>{userAccountIdentifier(user)}</p>
              {provider === "oidc" ? <p className="auth-field-hint">登录标识由身份提供方管理。姓名和职务仅更新雷泽中的显示资料。</p> : null}
            </header>
            <label>
              <span>姓名</span>
              <Input readOnly={busy} value={name} onChange={(event) => setName(event.target.value)} required />
            </label>
            <label>
              <span>职务</span>
              <Input readOnly={busy} value={title} onChange={(event) => setTitle(event.target.value)} required />
            </label>
            {error ? <p role="alert" className="auth-error">{error}</p> : null}
            <footer>
              <Button {...actionStyle("outline")} htmlType="button" className="profile-dialog__button profile-dialog__button--secondary" onClick={onCancel} disabled={busy}>
                取消
              </Button>
              <Button {...actionStyle("primary")} htmlType="submit" className="profile-dialog__button profile-dialog__button--primary" disabled={busy}>
                保存
              </Button>
            </footer>
          </form>
          {capabilityError ? <div role="alert" className="auth-error">无法确认密码修改能力，个人资料仍可保存。<Button {...actionStyle("link")} htmlType="button" disabled={busy} onClick={() => {
            heading.current?.focus();
            setCapabilityAttempt((value) => value + 1);
          }}>重试账号能力</Button></div>
            : !provider ? <p role="status" className="auth-field-hint">正在确认账号能力…</p>
            : provider === "oidc" ? <p className="auth-field-hint">密码由身份提供方管理，请在身份系统中修改。</p>
            : provider !== "local" ? <p className="auth-field-hint">当前登录方式不提供本地密码修改，请联系管理员。</p> : null}
          {provider === "local" && onChangePassword ? (
            <form className="profile-dialog__password" onSubmit={submitPassword} aria-labelledby="profile-password-title">
              <h3 id="profile-password-title">修改密码</h3>
              <p className="auth-field-hint">更新后当前会话保持登录，其它会话会退出。</p>
              <label>
                <span>当前密码</span>
                <Input readOnly={busy}
                  type="password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                />
              </label>
              <label>
                <span>新密码</span>
                <Input readOnly={busy}
                  type="password"
                  value={newPassword}
                  minLength={8}
                  onChange={(event) => setNewPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                />
              </label>
              <label>
                <span>确认新密码</span>
                <Input readOnly={busy}
                  type="password"
                  value={confirmNewPassword}
                  minLength={8}
                  onChange={(event) => setConfirmNewPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                />
              </label>
              {passwordError ? <p role="alert" className="auth-error">{passwordError}</p> : null}
              <footer>
                <Button {...actionStyle("primary")} htmlType="submit" className="profile-dialog__button profile-dialog__button--primary" disabled={busy}>
                  更新密码
                </Button>
              </footer>
            </form>
          ) : null}
        </div>
      )}
    </ModalDialog></DesignProvider>
  );
}
