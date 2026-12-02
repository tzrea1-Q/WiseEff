import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "./apiClient";
import { clearLocalAuthToken, createAuthClient, LOCAL_AUTH_TOKEN_STORAGE_KEY, readLocalAuthToken, writeLocalAuthToken } from "./authClient";
import { createDefaultApiClient } from "./defaultApiClient";

describe("createAuthClient", () => {
  it("cancels local session reads on logout while the revocation request completes", async () => {
    let finishLogout!: () => void;
    const revoking = new Promise<void>(resolve => { finishLogout = resolve; });
    const signals: Array<AbortSignal | null | undefined> = [];
    const api = createDefaultApiClient({ fetchImpl: async (input, init) => {
      if (String(input).endsWith("/auth/logout")) {
        expect(init?.signal?.aborted).not.toBe(true);
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer first-session");
        await revoking;
      } else {
        signals.push(init?.signal);
        if (signals.length === 1) {
          const signal = init?.signal;
          if (!signal) throw new Error("Missing local session signal");
          await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
        }
        init?.signal?.throwIfAborted();
      }
      return new Response("{}", { status: 200 });
    } });
    try {
      writeLocalAuthToken("first-session");
      const interrupted = expect(api.get("/api/v1/platform/organizations")).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      const logout = createAuthClient(api).logout();
      const lateRead = expect(api.get("/api/v1/parameters/dashboard/hotspots")).rejects.toMatchObject({ name: "AbortError" });
      writeLocalAuthToken("next-session");
      await interrupted;
      await lateRead;
      expect(signals[1]?.aborted).toBe(true);
      finishLogout();
      await logout;
      expect(readLocalAuthToken()).toBe("next-session");
      const controller = new AbortController();
      await api.get("/api/v1/platform/organizations", { signal: controller.signal });
      expect(signals[2]?.aborted).toBe(false);
      controller.abort();
      expect(signals[2]?.aborted).toBe(true);
    } finally {
      finishLogout();
      clearLocalAuthToken();
    }
  });

  it("uses the OIDC credential without the stale local session's cancellation signal", async () => {
    writeLocalAuthToken("stale-local-session");
    try {
      const controller = new AbortController();
      const fetchImpl = vi.fn(async () => new Response("{}"));
      const api = createDefaultApiClient({ fetchImpl, oidcWindow: { wiseEffOidc: { getAccessToken: async () => "oidc-session" } } });
      const request = api.get("/api/v1/me", { signal: controller.signal });
      clearLocalAuthToken();
      await request;
      expect(fetchImpl).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer oidc-session" }), signal: controller.signal,
      }));
    } finally {
      clearLocalAuthToken();
    }
  });

  it("fetches the current auth context", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          user: { id: "u-xu-yun", organizationId: "org-chargelab", name: "Xu Yun", email: "xu@chargelab.cn", title: "Platform Owner", isActive: true },
          organization: { id: "org-chargelab", name: "ChargeLab" },
          roles: [{ projectId: null, roleId: "admin" }],
          permissions: ["admin:access"]
        }),
        { status: 200 }
      )
    );

    const authClient = createAuthClient(createApiClient({ baseUrl: "", fetchImpl: fetchMock }));
    const context = await authClient.getCurrentAuthContext();

    expect(context.user.id).toBe("u-xu-yun");
    expect(context.roles[0].roleId).toBe("admin");
  });

  it("logs in, stores the local token, updates profile, and logs out", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST" && String(_url).endsWith("/api/v1/auth/login")) {
        return new Response(
          JSON.stringify({
            token: "we_local_test",
            expiresAt: "2026-06-19T00:00:00.000Z",
            auth: {
              user: { id: "u-local", organizationId: "org-local", name: "Local User", username: "local.user", title: "Owner", isActive: true },
              organization: { id: "org-local", name: "Local Org" },
              roles: [{ projectId: null, roleId: "admin" }],
              permissions: ["admin:access"]
            }
          }),
          { status: 200 }
        );
      }
      if (init?.method === "PATCH" && String(_url).endsWith("/api/v1/me/profile")) {
        return new Response(
          JSON.stringify({
            user: { id: "u-local", organizationId: "org-local", name: "Renamed", username: "local.user", title: "Lead", isActive: true },
            organization: { id: "org-local", name: "Local Org" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access"]
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const authClient = createAuthClient(createApiClient({ baseUrl: "", fetchImpl: fetchMock }));

    const login = await authClient.login({ username: "local.user", password: "strong-password" });
    const profile = await authClient.updateCurrentUserProfile({ name: "Renamed", title: "Lead" });
    await authClient.logout();

    expect(login.token).toBe("we_local_test");
    expect(login.auth.user.email).toBeUndefined();
    expect(profile.user.name).toBe("Renamed");
    expect(profile.user.email).toBeUndefined();
    expect(localStorage.getItem(LOCAL_AUTH_TOKEN_STORAGE_KEY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ username: "local.user", password: "strong-password" }) })
    );
  });

  it("registers a local account and persists the returned token", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          token: "we_local_registered",
          expiresAt: "2026-06-19T00:00:00.000Z",
          auth: {
            user: { id: "u-local", organizationId: "org-local", name: "Local User", username: "local.user", title: "Owner", isActive: true },
            organization: { id: "org-local", name: "Local Org" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access"]
          }
        }),
        { status: 201 }
      )
    );
    const authClient = createAuthClient(createApiClient({ baseUrl: "", fetchImpl: fetchMock }));

    await authClient.register({
      name: "Local User",
      username: "local.user",
      roleId: "hardware-user",
      password: "strong-password"
    });

    expect(localStorage.getItem(LOCAL_AUTH_TOKEN_STORAGE_KEY)).toBe("we_local_registered");
  });

  it("does not persist a local token when committer registration is pending approval", async () => {
    localStorage.removeItem(LOCAL_AUTH_TOKEN_STORAGE_KEY);
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: "pending_approval",
          user: { id: "u-local", organizationId: "org-local", name: "Local Committer", username: "local.committer", title: "hardware-user", isActive: false },
          organization: { id: "org-local", name: "Local Org" },
          requestedRoleId: "hardware-committer",
          assignedRoleId: "hardware-user"
        }),
        { status: 202 }
      )
    );
    const authClient = createAuthClient(createApiClient({ baseUrl: "", fetchImpl: fetchMock }));

    const result = await authClient.register({
      name: "Local Committer",
      username: "local.committer",
      roleId: "hardware-committer",
      password: "strong-password"
    });

    expect("status" in result ? result.status : undefined).toBe("pending_approval");
    expect(localStorage.getItem(LOCAL_AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it("loads public local auth config without requiring a session", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          provider: "local",
          selfRegisterEnabled: false,
          hasLocalAdmin: true,
          evaluationOrganizationName: "ChargeLab"
        }),
        { status: 200 }
      )
    );
    const authClient = createAuthClient(createApiClient({ baseUrl: "", fetchImpl: fetchMock }));

    await expect(authClient.getLocalAuthConfig()).resolves.toEqual({
      provider: "local",
      selfRegisterEnabled: false,
      hasLocalAdmin: true,
      evaluationOrganizationName: "ChargeLab"
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/auth/local-config", {
      headers: { Accept: "application/json" },
      method: "GET"
    });
  });

  it("changes the current user password", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const authClient = createAuthClient(createApiClient({ baseUrl: "", fetchImpl: fetchMock }));

    await expect(authClient.changePassword({ currentPassword: "old-password", newPassword: "new-password" })).resolves.toEqual({
      ok: true
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/me/password", {
      body: JSON.stringify({ currentPassword: "old-password", newPassword: "new-password" }),
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      method: "POST"
    });
  });
});
