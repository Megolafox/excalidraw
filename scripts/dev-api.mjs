/**
 * Local dev server for the Vercel function in api/sandbox.mjs.
 *
 *   node scripts/dev-api.mjs
 *
 * Listens on http://localhost:3010 and is proxied by Vite (see
 * excalidraw-app/vite.config.mts). OPENLABS_TOKEN is read from the shell
 * environment — never write it into a file.
 */

import http from "node:http";

import handler from "../api/sandbox.mjs";

const PORT = Number(process.env.DEV_API_PORT || 3010);

const server = http.createServer(async (req, res) => {
  if (!req.url?.startsWith("/api/sandbox")) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }

  // Collect the raw body and emulate Vercel's req.body parsing.
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
  }
  try {
    req.body = raw ? JSON.parse(raw) : {};
  } catch {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Invalid JSON body" }));
    return;
  }

  // Minimal res helpers so the same handler runs unchanged.
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(payload));
    return res;
  };

  try {
    await handler(req, res);
  } catch (err) {
    if (!res.writableEnded) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Internal error" }));
    }
  }
});

server.listen(PORT, () => {
  console.log(`[dev-api] listening on http://localhost:${PORT}`);
});
