import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveXiaozeLlmConfig } from "../../config/xiaozeLlmConfig";
import type { Queryable } from "../../shared/database/client";
import * as dtsToolchain from "../parameter-files/dtsToolchain";
import { catalogPublicationDependencyHealth, buildLiveHealth, buildReadyHealth } from "./health";

describe("operations health", () => {
  describe("project DTS toolchain readiness", () => {
    const pinned = dtsToolchain.loadPinnedToolchainVersions();
    const native = pinned.dtc.version;
    afterEach(() => vi.restoreAllMocks());

    it.each([
      { dtc: native, fdtoverlay: native, dtschema: null, status: "ready" },
      { dtc: native, fdtoverlay: native, dtschema: "0.0", status: "ready" },
      { dtc: null, fdtoverlay: native, dtschema: pinned.dtschema, status: "missing" },
      { dtc: native, fdtoverlay: null, dtschema: pinned.dtschema, status: "missing" },
      { dtc: native, fdtoverlay: "0.0", dtschema: pinned.dtschema, status: "failed" },
    ])("reports $status for dtc=$dtc, fdtoverlay=$fdtoverlay, dtschema=$dtschema", async ({ dtc, fdtoverlay, dtschema, status }) => {
      vi.spyOn(dtsToolchain, "probeDtsToolchain").mockResolvedValue({
        dtc: { path: dtc && "dtc", version: dtc },
        fdtoverlay: { path: fdtoverlay && "fdtoverlay", version: fdtoverlay },
        dtschema: { path: dtschema && "dt-validate", version: dtschema }
      });
      const health = await buildReadyHealth({});
      expect(health.body.dependencies.dtsToolchain).toMatchObject({
        ok: status === "ready",
        status,
        details: { dtschema: dtschema ?? "unavailable" }
      });
    });
  });

  it("reports liveness without checking dependencies", () => {
    expect(buildLiveHealth()).toMatchObject({
      ok: true,
      service: "wiseeff-api",
      status: "live"
    });
  });

  it("sets catalogPublication.ok from dual-fact without flipping process readiness", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 }),
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const }),
    };
    const dual = {
      status: "not-ready" as const,
      onlinePublicationReady: false as const,
      reasons: ["legacy-d1-without-receipt"] as const,
    };
    expect(catalogPublicationDependencyHealth(dual)).toMatchObject({
      ok: false,
      status: "failed",
      details: { onlinePublicationReady: false },
    });
    await expect(
      buildReadyHealth({
        db,
        objectStore,
        includeDtsToolchain: false,
        catalogPublication: dual,
      }),
    ).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        status: "ready",
        dependencies: {
          catalogPublication: { ok: false, status: "failed" },
        },
      },
    });
  });

  it("reports ready when database dependency passes", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(buildReadyHealth({ db, objectStore })).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        service: "wiseeff-api",
        status: "ready",
        dependencies: {
          database: { ok: true, status: "ready" },
          objectStore: { ok: true, status: "ready" }
        }
      }
    });
  });

  it("returns 503 with actionable dependency status when database is missing", async () => {
    await expect(buildReadyHealth({})).resolves.toMatchObject({
      status: 503,
      body: {
        ok: false,
        service: "wiseeff-api",
        status: "not_ready",
        dependencies: {
          database: {
            ok: false,
            status: "missing",
            message: "DATABASE_URL is not configured for this API process."
          },
          objectStore: {
            ok: false,
            status: "missing",
            message: "Object storage is not configured for this API process."
          }
        }
      }
    });
  });

  it("returns 503 when object store readiness fails", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({
        ok: false as const,
        status: "failed" as const,
        message: "Object store probe failed."
      })
    };

    await expect(buildReadyHealth({ db, objectStore })).resolves.toMatchObject({
      status: 503,
      body: {
        ok: false,
        status: "not_ready",
        dependencies: {
          database: { ok: true, status: "ready" },
          objectStore: {
            ok: false,
            status: "failed",
            message: "Object store readiness failed. Verify endpoint, bucket, credentials, TLS policy, and S3 compatibility."
          }
        }
      }
    });
  });

  it("returns 503 with sanitized actionable object-store readiness failures", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => {
        throw new Error("AccessDenied secretAccessKey=super-secret https://storage.example.com/bucket?X-Amz-Signature=abc");
      }
    };

    await expect(buildReadyHealth({ db, objectStore })).resolves.toMatchObject({
      status: 503,
      body: {
        ok: false,
        status: "not_ready",
        dependencies: {
          database: { ok: true, status: "ready" },
          objectStore: {
            ok: false,
            status: "failed",
            message: "Object store readiness failed: credentials or access policy denied. Verify endpoint, bucket policy, access key, and secret rotation."
          }
        }
      }
    });
  });

  it("includes worker queue health in readiness when requested", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>(text: string) => {
        if (text.includes("from jobs")) {
          return {
            rows: [
              {
                queued: "1",
                processing: "0",
                dead_lettered: "0",
                oldest_queued_at: null
              } as Row
            ],
            rowCount: 1
          };
        }

        return { rows: [{ ok: 1 } as Row], rowCount: 1 };
      }
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(buildReadyHealth({ db, objectStore, includeWorkerQueue: true })).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        dependencies: {
          workerQueue: {
            ok: true,
            status: "ready",
            queued: 1,
            processing: 0,
            deadLettered: 0,
            oldestQueuedAgeMs: null
          }
        }
      }
    });
  });

  it("includes durable queue transport health separately from database job stats", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>(text: string) => {
        if (text.includes("from jobs")) {
          return {
            rows: [
              {
                queued: "0",
                processing: "0",
                dead_lettered: "0",
                oldest_queued_at: null
              } as Row
            ],
            rowCount: 1
          };
        }

        return { rows: [{ ok: 1 } as Row], rowCount: 1 };
      }
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        includeWorkerQueue: true,
        durableQueue: {
          ok: true,
          status: "ready",
          waiting: 0,
          active: 0,
          completed: 1,
          failed: 0,
          delayed: 0,
          paused: false
        }
      })
    ).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        dependencies: {
          workerQueue: { ok: true, status: "ready" },
          durableQueue: {
            ok: true,
            status: "ready",
            transport: { waiting: 0, completed: 1 },
            database: { queued: 0, deadLettered: 0 }
          }
        }
      }
    });
  });

  it("loads durable queue transport health from a runtime checker", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>(text: string) => {
        if (text.includes("from jobs")) {
          return {
            rows: [{ queued: "0", processing: "0", dead_lettered: "0", oldest_queued_at: null } as Row],
            rowCount: 1
          };
        }
        return { rows: [{ ok: 1 } as Row], rowCount: 1 };
      }
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };
    let waiting = 0;
    const durableQueue = {
      checkHealth: async () => ({
        ok: true,
        status: "ready" as const,
        waiting: ++waiting,
        active: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
        paused: false
      })
    };

    await expect(buildReadyHealth({ db, objectStore, includeWorkerQueue: true, durableQueue })).resolves.toMatchObject({
      body: { dependencies: { durableQueue: { transport: { waiting: 1 } } } }
    });
    await expect(buildReadyHealth({ db, objectStore, includeWorkerQueue: true, durableQueue })).resolves.toMatchObject({
      body: { dependencies: { durableQueue: { transport: { waiting: 2 } } } }
    });
  });

  it("returns 503 when durable queue transport is failed", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>(text: string) => {
        if (text.includes("from jobs")) {
          return {
            rows: [{ queued: "0", processing: "0", dead_lettered: "0", oldest_queued_at: null } as Row],
            rowCount: 1
          };
        }
        return { rows: [{ ok: 1 } as Row], rowCount: 1 };
      }
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        includeWorkerQueue: true,
        durableQueue: {
          ok: false,
          status: "failed",
          waiting: 0,
          active: 0,
          completed: 0,
          failed: 0,
          delayed: 0,
          paused: false,
          message: "Redis connection failed."
        }
      })
    ).resolves.toMatchObject({
      status: 503,
      body: {
        ok: false,
        status: "not_ready",
        dependencies: {
          durableQueue: {
            ok: false,
            status: "failed",
            message: "Redis connection failed."
          }
        }
      }
    });
  });

  it("includes Xiaoze LLM readiness when env is provided", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        env: {
          XIAOZE_LLM_CONFIG: resolveXiaozeLlmConfig({
            XIAOZE_LLM_API_BASE_URL: "https://agent.example.com",
            XIAOZE_LLM_API_KEY: "test-key",
            XIAOZE_LLM_MODEL: "xiaoze-model"
          }),
          LOG_ANALYSIS_DETERMINISTIC: true
        }
      })
    ).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        dependencies: {
          xiaozeLlm: {
            ok: true,
            status: "ready",
            details: {
              baseUrlConfigured: true,
              model: "xiaoze-model"
            }
          }
        }
      }
    });
  });

  it("includes log analysis LLM readiness when env is provided", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        env: {
          XIAOZE_LLM_CONFIG: resolveXiaozeLlmConfig({
            XIAOZE_LLM_API_BASE_URL: "https://agent.example.com",
            XIAOZE_LLM_API_KEY: "test-key"
          }),
          LOG_ANALYSIS_API_BASE_URL: "https://llm.example.com",
          LOG_ANALYSIS_API_KEY: "log-key",
          LOG_ANALYSIS_MODEL: "log-model"
        }
      })
    ).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        dependencies: {
          logAnalysisLlm: {
            ok: true,
            status: "ready",
            details: {
              baseUrlConfigured: true,
              model: "log-model"
            }
          }
        }
      }
    });
  });

  it("reports missing log analysis LLM config and degrades readiness", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        env: {
          XIAOZE_LLM_CONFIG: resolveXiaozeLlmConfig({
            XIAOZE_LLM_API_BASE_URL: "https://agent.example.com",
            XIAOZE_LLM_API_KEY: "test-key"
          }),
          LOG_ANALYSIS_API_BASE_URL: "https://llm.example.com"
        }
      })
    ).resolves.toMatchObject({
      status: 503,
      body: {
        ok: false,
        dependencies: {
          logAnalysisLlm: {
            ok: false,
            status: "missing",
            message:
              "Log analysis LLM configuration is incomplete; analyses degrade to the rule engine. Missing: LOG_ANALYSIS_API_KEY."
          }
        }
      }
    });
  });

  it("treats deterministic log analysis mode as ready without LLM credentials", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        env: {
          XIAOZE_LLM_CONFIG: resolveXiaozeLlmConfig({
            XIAOZE_LLM_API_BASE_URL: "https://agent.example.com",
            XIAOZE_LLM_API_KEY: "test-key"
          }),
          LOG_ANALYSIS_DETERMINISTIC: true
        }
      })
    ).resolves.toMatchObject({
      status: 200,
      body: {
        ok: true,
        dependencies: {
          logAnalysisLlm: {
            ok: true,
            status: "ready",
            message: "Log analysis deterministic mode; LLM API not required."
          }
        }
      }
    });
  });

  it("reports missing Xiaoze LLM config when live mode env is incomplete", async () => {
    const db: Pick<Queryable, "query"> = {
      query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
    };
    const objectStore = {
      checkHealth: async () => ({ ok: true as const, status: "ready" as const })
    };

    await expect(
      buildReadyHealth({
        db,
        objectStore,
        env: {
          XIAOZE_LLM_CONFIG: resolveXiaozeLlmConfig({
            XIAOZE_LLM_API_BASE_URL: "https://agent.example.com"
          })
        }
      })
    ).resolves.toMatchObject({
      status: 503,
      body: {
        ok: false,
        dependencies: {
          xiaozeLlm: {
            ok: false,
            status: "missing",
            message: "Xiaoze LLM configuration is incomplete. Missing: XIAOZE_LLM_API_KEY."
          }
        }
      }
    });
  });

  it("treats deterministic Xiaoze mode as ready without LLM credentials", async () => {
    process.env.XIAOZE_DETERMINISTIC = "true";
    try {
      const db: Pick<Queryable, "query"> = {
        query: async <Row,>() => ({ rows: [{ ok: 1 } as Row], rowCount: 1 })
      };
      const objectStore = {
        checkHealth: async () => ({ ok: true as const, status: "ready" as const })
      };

      await expect(
        buildReadyHealth({
          db,
          objectStore,
          env: { LOG_ANALYSIS_DETERMINISTIC: true }
        })
      ).resolves.toMatchObject({
        status: 200,
        body: {
          ok: true,
          dependencies: {
            xiaozeLlm: {
              ok: true,
              status: "ready",
              message: "Xiaoze deterministic mode; LLM API not required."
            }
          }
        }
      });
    } finally {
      delete process.env.XIAOZE_DETERMINISTIC;
    }
  });
});
