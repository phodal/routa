import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getHttpSessionStore,
  httpSessionStore,
  getAcpProcessManager,
  acpProcessManager,
  getSessionWriteBuffer,
  sessionWriteBuffer,
  getSessionRoutingRecord,
  getRequiredRunnerUrl,
  isForwardedAcpRequest,
  proxyRequestToRunner,
  runnerUnavailableResponse,
  loadHistorySinceEventIdFromDb,
  loadSessionFromDb,
  loadSessionFromLocalStorage,
  persistSessionToDb,
  updateSessionExecutionBindingInDb,
  createAgent,
  createWorkspaceSessionSandbox,
} = vi.hoisted(() => {
  const store = {
    attachSse: vi.fn(),
    pushConnected: vi.fn(),
    detachSse: vi.fn(),
    flushAgentBuffer: vi.fn(),
    getSession: vi.fn(),
    getConsolidatedHistory: vi.fn(() => []),
    upsertSession: vi.fn(),
    updateSessionAcpStatus: vi.fn(),
    pushNotification: vi.fn(),
    pushUserMessage: vi.fn(),
  };
  const processManager = {
    createSession: vi.fn(),
    loadSession: vi.fn(),
    hasActiveSession: vi.fn(),
    respondToUserInput: vi.fn(),
    getProcess: vi.fn(),
    getClaudeProcess: vi.fn(),
    isClaudeSession: vi.fn(),
    getAcpSessionId: vi.fn(),
    isDockerAdapterSession: vi.fn(),
    isOpencodeAdapterSession: vi.fn(),
    isClaudeCodeSdkSession: vi.fn(),
    isClaudeCodeSdkSessionAsync: vi.fn(),
    isOpencodeSdkSessionAsync: vi.fn(),
    getOrRecreateClaudeCodeSdkAdapter: vi.fn(),
    getOpencodeAdapter: vi.fn(),
    getDockerAdapter: vi.fn(),
    cancel: vi.fn(),
    createWorkspaceAgentSession: vi.fn(),
  };
  const writeBuffer = {
    add: vi.fn(),
    replace: vi.fn(),
    flush: vi.fn(),
  };

  return {
    getHttpSessionStore: vi.fn(() => store),
    httpSessionStore: store,
    getAcpProcessManager: vi.fn(() => processManager),
    acpProcessManager: processManager,
    getSessionWriteBuffer: vi.fn(() => writeBuffer),
    sessionWriteBuffer: writeBuffer,
    getSessionRoutingRecord: vi.fn(),
    getRequiredRunnerUrl: vi.fn(),
    isForwardedAcpRequest: vi.fn(),
    proxyRequestToRunner: vi.fn(),
    runnerUnavailableResponse: vi.fn(),
    loadHistorySinceEventIdFromDb: vi.fn(),
    loadSessionFromDb: vi.fn(),
    loadSessionFromLocalStorage: vi.fn(),
    persistSessionToDb: vi.fn(),
    updateSessionExecutionBindingInDb: vi.fn(),
    createAgent: vi.fn(),
    createWorkspaceSessionSandbox: vi.fn(),
  };
});

vi.mock("@/core/acp/http-session-store", () => ({
  getHttpSessionStore,
}));

vi.mock("@/core/acp/processer", () => ({
  getAcpProcessManager,
}));

vi.mock("../acp-session-history", () => ({
  getSessionWriteBuffer,
}));

vi.mock("@/core/acp/runner-routing", () => ({
  getSessionRoutingRecord,
  getRequiredRunnerUrl,
  isForwardedAcpRequest,
  proxyRequestToRunner,
  runnerUnavailableResponse,
}));

vi.mock("@/core/acp/session-db-persister", async () => {
  const actual = await vi.importActual<typeof import("@/core/acp/session-db-persister")>(
    "@/core/acp/session-db-persister",
  );
  return {
    ...actual,
    loadHistorySinceEventIdFromDb,
    loadSessionFromDb,
    loadSessionFromLocalStorage,
    persistSessionToDb,
    updateSessionExecutionBindingInDb,
  };
});


vi.mock("@/core/routa-system", () => ({
  getRoutaSystem: () => ({ tools: { createAgent } }),
}));

vi.mock("@/core/sandbox/permissions", async () => {
  const actual = await vi.importActual<typeof import("@/core/sandbox/permissions")>(
    "@/core/sandbox/permissions",
  );
  return { ...actual, createWorkspaceSessionSandbox };
});

import { POST } from "../route";

async function newWorkspaceSession(id: number, baseUrl: string) {
  return POST(
    new NextRequest("http://localhost/api/acp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "session/new",
        params: {
          provider: "workspace",
          workspaceId: "default",
          cwd: "/tmp/project",
          model: "qwen/qwen3.5-flash",
          baseUrl,
          apiKey: "session-key",
        },
      }),
    }),
  );
}

function workspaceAgentConfig() {
  expect(acpProcessManager.createWorkspaceAgentSession).toHaveBeenCalledTimes(1);
  return acpProcessManager.createWorkspaceAgentSession.mock.calls[0][3].config;
}

describe("/api/acp session/new workspace agent with a MartLLM base URL", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isForwardedAcpRequest.mockReturnValue(false);
    getRequiredRunnerUrl.mockReturnValue(null);
    updateSessionExecutionBindingInDb.mockResolvedValue(undefined);
    persistSessionToDb.mockResolvedValue(undefined);
    createWorkspaceSessionSandbox.mockResolvedValue(undefined);
    createAgent.mockResolvedValue({ success: true, data: { agentId: "agent-1" } });
    acpProcessManager.createWorkspaceAgentSession.mockResolvedValue("acp-workspace-1");
  });

  it("dispatches the MartLLM OpenAI-compatible base to the martllm provider", async () => {
    const response = await newWorkspaceSession(31, "https://api.martllm.com/v1");

    await expect(response.json()).resolves.toMatchObject({
      jsonrpc: "2.0",
      id: 31,
      result: { provider: "workspace", acpStatus: "connecting" },
    });
    expect(workspaceAgentConfig()).toEqual({
      provider: "martllm",
      modelId: "qwen/qwen3.5-flash",
      baseUrl: "https://api.martllm.com/v1",
      apiKey: "session-key",
    });
  });

  it("also dispatches the pre-rename api.uberllm.dev /v1 base to martllm", async () => {
    await newWorkspaceSession(32, "https://api.uberllm.dev/v1");
    expect(workspaceAgentConfig().provider).toBe("martllm");
  });

  it("does not infer martllm for a lookalike host or for the bare host", async () => {
    await newWorkspaceSession(33, "https://api.martllm.com.attacker.example/v1");
    expect(workspaceAgentConfig()).not.toHaveProperty("provider");

    acpProcessManager.createWorkspaceAgentSession.mockClear();
    // The bare host is the Anthropic-compatible base, not the OpenAI-compatible one.
    await newWorkspaceSession(34, "https://api.martllm.com");
    expect(workspaceAgentConfig()).not.toHaveProperty("provider");
  });

  it("keeps the caller's base URL and key unchanged (no server key is injected)", async () => {
    await newWorkspaceSession(35, "https://api.martllm.com/v1");
    const config = workspaceAgentConfig();
    expect(config.apiKey).toBe("session-key");
    expect(config.baseUrl).toBe("https://api.martllm.com/v1");
  });
});
