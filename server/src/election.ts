import { BRIDGE_SERVER_ID } from "./leader.js";
import type { Node } from "./node.js";
import { Role } from "./types.js";
import { VERSION } from "./version.js";

export type PingResult = "compatible" | "alien" | "unreachable";

export function classifyPingResponse(ok: boolean, body: unknown): PingResult {
  if (!ok) return "unreachable";
  if (
    typeof body === "object" &&
    body !== null &&
    "server" in body &&
    (body as { server?: unknown }).server === BRIDGE_SERVER_ID
  ) {
    return "compatible";
  }
  return "alien";
}

/**
 * Election handles leader detection and role transitions.
 *
 * On start it becomes a follower if a compatible leader already answers.
 * Otherwise it attempts to become leader (by binding the port).
 * If another service occupies the port, it records a port conflict instead of
 * silently forwarding requests to an incompatible server.
 * A periodic ticker monitors the leader and triggers takeover if it dies.
 */
export class Election {
  private interval: ReturnType<typeof setInterval> | null = null;
  private leaderUrl: string;
  private warnedLeaderVersion = false;
  private warnedAlienServer = false;

  constructor(
    private port: number,
    private node: Node
  ) {
    this.leaderUrl = `http://localhost:${port}`;
  }

  async start(): Promise<void> {
    // Determine initial role
    await this.determineRole();

    // Continuous monitoring with random jitter (3-5 s)
    const jitter = 3_000 + Math.random() * 2_000;
    this.interval = setInterval(() => {
      this.checkAndUpdateRole().catch((err) => {
        console.error("Election check error:", err);
      });
    }, jitter);
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private async checkAndUpdateRole(): Promise<void> {
    switch (this.node.role) {
      case Role.Follower: {
        const ping = await this.pingLeader();
        if (ping === "unreachable") {
          this.warnedLeaderVersion = false;
          console.error("Leader not responding, attempting takeover...");
          try {
            await this.node.becomeLeader();
          } catch (err) {
            console.error("Failed to become leader:", err);
          }
        } else if (ping === "alien") {
          this.warnedLeaderVersion = false;
          // Read the conflict recorded by pingLeader() before stop() clears it.
          const msg = this.node.getPortConflict();
          // Stop routing to an incompatible process while waiting for it to exit.
          this.node.stop();
          if (msg) {
            this.node.setPortConflict(msg);
          }
        }
        break;
      }
      case Role.Leader:
        // Nothing to do — we are the leader
        break;
      case Role.Unknown:
        await this.determineRole();
        break;
    }
  }

  private async determineRole(): Promise<void> {
    // Ping before binding: on macOS a leader bound to a different address
    // (e.g. an older version on all interfaces) does not make our bind fail.
    const initialPing = await this.pingLeader();
    if (initialPing === "compatible") {
      this.node.becomeFollower();
      return;
    }
    if (initialPing === "alien") {
      return;
    }

    try {
      await this.node.becomeLeader();
      this.warnedLeaderVersion = false;
      return;
    } catch {
      // Port likely in use — check if there's a valid leader or alien service
    }

    const retryPing = await this.pingLeader();
    if (retryPing === "compatible") {
      this.node.becomeFollower();
    } else if (retryPing === "unreachable") {
      this.node.setPortConflict(null);
    }
    // If "alien", pingLeader recorded the conflict and we stay Unknown.
    // If "unreachable", next tick will retry.
  }

  private async pingLeader(): Promise<PingResult> {
    try {
      const response = await fetch(`${this.leaderUrl}/ping`, {
        signal: AbortSignal.timeout(2_000),
      });
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      const result = classifyPingResponse(response.ok, body);
      if (result === "compatible") {
        this.warnedAlienServer = false;
        const version =
          typeof body === "object" && body !== null && "version" in body
            ? (body as { version?: unknown }).version
            : undefined;
        if (version === VERSION) {
          this.warnedLeaderVersion = false;
        } else if (typeof version === "string" && !this.warnedLeaderVersion) {
          this.warnedLeaderVersion = true;
          console.error(
            `[VERSION MISMATCH] Follower v${VERSION} connected to Leader v${version}. Restart older MCP processes to align versions.`
          );
        }
        return "compatible";
      }
      if (result === "alien") {
        this.warnedLeaderVersion = false;
        const summary = body === null ? "non-JSON response" : JSON.stringify(body);
        const msg =
          `[PORT CONFLICT] Port ${this.port} is occupied by an incompatible server ` +
          `(expected server="${BRIDGE_SERVER_ID}", got ${summary}). ` +
          `Stop the conflicting process (e.g. figma-mcp-go) or set FIGMA_BRIDGE_PORT.`;
        this.node.setPortConflict(msg);
        if (!this.warnedAlienServer) {
          this.warnedAlienServer = true;
          console.error(msg);
        }
        return "alien";
      }
      this.warnedLeaderVersion = false;
      return "unreachable";
    } catch {
      this.warnedLeaderVersion = false;
      return "unreachable";
    }
  }
}
