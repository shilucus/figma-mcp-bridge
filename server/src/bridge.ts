import { randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { ParamlessToolName, PluginParamsMap, PluginToolName } from "./schema.js";
import type { BridgeRequest, BridgeResponse, ConnectedFile } from "./types.js";
import { VERSION } from "./version.js";

/**
 * Allows non-browser WS clients (`undefined`), Figma Desktop sandboxed plugin
 * iframes (`"null"`), official Figma web origins, and any extra origins passed
 * via `FIGMA_BRIDGE_ALLOWED_ORIGINS` (comma-separated).
 */
export function isAllowedWsOrigin(
  origin: string | undefined,
  extraOrigins: readonly string[] = []
): boolean {
  if (origin === undefined || origin === "null") return true;
  if (origin === "https://www.figma.com" || origin === "https://figma.com") return true;
  if (extraOrigins.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && parsed.hostname.endsWith(".figma.com");
  } catch {
    return false;
  }
}

/**
 * Constant-time token comparison. When `expected` is unset/empty, auth is opt-in
 * and all callers are allowed.
 */
export function verifyBridgeToken(
  candidate: string | undefined,
  expected: string | undefined
): boolean {
  if (!expected) return true;
  if (!candidate) return false;
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const getExtraAllowedOrigins = (): string[] =>
  (process.env.FIGMA_BRIDGE_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

// Strip C0/DEL control characters (including CR/LF) before logging untrusted header/query values.
const sanitizeLogValue = (value: string): string => value.replace(/[\u0000-\u001f\u007f]/g, "");

const rejectUpgrade = (socket: Duplex, statusLine: string): void => {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
  } catch {
    // ignore write failures on closing sockets
  }
  socket.destroy();
};

interface PendingRequest {
  resolve: (resp: BridgeResponse) => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  ws: WebSocket;
}

interface ConnectionEntry {
  ws: WebSocket;
  fileKey: string;
  fileName: string;
  pluginVersion?: string;
  isAlive: boolean;
}

export class Bridge {
  private wss: WebSocketServer;
  private connections = new Map<string, ConnectionEntry>();
  private pending = new Map<string, PendingRequest>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on("error", (err) => {
      console.error("WebSocketServer error:", err);
    });

    this.pingTimer = setInterval(() => {
      for (const [fileKey, entry] of this.connections) {
        if (!entry.isAlive) {
          entry.ws.terminate();
          this.connections.delete(fileKey);
          console.error(
            `Plugin dead (no pong): ${sanitizeLogValue(entry.fileName)} (${sanitizeLogValue(fileKey)})`
          );
          continue;
        }
        entry.isAlive = false;
        entry.ws.ping();
      }
    }, 30_000);
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (request.url == undefined) {
      console.error("Plugin connected without url, rejecting");
      socket.destroy();
      return;
    }

    const origin = request.headers.origin;
    if (!isAllowedWsOrigin(origin, getExtraAllowedOrigins())) {
      console.error(
        `Plugin WS rejected due to disallowed Origin: ${sanitizeLogValue(origin ?? "")}`
      );
      rejectUpgrade(socket, "403 Forbidden");
      return;
    }

    let url: URL;
    try {
      url = new URL(request.url, "http://localhost");
    } catch {
      console.error("Plugin WS rejected due to malformed URL");
      rejectUpgrade(socket, "400 Bad Request");
      return;
    }
    const {
      fileKey,
      fileName = "Unknown",
      pluginVersion,
      token: queryToken,
    } = Object.fromEntries(url.searchParams);

    const headerToken =
      typeof request.headers["x-bridge-token"] === "string"
        ? request.headers["x-bridge-token"]
        : undefined;
    const token = (queryToken && queryToken.length > 0 ? queryToken : undefined) ?? headerToken;
    if (!verifyBridgeToken(token, process.env.FIGMA_BRIDGE_TOKEN)) {
      console.error("Plugin WS rejected due to missing or invalid FIGMA_BRIDGE_TOKEN");
      rejectUpgrade(socket, "403 Forbidden");
      return;
    }

    if (!fileKey) {
      console.error("Plugin connected without fileKey, rejecting");
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.handleConnection(ws, fileKey, fileName, pluginVersion);
    });
  }

  private handleConnection(
    ws: WebSocket,
    fileKey: string,
    fileName: string,
    pluginVersion?: string
  ): void {
    // Replace existing connection for the same file
    const existing = this.connections.get(fileKey);
    if (existing) {
      existing.ws.close();
    }
    this.connections.set(fileKey, {
      ws,
      fileKey,
      fileName,
      pluginVersion,
      isAlive: true,
    });
    console.error(
      `Plugin connected: ${sanitizeLogValue(fileName)} (${sanitizeLogValue(fileKey)})${pluginVersion ? ` [v${sanitizeLogValue(pluginVersion)}]` : ""}`
    );
    if (pluginVersion && pluginVersion !== VERSION) {
      console.error(
        `[VERSION MISMATCH] Plugin v${sanitizeLogValue(pluginVersion)} differs from Server v${VERSION}. Rebuild/update the Figma plugin if new tools fail.`
      );
    }

    ws.on("pong", () => {
      const entry = this.connections.get(fileKey);
      if (entry && entry.ws === ws) entry.isAlive = true;
    });

    ws.on("message", (data) => {
      try {
        const resp: BridgeResponse = JSON.parse(data.toString());
        const pending = this.pending.get(resp.requestId);
        if (pending && pending.ws === ws) {
          clearTimeout(pending.timeout);
          this.pending.delete(resp.requestId);
          pending.resolve(resp);
        }
      } catch {
        console.error("Invalid response from plugin");
      }
    });

    ws.on("close", () => {
      const current = this.connections.get(fileKey);
      if (current?.ws === ws) {
        this.connections.delete(fileKey);
        console.error(
          `Plugin disconnected: ${sanitizeLogValue(fileName)} (${sanitizeLogValue(fileKey)})`
        );
      }
      this.rejectPendingForSocket(
        ws,
        `Plugin disconnected: ${sanitizeLogValue(fileName)} (${sanitizeLogValue(fileKey)})`
      );
    });

    ws.on("error", (err) => {
      console.error("WebSocket error:", err.message);
      const current = this.connections.get(fileKey);
      if (current?.ws === ws) {
        this.connections.delete(fileKey);
      }
      this.rejectPendingForSocket(
        ws,
        `Plugin connection error (${sanitizeLogValue(fileName)}): ${err.message}`
      );
    });
  }

  private rejectPendingForSocket(ws: WebSocket, reason: string): void {
    for (const [id, p] of this.pending) {
      if (p.ws === ws) {
        clearTimeout(p.timeout);
        this.pending.delete(id);
        p.reject(new Error(reason));
      }
    }
  }

  /**
   * Resolve which connection to use.
   * - If fileKey is provided, use that specific connection.
   * - If only one file is connected and no fileKey given, use it (backward compat).
   * - If multiple files connected and no fileKey, throw with a helpful message.
   */
  private resolveConnection(fileKey?: string): WebSocket {
    if (fileKey) {
      const entry = this.connections.get(fileKey);
      if (!entry) {
        const available = this.listConnectedFiles();
        const hint =
          available.length > 0
            ? ` Connected files: ${available.map((f) => `"${f.fileName}" (fileKey: ${f.fileKey})`).join(", ")}`
            : " No files are currently connected.";
        const unsavedNote = available.some((f) => f.fileKey.startsWith("unsaved-"))
          ? ` Note: local/dev plugins and unsaved drafts cannot read Figma's URL fileKey and register under an "unsaved-*" session key; pass that session fileKey from list_files or omit fileKey when only one file is connected.`
          : "";
        throw new Error(`No plugin connected for fileKey "${fileKey}".${hint}${unsavedNote}`);
      }
      return entry.ws;
    }

    if (this.connections.size === 0) {
      throw new Error("No plugin connected. Open a Figma file and run the bridge plugin.");
    }

    if (this.connections.size === 1) {
      const entry = this.connections.values().next().value!;
      return entry.ws;
    }

    const files = this.listConnectedFiles();
    throw new Error(
      `Multiple files connected. Specify a fileKey to choose which file to query. Connected files: ${files.map((f) => `"${f.fileName}" (fileKey: ${f.fileKey})`).join(", ")}. Use the list_files tool to see all connected files.`
    );
  }

  listConnectedFiles(): ConnectedFile[] {
    return [...this.connections.values()].map((entry) => ({
      fileKey: entry.fileKey,
      fileName: entry.fileName,
      ...(entry.pluginVersion ? { pluginVersion: entry.pluginVersion } : {}),
    }));
  }

  send(
    requestType: ParamlessToolName,
    nodeIds?: string[],
    fileKey?: string
  ): Promise<BridgeResponse> {
    return this.request(requestType, nodeIds, undefined, fileKey);
  }

  sendWithParams<K extends PluginToolName>(
    requestType: K,
    nodeIds: string[] | undefined,
    params: PluginParamsMap[K],
    fileKey?: string
  ): Promise<BridgeResponse> {
    return this.request(requestType, nodeIds, params, fileKey);
  }

  private request(
    requestType: PluginToolName,
    nodeIds?: string[],
    params?: Record<string, unknown>,
    fileKey?: string
  ): Promise<BridgeResponse> {
    return new Promise((resolve, reject) => {
      let conn: WebSocket;
      try {
        conn = this.resolveConnection(fileKey);
      } catch (err) {
        reject(err);
        return;
      }

      if (conn.readyState !== WebSocket.OPEN) {
        reject(new Error("Plugin not connected"));
        return;
      }

      const requestId = this.nextId();
      const request: BridgeRequest = {
        type: requestType,
        requestId,
      };
      if (nodeIds && nodeIds.length > 0) {
        request.nodeIds = nodeIds;
      }
      if (params && Object.keys(params).length > 0) {
        request.params = params;
      }

      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("Request timed out (3 minutes)"));
      }, 180_000);

      this.pending.set(requestId, { resolve, reject, timeout, ws: conn });

      conn.send(JSON.stringify(request), (err) => {
        if (err) {
          clearTimeout(timeout);
          this.pending.delete(requestId);
          reject(err);
        }
      });
    });
  }

  private nextId(): string {
    return `req-${randomUUID()}`;
  }

  close(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    // Reject all pending requests
    for (const [id, { reject, timeout }] of this.pending) {
      clearTimeout(timeout);
      reject(new Error("Bridge closed"));
    }
    this.pending.clear();

    for (const [, entry] of this.connections) {
      entry.ws.close();
    }
    this.connections.clear();
    this.wss.close();
  }
}
