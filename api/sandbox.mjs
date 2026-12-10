/**
 * Vercel serverless function (Node runtime).
 *
 *   POST /api/sandbox   body: { action, adminKey? }
 *
 * The OpenLabs token is read from process.env.OPENLABS_TOKEN (server-side
 * only). It is never sent to the browser, returned in responses, or logged.
 *
 * Public actions (used by the whiteboard):
 *   - status   sandbox state + today's usage
 *   - ensure   idempotent: start/resume machine, install/start code-server,
 *              wait until /healthz is alive
 *   - preview  fresh preview URL for port 8080
 *
 * Admin actions (require adminKey = sha256(OPENLABS_TOKEN).slice(0, 16)):
 *   - stop     stop the machine (files kept)
 *   - restart  restart code-server (pkill + start + wait /healthz)
 *   - test     health snapshot: machine state, code-server health, python
 */

import crypto from "node:crypto";

const OPENLABS_API =
  process.env.OPENLABS_API_URL ||
  "https://openlabs.live/api/builder-sandbox/v1";

const CODE_SERVER_VERSION = "4.146.0";
const CS_BIN = `~/.local/lib/code-server-${CODE_SERVER_VERSION}-linux-amd64/bin/code-server`;
const PORT = 8080;

// Hobby plan max is 60s; the measured cold path is well under that.
export const config = { maxDuration: 60 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class SandboxError extends Error {
  constructor(message, status = 500, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Management key derived from OPENLABS_TOKEN. A leaked derived key can only
 * control the sandbox machine — it cannot be reversed into the token.
 */
const deriveAdminKey = () => {
  const token = process.env.OPENLABS_TOKEN;
  if (!token) {
    return null;
  }
  return crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
};

const assertAdmin = (body) => {
  const expected = deriveAdminKey();
  if (!expected) {
    throw new SandboxError(
      "服务器未配置 OPENLABS_TOKEN",
      500,
      "server_misconfigured",
    );
  }
  const provided = typeof body?.adminKey === "string" ? body.adminKey : "";
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new SandboxError("管理密钥不正确", 401, "unauthorized");
  }
};

/**
 * Calls the OpenLabs proxy API. The Authorization header is only ever
 * constructed here, on the server.
 */
async function call(method, path, body, timeoutMs = 30_000) {
  const token = process.env.OPENLABS_TOKEN;
  if (!token) {
    throw new SandboxError(
      "服务器未配置 OPENLABS_TOKEN（请在 Vercel 项目环境变量中设置）",
      500,
      "server_misconfigured",
    );
  }

  let res;
  try {
    res = await fetch(`${OPENLABS_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new SandboxError(
      "连接 OpenLabs 服务失败，请稍后重试",
      502,
      "upstream_unreachable",
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new SandboxError(
      data?.message || `OpenLabs 服务返回 ${res.status}`,
      res.status,
      data?.error,
    );
  }
  return data;
}

/** GET /sandbox, treating 404 (no machine yet) as null. */
async function getSandboxSafe() {
  try {
    const { sandbox } = await call("GET", "/sandbox");
    return sandbox ?? null;
  } catch (err) {
    if (err instanceof SandboxError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

async function exec(command, { timeout, background } = {}) {
  return call(
    "POST",
    "/sandbox/exec",
    {
      command,
      ...(timeout !== undefined ? { timeout } : {}),
      ...(background ? { background: true } : {}),
    },
    (timeout ?? 60) * 1000 + 15_000,
  );
}

const isCodeServerUp = async () => {
  const up = await exec(
    `curl -sf -o /dev/null http://127.0.0.1:${PORT} && echo UP || echo DOWN`,
  );
  return /\bUP\b/.test(up.result ?? "");
};

/** /healthz reports {"status":"alive"} once the workbench is ready. */
const isCodeServerHealthy = async () => {
  const hz = await exec(
    `curl -sf http://127.0.0.1:${PORT}/healthz || echo NO_HEALTHZ`,
  );
  return /\balive\b/.test(hz.result ?? "");
};

const startCodeServer = async () => {
  await exec(`${CS_BIN} --bind-addr 0.0.0.0:${PORT} --auth none ~`, {
    background: true,
  });

  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    await sleep(1_000);
    if (await isCodeServerUp()) {
      break;
    }
  }
  if (!(await isCodeServerUp())) {
    throw new SandboxError(
      "code-server 启动超时，请重试",
      504,
      "code_server_timeout",
    );
  }

  // Wait for the workbench (not just the port) to be ready.
  const healthDeadline = Date.now() + 15_000;
  while (Date.now() < healthDeadline) {
    if (await isCodeServerHealthy()) {
      return;
    }
    await sleep(1_000);
  }
  // Older code-server versions may not expose /healthz; port UP is then
  // the best available signal.
};

async function ensure() {
  const startedAt = Date.now();
  const budgetLeft = () => 55_000 - (Date.now() - startedAt);

  let sb = await getSandboxSafe();

  if (sb?.state !== "started") {
    try {
      await call("POST", "/sandbox");
    } catch (err) {
      // 409 = still creating / not ready; keep polling below.
      if (!(err instanceof SandboxError && err.status === 409)) {
        throw err;
      }
    }

    const deadline = Date.now() + Math.max(budgetLeft() - 20_000, 10_000);
    while (sb?.state !== "started") {
      if (sb && ["deleted", "error", "build_failed"].includes(sb.state)) {
        throw new SandboxError(
          `云端机器状态异常: ${sb.state}`,
          409,
          "sandbox_not_running",
        );
      }
      if (Date.now() > deadline) {
        throw new SandboxError(
          "云端机器启动超时，请重试",
          504,
          "start_timeout",
        );
      }
      await sleep(1_500);
      sb = await getSandboxSafe();
    }
  }

  // 1) code-server installed? (~ persists across stop/resume)
  const installed = await exec(
    `test -x ${CS_BIN} && echo installed || echo missing`,
  );
  if (!/\binstalled\b/.test(installed.result ?? "")) {
    if (budgetLeft() < 25_000) {
      throw new SandboxError(
        "正在安装 code-server，请重试",
        504,
        "install_in_progress",
      );
    }
    const install = await exec(
      `curl -fsSL -o /tmp/cs.tgz https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-linux-amd64.tar.gz` +
        ` && mkdir -p ~/.local/lib && tar -xzf /tmp/cs.tgz -C ~/.local/lib && echo INSTALL_OK`,
      { timeout: 45 },
    );
    if (!/\bINSTALL_OK\b/.test(install.result ?? "")) {
      throw new SandboxError(
        `code-server 安装失败 (exit ${install.exitCode})`,
        502,
        "install_failed",
      );
    }
  }

  // 2) code-server running and healthy?
  if (!(await isCodeServerUp())) {
    await startCodeServer();
  } else if (!(await isCodeServerHealthy())) {
    // Port is up but the workbench is unhealthy — restart it.
    await restartCodeServer();
  }

  return { state: "started", ready: true };
}

async function restartCodeServer() {
  await exec(`pkill -f code-server || true; sleep 2; echo KILLED`);
  await startCodeServer();
}

export default async function handler(req, res) {
  const startedAt = Date.now();
  const action = req.body?.action;

  const reply = (status, payload) => {
    res.status(status).json(payload);
    // Never log the body beyond the action name; no env values.
    console.log(
      `[sandbox] ${String(action ?? "-")} -> ${status} (${Date.now() - startedAt}ms)`,
    );
  };

  if (req.method !== "POST") {
    return reply(405, { error: "Method not allowed" });
  }
  if (!action) {
    return reply(400, { error: "Missing action" });
  }

  try {
    switch (action) {
      case "status": {
        const status = await call("GET", "/sandbox");
        return reply(200, {
          sandbox: status.sandbox ?? null,
          usage: status.usage ?? null,
        });
      }
      case "ensure": {
        const result = await ensure();
        return reply(200, result);
      }
      case "preview": {
        const preview = await call("POST", "/sandbox/preview", { port: PORT });
        return reply(200, {
          url: preview.url,
          port: preview.port,
          expiresAt: preview.expiresAt,
        });
      }
      case "stop": {
        assertAdmin(req.body);
        await call("POST", "/sandbox/stop");
        return reply(200, { ok: true });
      }
      case "restart": {
        assertAdmin(req.body);
        await restartCodeServer();
        return reply(200, { ok: true, ready: await isCodeServerHealthy() });
      }
      case "test": {
        assertAdmin(req.body);
        const status = await call("GET", "/sandbox");
        const sandbox = status.sandbox ?? null;
        const result = {
          state: sandbox?.state ?? "none",
          usage: status.usage ?? null,
          codeServer: null,
          python: null,
        };
        if (sandbox?.state === "started") {
          result.codeServer = {
            listening: await isCodeServerUp(),
            healthz: await isCodeServerHealthy(),
          };
          const py = await exec(
            'export PATH="$VIRTUAL_ENV/bin:$PATH"; python3 -V 2>&1 || true',
          );
          result.python = (py.result ?? "").trim() || null;
        }
        return reply(200, result);
      }
      default:
        return reply(400, { error: `Unknown action: ${String(action)}` });
    }
  } catch (err) {
    if (err instanceof SandboxError) {
      return reply(err.status, { error: err.message, code: err.code });
    }
    return reply(500, { error: "Internal error" });
  }
}
