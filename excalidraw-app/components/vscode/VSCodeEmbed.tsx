import { useCallback, useEffect, useRef, useState } from "react";

import { VSCODE_TEST_PREVIEW_URL } from "./constants";

type Phase = "idle" | "loading" | "ready" | "error";

type PreviewInfo = { url: string; expiresAt?: string };

/**
 * Calls our own backend. The browser never talks to OpenLabs directly and
 * never sees OPENLABS_TOKEN — it only POSTs `{ action }` to /api/sandbox.
 */
const postSandbox = async (action: string): Promise<any> => {
  const res = await fetch("/api/sandbox", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error || `请求失败 (HTTP ${res.status})`);
  }
  return body;
};

/**
 * Idempotent: starts the machine / installs / starts code-server only when
 * needed, then returns a fresh preview URL (valid for ~1 hour).
 */
const requestPreviewUrl = async (): Promise<PreviewInfo> => {
  if (VSCODE_TEST_PREVIEW_URL) {
    return { url: VSCODE_TEST_PREVIEW_URL };
  }

  const ensured = await postSandbox("ensure");
  if (ensured?.state !== "started") {
    throw new Error(
      ensured?.error || `云端机器状态异常: ${ensured?.state ?? "unknown"}`,
    );
  }

  const preview = await postSandbox("preview");
  if (!preview?.url) {
    throw new Error(preview?.error || "后端没有返回预览链接");
  }
  return { url: preview.url, expiresAt: preview.expiresAt };
};

const styles = {
  root: {
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    background: "#f8f9fa",
    color: "#1e1e1e",
    fontFamily:
      "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    border: "1px solid #ced4da",
    borderRadius: 8,
    padding: 24,
    boxSizing: "border-box" as const,
    userSelect: "none" as const,
    textAlign: "center" as const,
  },
  title: {
    fontSize: 22,
    fontWeight: 600,
    margin: 0,
    letterSpacing: 0.3,
  },
  hint: { fontSize: 13, color: "#6c757d", margin: 0, lineHeight: 1.5 },
  button: {
    marginTop: 4,
    padding: "10px 20px",
    fontSize: 14,
    fontWeight: 500,
    color: "#ffffff",
    background: "#4b5563",
    border: "none",
    borderRadius: 6,
    cursor: "pointer",
  },
  error: { fontSize: 13, color: "#c92a2a", margin: 0, lineHeight: 1.5 },
  spinnerWrap: {
    width: 28,
    height: 28,
    border: "3px solid #dee2e6",
    borderTopColor: "#4b5563",
    borderRadius: "50%",
    animation: "vscode-embed-spin 0.8s linear infinite",
  },
} as const;

export const VSCodeEmbed = () => {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<PreviewInfo | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const open = useCallback(async () => {
    setPhase("loading");
    setError("");
    try {
      const info = await requestPreviewUrl();
      if (!aliveRef.current) {
        return;
      }
      setPreview(info);
      setPhase("ready");
    } catch (err) {
      if (!aliveRef.current) {
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      setPhase("error");
    }
  }, []);

  /** Silently renew the preview URL shortly before it expires (~1h). */
  const refresh = useCallback(async () => {
    try {
      const info = await requestPreviewUrl();
      if (aliveRef.current) {
        setPreview(info);
      }
    } catch {
      // keep the current iframe; the user can click "重新连接"
    }
  }, []);

  useEffect(() => {
    if (phase !== "ready" || !preview?.expiresAt) {
      return;
    }
    const expiresAt = Date.parse(preview.expiresAt);
    if (Number.isNaN(expiresAt)) {
      return;
    }
    const delay = Math.max(expiresAt - Date.now() - 60_000, 10_000);
    const timer = window.setTimeout(() => {
      void refresh();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [phase, preview, refresh]);

  if (phase === "ready" && preview) {
    return (
      <iframe
        title="VS Code"
        src={preview.url}
        style={{
          width: "100%",
          height: "100%",
          border: "none",
          background: "#1e1e1e",
          display: "block",
        }}
        allow="clipboard-read; clipboard-write; fullscreen"
        sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-downloads allow-modals"
        referrerPolicy="no-referrer-when-downgrade"
        onError={() => {
          setPhase("error");
          setError("预览链接加载失败，请点击重试");
        }}
      />
    );
  }

  return (
    <div style={styles.root}>
      <style>
        {`@keyframes vscode-embed-spin { to { transform: rotate(360deg); } }`}
      </style>
      <p style={styles.title}>VS Code</p>
      {phase === "loading" ? (
        <>
          <div style={styles.spinnerWrap} />
          <p style={styles.hint}>
            正在启动云端 VS Code…
            <br />
            首次启动约 20 秒
          </p>
        </>
      ) : phase === "error" ? (
        <>
          <p style={styles.error}>启动失败：{error}</p>
          <button style={styles.button} onClick={() => void open()}>
            重试
          </button>
        </>
      ) : (
        <>
          <p style={styles.hint}>
            在云端沙箱中运行，浏览器里直接使用
            <br />
            机器空闲 30 分钟后自动停机
          </p>
          <button style={styles.button} onClick={() => void open()}>
            打开 VS Code
          </button>
        </>
      )}
    </div>
  );
};
