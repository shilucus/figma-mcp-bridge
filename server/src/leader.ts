import http from "node:http";
import { BlockList } from "node:net";
import type { Duplex } from "node:stream";
import { Bridge, verifyBridgeToken } from "./bridge.js";
import { validateRpc } from "./schema.js";
import { isRunScriptEnabled } from "./tools.js";
import type { RPCResponse } from "./types.js";
import { VERSION } from "./version.js";

export const BRIDGE_SERVER_ID = "figma-mcp-bridge";

// Max accepted JSON body size on /rpc (16 MiB).
const MAX_RPC_BODY_BYTES = 16 * 1024 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item): item is string => typeof item === "string");

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

const isLoopbackRequest = (req: http.IncomingMessage): boolean => {
  const { remoteAddress, remoteFamily } = req.socket;
  return (
    remoteAddress !== undefined &&
    loopback.check(remoteAddress, remoteFamily === "IPv6" ? "ipv6" : "ipv4")
  );
};

/**
 * Leader owns the WebSocket bridge to Figma and exposes HTTP endpoints for followers.
 * Endpoints:
 *   /ws   — WebSocket upgrade for the Figma plugin
 *   /ping — Health check
 *   /rpc  — JSON RPC for follower tool calls
 */
export class Leader {
  private bridge: Bridge;
  private server: http.Server | null = null;

  constructor(
    private port: number,
    private host: string
  ) {
    this.bridge = new Bridge();
  }

  getBridge(): Bridge {
    return this.bridge;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.url === "/ping" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "ok", server: BRIDGE_SERVER_ID, version: VERSION }));
          return;
        }

        if (req.url === "/rpc" && req.method === "POST") {
          // Only follower processes on this machine may call /rpc: followers always reach
          // the leader through localhost, even when FIGMA_BRIDGE_HOST exposes the port for
          // the plugin. Browsers attach an Origin header to every POST; Node's fetch sends none.
          if (req.headers.origin !== undefined || !isLoopbackRequest(req)) {
            this.sendJSON(res, 403, { error: "Forbidden" });
            return;
          }
          const rpcToken =
            typeof req.headers["x-bridge-token"] === "string"
              ? req.headers["x-bridge-token"]
              : undefined;
          if (!verifyBridgeToken(rpcToken, process.env.FIGMA_BRIDGE_TOKEN)) {
            this.sendJSON(res, 403, { error: "Forbidden: invalid bridge token" });
            return;
          }
          this.handleRPC(req, res);
          return;
        }

        res.writeHead(404);
        res.end("Not found");
      });

      server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
        let pathname: string;
        try {
          pathname = new URL(req.url ?? "", "http://localhost").pathname;
        } catch {
          socket.destroy();
          return;
        }
        if (pathname === "/ws") {
          this.bridge.handleUpgrade(req, socket, head);
        } else {
          socket.destroy();
        }
      });

      // Fail fast if port is already in use
      server.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE") {
          reject(new Error(`Port ${this.port} already in use`));
        } else {
          console.error("Leader HTTP server error:", err);
          if (!this.server) reject(err); // reject if during startup
        }
      });

      server.listen(this.port, this.host, () => {
        this.server = server;
        console.error(`Leader listening on ${this.host}:${this.port}`);
        resolve();
      });
    });
  }

  private handleRPC(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let finished = false;

    req.on("error", (err) => {
      if (finished) return;
      finished = true;
      chunks.length = 0;
      if (!res.headersSent && !res.writableEnded) {
        this.sendJSON(res, 400, { error: `Request stream error: ${err.message}` });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    req.on("data", (chunk: Buffer | string) => {
      if (finished) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_RPC_BODY_BYTES) {
        finished = true;
        chunks.length = 0;
        req.pause();
        res.writeHead(413, {
          "Content-Type": "application/json",
          Connection: "close",
        });
        res.end(JSON.stringify({ error: "RPC request body exceeds 16 MB limit" }));
        res.once("finish", () => {
          if (!req.destroyed) req.destroy();
        });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", async () => {
      if (finished) return;
      finished = true;
      const body = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      try {
        const raw: unknown = JSON.parse(body);
        if (!isRecord(raw)) {
          this.sendJSON(res, 400, { error: "RPC request body must be a JSON object" });
          return;
        }
        const tool = raw.tool;
        if (typeof tool !== "string" || tool.length === 0) {
          this.sendJSON(res, 400, { error: "RPC tool must be a non-empty string" });
          return;
        }
        const fileKey = raw.fileKey;
        if (fileKey !== undefined && (typeof fileKey !== "string" || fileKey.length === 0)) {
          this.sendJSON(res, 400, { error: "RPC fileKey must be a non-empty string" });
          return;
        }
        const rawNodeIds = raw.nodeIds;
        if (rawNodeIds !== undefined && !isStringArray(rawNodeIds)) {
          this.sendJSON(res, 400, { error: "RPC nodeIds must be an array of strings" });
          return;
        }
        const rawParams = raw.params;
        if (rawParams !== undefined && !isRecord(rawParams)) {
          this.sendJSON(res, 400, { error: "RPC params must be a JSON object" });
          return;
        }

        // Handle list_files as a special RPC (not forwarded to plugin)
        if (tool === "list_files") {
          this.sendJSON(res, 200, {
            data: this.bridge.listConnectedFiles(),
          });
          return;
        }

        // Followers register run_script from their own env, so the leader, which owns
        // the plugin connection, must enforce the opt-in as well.
        if (tool === "run_script" && !isRunScriptEnabled()) {
          this.sendJSON(res, 403, {
            error:
              "run_script is disabled: the bridge process connected to Figma was started without FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1. Set it in every MCP client config that runs the bridge, then restart them.",
          });
          return;
        }

        const validation = validateRpc(tool, rawNodeIds, rawParams);
        if (validation.error !== null) {
          this.sendJSON(res, 400, { error: validation.error });
          return;
        }

        // Forward the schema's output, not the caller's raw object: schemas may
        // normalise input (e.g. the create_* field aliases), and the plugin only
        // understands the canonical spelling. The same goes for node ids, which
        // may have been validated from `params.nodeId` rather than the wire.
        const { request } = validation;

        // save_screenshots writes to the caller's workspace cwd, so it must execute
        // locally in the MCP server process rather than inside the leader over /rpc.
        if (request.tool === "save_screenshots") {
          this.sendJSON(res, 400, {
            error:
              "save_screenshots must execute locally in the MCP server process and cannot be forwarded over /rpc.",
          });
          return;
        }

        const resp = await this.bridge.sendWithParams(
          request.tool,
          request.nodeIds,
          request.params,
          fileKey
        );

        this.sendJSON(res, 200, resp.error ? { error: resp.error } : { data: resp.data });
      } catch (err) {
        this.sendJSON(res, 200, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  private sendJSON(res: http.ServerResponse, status: number, body: RPCResponse): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }

  stop(): void {
    this.bridge.close();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
