import type { WiseEffRouter } from "../../shared/http/router";
import type { AuthContext } from "./types";
import type { AuthContextResolver } from "./contextFactory";
import { ApiError } from "../../shared/http/errors";
import { z } from "zod";
import type { createLocalAuthService, LocalAuthPublicConfig, LocalAuthSessionResult } from "./localAuth";
import type { Database } from "../../shared/database/client";
import { updateCurrentUserProfile } from "./profile";
import { createUserInvocation } from "./trustedInvocation";
import { enterOperatingContext } from "./operatingContext";
import { enterOperatingContextBodySchema } from "../contracts/dtoSchemas/organizationScope";
import { updateExperienceRegistrationSchema } from "../contracts/dtoSchemas/platformOrganizations";
import { requirePlatformOrganizationManager } from "../users/platformOrganizations";

const platformRoleIdSchema = z.enum([
  "guest",
  "hardware-user",
  "software-user",
  "hardware-committer",
  "software-committer",
  "admin",
  "platform-admin"
]);

export const developmentAuthContext: AuthContext = {
  user: {
    id: "u-xu-yun",
    organizationId: "org-chargelab",
    name: "Xu Yun",
    email: "xu@chargelab.cn",
    title: "Platform Owner",
    isActive: true
  },
  organization: {
    id: "org-chargelab",
    name: "ChargeLab"
  },
  roles: [{ projectId: null, roleId: "admin" }],
  permissions: [
    "parameter:view",
    "parameter:edit",
    "parameter:edit-critical",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "debugging:admin",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "logs:analyze",
    "logs:archive",
    "parameter:review",
    "admin:access",
    "users:manage"
  ]
};

const registerBodySchema = z.object({
  organization: z.string().min(1).optional(),
  organizationName: z.string().min(1).optional(),
  name: z.string().min(1),
  username: z.string().min(1),
  title: z.string().min(1).optional(),
  roleId: platformRoleIdSchema.optional(),
  password: z.string().min(8)
}).strict();

const loginBodySchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
}).strict();

const updateProfileBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).optional()
}).strict();

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8)
}).strict();

type LocalAuthService = ReturnType<typeof createLocalAuthService>;

export type AuthPublicConfig = LocalAuthPublicConfig | {
  provider: "oidc" | "hmac" | "development";
  selfRegisterEnabled: false;
  hasLocalAdmin: boolean;
  evaluationOrganizationName: string | null;
  oidcIssuer?: string;
};

function parseWithSchema<T>(schema: z.ZodType<T>, value: unknown, message: string) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError("VALIDATION_FAILED", message, { issues: parsed.error.issues });
  }
  return parsed.data;
}

function sessionResponse(result: LocalAuthSessionResult) {
  return {
    auth: result.auth,
    token: result.session.token,
    expiresAt: result.session.expiresAt
  };
}

export function registerAuthRoutes(
  router: WiseEffRouter,
  options: {
    db?: Database;
    getCurrentAuthContext: AuthContextResolver;
    getSessionProbeContext?: AuthContextResolver;
    localAuthService?: LocalAuthService;
    authPublicConfig?: () => Promise<AuthPublicConfig> | AuthPublicConfig;
    localUserImportEnabled?: boolean;
  }
) {
  if (!options.getCurrentAuthContext) {
    throw new Error("Auth context resolver is required for auth routes.");
  }

  router.get("/api/v1/auth/local-config", async () => {
    const config = await (options.authPublicConfig?.() ?? options.localAuthService?.getPublicConfig() ?? {
      provider: "development",
      selfRegisterEnabled: false,
      hasLocalAdmin: true,
      evaluationOrganizationName: null
    } satisfies AuthPublicConfig);
    return { status: 200, body: { ...config, localUserImportEnabled: options.localUserImportEnabled ?? false } };
  });

  router.get("/api/v1/platform/experience-registration", async (request) => {
    requirePlatformOrganizationManager(await options.getCurrentAuthContext(request));
    return { status: 200, body: { item: options.localAuthService ? await options.localAuthService.getRegistrationSettings()
      : { enabled: false, organizationId: null, organizationName: null, source: "default", available: false } } };
  });
  router.patch("/api/v1/platform/experience-registration", async (request) => {
    const actor = await options.getCurrentAuthContext(request);
    requirePlatformOrganizationManager(actor);
    if (!options.localAuthService) throw new ApiError("FORBIDDEN", "当前认证方式不支持本地密码公开注册。");
    const input = parseWithSchema(updateExperienceRegistrationSchema, request.body, "Invalid experience registration settings.");
    return { status: 200, body: { item: await options.localAuthService.updateRegistrationSettings(createUserInvocation(actor), input, request.requestId) } };
  });

  router.post("/api/v1/auth/register", async (request) => {
    if (!options.localAuthService) {
      throw new ApiError("NOT_FOUND", "Local account registration is not enabled.");
    }
    const body = parseWithSchema(registerBodySchema, request.body, "Invalid registration input.");
    const result = await options.localAuthService.register(body, {
      requestId: request.requestId,
      clientIp: request.clientIp
    });
    if (result.status === "pending_approval") {
      return {
        status: 202,
        body: result
      };
    }
    return {
      status: 201,
      body: sessionResponse(result)
    };
  });

  router.post("/api/v1/auth/login", async (request) => {
    if (!options.localAuthService) {
      throw new ApiError("NOT_FOUND", "Local account login is not enabled.");
    }
    const body = parseWithSchema(loginBodySchema, request.body, "Invalid login input.");
    const result = await options.localAuthService.login(body, {
      requestId: request.requestId,
      clientIp: request.clientIp
    });
    return {
      status: 200,
      body: sessionResponse(result)
    };
  });

  router.post("/api/v1/auth/logout", async (request) => {
    if (!options.localAuthService) {
      throw new ApiError("NOT_FOUND", "Local account logout is not enabled.");
    }
    const auth = await options.getCurrentAuthContext(request);
    await options.localAuthService.logout(request.headers.authorization, auth, { requestId: request.requestId });
    return {
      status: 200,
      body: { ok: true }
    };
  });

  router.get("/api/v1/me", async (request) => {
    return {
      status: 200,
      body: await (options.getSessionProbeContext ?? options.getCurrentAuthContext)(request)
    };
  });

  router.post("/api/v1/organization/operating-scope", async (request) => {
    const actor = await options.getCurrentAuthContext(request);
    const body = parseWithSchema(enterOperatingContextBodySchema, request.body, "Invalid operating Organization input.");
    if (!options.db) throw new ApiError("NOT_FOUND", "Organization storage is not enabled.");
    return { status: 200, body: await enterOperatingContext(options.db, createUserInvocation(actor), body.organizationId, { requestId: request.requestId }) };
  });

  router.patch("/api/v1/me/profile", async (request) => {
    const auth = await options.getCurrentAuthContext(request);
    const body = parseWithSchema(updateProfileBodySchema, request.body, "Invalid profile input.");
    if (!options.db) throw new ApiError("NOT_FOUND", "Profile storage is not enabled.");
    return {
      status: 200,
      body: await updateCurrentUserProfile(options.db, createUserInvocation(auth), body, { requestId: request.requestId })
    };
  });

  router.post("/api/v1/me/password", async (request) => {
    if (!options.localAuthService) {
      throw new ApiError("NOT_FOUND", "Local password changes are not enabled.");
    }
    const auth = await options.getCurrentAuthContext(request);
    const body = parseWithSchema(changePasswordBodySchema, request.body, "Invalid password change input.");
    return {
      status: 200,
      body: await options.localAuthService.changePassword(auth, body, {
        requestId: request.requestId,
        authorization: request.headers.authorization
      })
    };
  });
}
