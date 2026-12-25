import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { describe, it } from "node:test";
import WebSocket from "ws";
import { Bridge, isAllowedWsOrigin, verifyBridgeToken } from "../dist/bridge.js";
import { classifyPingResponse, Election } from "../dist/election.js";
import { Follower } from "../dist/follower.js";
import { BRIDGE_SERVER_ID, Leader } from "../dist/leader.js";
import { Node } from "../dist/node.js";
import { validateRpc } from "../dist/schema.js";
import { Role } from "../dist/types.js";
import { VERSION } from "../dist/version.js";

const httpPost = (port, path, body, headers = {}) =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      }
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });

const httpGet = (port, path) =>
  new Promise((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on("error", reject);
  });

const attemptWs = (url, headers = {}) =>
  new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    ws.on("open", () => {
      settled = true;
      ws.close();
      resolve({ opened: true });
    });
    ws.on("unexpected-response", (_req, res) => {
      settled = true;
      resolve({ opened: false, status: res.statusCode });
    });
    ws.on("error", (err) => {
      if (!settled) {
        settled = true;
        resolve({ opened: false, error: err.message });
      }
    });
  });

const getEphemeralPort = () =>
  new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on("error", reject);
  });

describe("validateRpc schema checks for new and updated tools", () => {
  it("accepts all 6 new tools", () => {
    assert.equal(
      validateRpc("search_nodes", undefined, { query: "btn", types: ["FRAME"] }).error,
      null
    );
    assert.equal(validateRpc("get_annotations", ["1:2"], {}).error, null);
    assert.equal(validateRpc("navigate_to_page", undefined, { pageName: "Home" }).error, null);
    assert.equal(
      validateRpc("export_tokens", undefined, { format: "css", modeName: "Light" }).error,
      null
    );
    const swap = validateRpc("swap_component", ["1:2"], { targetComponentId: "3:4" });
    assert.equal(swap.error, null);
    assert.deepEqual(swap.request.nodeIds, ["1:2"]);
    assert.equal(swap.request.params.targetComponentId, "3:4");
    const detach = validateRpc("detach_instance", ["1:2", "5:6"], {});
    assert.equal(detach.error, null);
    assert.deepEqual(detach.request.nodeIds, ["1:2", "5:6"]);
  });

  it("rejects navigate_to_page without pageId or pageName", () => {
    assert.notEqual(validateRpc("navigate_to_page", undefined, {}).error, null);
  });

  it("accepts new optional flags on get_document, get_node, get_design_context, get_layout_tree, search_nodes", () => {
    assert.equal(validateRpc("get_document", undefined, { includeHidden: true }).error, null);
    assert.equal(
      validateRpc("get_node", ["1:2"], {
        depth: 2,
        includeHidden: true,
        compact: true,
        includeTextSegments: true,
      }).error,
      null
    );
    const batchNodes = validateRpc("get_node", ["1:2", "3:4"], { compact: true });
    assert.equal(batchNodes.error, null);
    assert.deepEqual(batchNodes.request.nodeIds, ["1:2", "3:4"]);
    assert.notEqual(validateRpc("get_node", undefined, {}).error, null);

    const ctx = validateRpc("get_design_context", ["58:12231"], {
      depth: 3,
      componentDepth: 1,
      includeHidden: true,
      compact: true,
      dedupeStyles: true,
      dedupeComponents: true,
    });
    assert.equal(ctx.error, null);
    assert.deepEqual(ctx.request.nodeIds, ["58:12231"]);
    assert.equal(ctx.request.params.componentDepth, 1);

    assert.equal(validateRpc("get_layout_tree", ["1:2"], { includeHidden: true }).error, null);
    assert.equal(
      validateRpc("search_nodes", ["1:2"], { query: "hi", matchText: false }).error,
      null
    );
  });

  it("validates get_local_components, get_fonts, reorder_nodes, and set_node_properties locked/blendMode", () => {
    const comps = validateRpc("get_local_components", undefined, {
      pageId: "22:143",
      query: "btn",
      limit: 50,
    });
    assert.equal(comps.error, null);
    assert.equal(comps.request.params.pageId, "22:143");

    const fonts = validateRpc("get_fonts", ["58:12233"], { includeHidden: true });
    assert.equal(fonts.error, null);
    assert.deepEqual(fonts.request.nodeIds, ["58:12233"]);

    const reorder = validateRpc("reorder_nodes", ["1:2", "3:4"], { order: "bringToFront" });
    assert.equal(reorder.error, null);
    assert.deepEqual(reorder.request.nodeIds, ["1:2", "3:4"]);
    assert.notEqual(validateRpc("reorder_nodes", ["1:2"], { order: "invalid" }).error, null);
    assert.notEqual(validateRpc("reorder_nodes", undefined, { order: "sendToBack" }).error, null);

    assert.equal(
      validateRpc("set_node_properties", ["1:2"], { locked: true, blendMode: "MULTIPLY" }).error,
      null
    );
    assert.notEqual(
      validateRpc("set_node_properties", ["1:2"], { blendMode: "NOT_A_MODE" }).error,
      null
    );
  });

  it("validates get_screenshot and save_screenshots scale bounds (0 < scale <= 4)", () => {
    assert.equal(validateRpc("get_screenshot", ["1:2"], { scale: 1 }).error, null);
    assert.equal(validateRpc("get_screenshot", ["1:2"], { scale: 4 }).error, null);
    assert.notEqual(validateRpc("get_screenshot", ["1:2"], { scale: 0 }).error, null);
    assert.notEqual(validateRpc("get_screenshot", ["1:2"], { scale: -1 }).error, null);
    assert.notEqual(validateRpc("get_screenshot", ["1:2"], { scale: 5 }).error, null);

    const validSave = validateRpc("save_screenshots", undefined, {
      items: [{ nodeId: "1:2", outputPath: "out.png", scale: 2 }],
      scale: 4,
    });
    assert.equal(validSave.error, null);
    assert.notEqual(
      validateRpc("save_screenshots", undefined, {
        items: [{ nodeId: "1:2", outputPath: "out.png", scale: 0 }],
      }).error,
      null
    );
    assert.notEqual(
      validateRpc("save_screenshots", undefined, {
        items: [{ nodeId: "1:2", outputPath: "out.png" }],
        scale: 5,
      }).error,
      null
    );
  });
});

describe("security helpers", () => {
  it("enforces WS origin allowlist", () => {
    assert.equal(isAllowedWsOrigin(undefined), true);
    assert.equal(isAllowedWsOrigin("null"), true);
    assert.equal(isAllowedWsOrigin("https://www.figma.com"), true);
    assert.equal(isAllowedWsOrigin("https://staging.figma.com"), true);
    assert.equal(isAllowedWsOrigin("https://evil.example"), false);
    assert.equal(isAllowedWsOrigin("http://localhost:3000"), false);
    assert.equal(isAllowedWsOrigin("http://localhost:3000", ["http://localhost:3000"]), true);
  });

  it("enforces optional timing-safe bridge token", () => {
    assert.equal(verifyBridgeToken(undefined, undefined), true);
    assert.equal(verifyBridgeToken("anything", ""), true);
    assert.equal(verifyBridgeToken("secret-123", "secret-123"), true);
    assert.equal(verifyBridgeToken("secret-124", "secret-123"), false);
    assert.equal(verifyBridgeToken("short", "secret-123"), false);
    assert.equal(verifyBridgeToken(undefined, "secret-123"), false);
  });
});

describe("Leader runtime hardening", () => {
  it("returns version on /ping, rejects evil WS Origin, enforces FIGMA_BRIDGE_TOKEN", async () => {
    const port = await getEphemeralPort();
    const prevToken = process.env.FIGMA_BRIDGE_TOKEN;
    process.env.FIGMA_BRIDGE_TOKEN = "test-secret-token";
    const leader = new Leader(port, "127.0.0.1");
    await leader.start();

    try {
      const ping = await httpGet(port, "/ping");
      assert.equal(ping.status, 200);
      assert.equal(ping.body.status, "ok");
      assert.equal(ping.body.server, BRIDGE_SERVER_ID);
      assert.equal(ping.body.version, VERSION);

      // Evil browser Origin must be rejected on /ws
      const evilWs = await attemptWs(
        `ws://127.0.0.1:${port}/ws?fileKey=abc&token=test-secret-token`,
        { Origin: "https://attacker.example" }
      );
      assert.equal(evilWs.opened, false);
      assert.equal(evilWs.status, 403);

      // Missing/bad token must be rejected on /ws
      const badTokenWs = await attemptWs(`ws://127.0.0.1:${port}/ws?fileKey=abc&token=wrong`, {
        Origin: "null",
      });
      assert.equal(badTokenWs.opened, false);
      assert.equal(badTokenWs.status, 403);

      // Valid Figma sandbox Origin + matching token connects and reports pluginVersion
      const okWs = new WebSocket(
        `ws://127.0.0.1:${port}/ws?fileKey=fk-1&fileName=Demo&pluginVersion=0.0.30&token=test-secret-token`,
        { headers: { Origin: "null" } }
      );
      await new Promise((resolve, reject) => {
        okWs.once("open", resolve);
        okWs.once("error", reject);
      });

      // /rpc rejects missing token and accepts matching token
      const rpcDenied = await httpPost(port, "/rpc", { tool: "list_files" });
      assert.equal(rpcDenied.status, 403);

      const rpcAllowed = await httpPost(
        port,
        "/rpc",
        { tool: "list_files" },
        { "x-bridge-token": "test-secret-token" }
      );
      assert.equal(rpcAllowed.status, 200);
      assert.equal(rpcAllowed.body.data.length, 1);
      assert.equal(rpcAllowed.body.data[0].pluginVersion, "0.0.30");

      // /rpc must refuse save_screenshots so callers cannot write to the leader's cwd
      const rpcSaveDenied = await httpPost(
        port,
        "/rpc",
        {
          tool: "save_screenshots",
          params: { items: [{ nodeId: "1:2", outputPath: "out.png" }] },
        },
        { "x-bridge-token": "test-secret-token" }
      );
      assert.equal(rpcSaveDenied.status, 400);
      assert.match(rpcSaveDenied.body.error ?? "", /save_screenshots must execute locally/);

      okWs.close();
    } finally {
      leader.stop();
      if (prevToken === undefined) {
        delete process.env.FIGMA_BRIDGE_TOKEN;
      } else {
        process.env.FIGMA_BRIDGE_TOKEN = prevToken;
      }
    }
  });

  it("refuses to follow an alien server on /ping and promotes after it exits", async () => {
    assert.equal(classifyPingResponse(false, null), "unreachable");
    assert.equal(classifyPingResponse(true, { status: "ok", version: "0.0.8" }), "alien");
    assert.equal(
      classifyPingResponse(true, { status: "ok", server: BRIDGE_SERVER_ID, version: VERSION }),
      "compatible"
    );

    const port = await getEphemeralPort();
    const alien = http.createServer((req, res) => {
      if (req.url === "/ping") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", version: "0.0.8" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => alien.listen(port, "127.0.0.1", resolve));

    const node = new Node(port, "127.0.0.1");
    const election = new Election(port, node);
    try {
      await election.start();
      assert.equal(node.role, Role.Unknown);
      assert.match(node.getPortConflict() ?? "", /PORT CONFLICT/);
      const sendResult = await node.send("get_metadata");
      assert.match(sendResult.error ?? "", /PORT CONFLICT/);

      await new Promise((resolve) => alien.close(resolve));
      // Simulate the next election cycle taking over once the alien process exits.
      election.stop();
      const recoveryElection = new Election(port, node);
      try {
        await recoveryElection.start();
        assert.equal(node.role, Role.Leader);
        assert.equal(node.getPortConflict(), null);
      } finally {
        recoveryElection.stop();
      }
    } finally {
      election.stop();
      node.stop();
      if (alien.listening) {
        await new Promise((resolve) => alien.close(resolve));
      }
    }
  });

  it("rejects /rpc with unmatched URL fileKey while a single unsaved-* plugin is connected and includes guidance", async () => {
    const port = await getEphemeralPort();
    const prevToken = process.env.FIGMA_BRIDGE_TOKEN;
    delete process.env.FIGMA_BRIDGE_TOKEN;
    const leader = new Leader(port, "127.0.0.1");
    await leader.start();
    let unsavedWs = null;

    try {
      unsavedWs = new WebSocket(
        `ws://127.0.0.1:${port}/ws?fileKey=unsaved-123&fileName=LocalDraft&pluginVersion=0.0.30`,
        { headers: { Origin: "null" } }
      );
      await new Promise((resolve, reject) => {
        unsavedWs.once("open", resolve);
        unsavedWs.once("error", reject);
      });

      const rpcRes = await httpPost(port, "/rpc", {
        tool: "get_metadata",
        fileKey: "abc123UrlKey",
      });
      assert.equal(rpcRes.status, 200);
      assert.equal(rpcRes.body.data, undefined);
      assert.match(rpcRes.body.error ?? "", /No plugin connected for fileKey "abc123UrlKey"/);
      assert.match(rpcRes.body.error ?? "", /fileKey: unsaved-123/);
      assert.match(
        rpcRes.body.error ?? "",
        /Note: local\/dev plugins and unsaved drafts cannot read Figma's URL fileKey and register under an "unsaved-\*" session key; pass that session fileKey from list_files or omit fileKey when only one file is connected\./
      );
    } finally {
      unsavedWs?.close();
      leader.stop();
      if (prevToken === undefined) {
        delete process.env.FIGMA_BRIDGE_TOKEN;
      } else {
        process.env.FIGMA_BRIDGE_TOKEN = prevToken;
      }
    }
  });

  it("preserves port conflict and stops routing when a followed server turns alien", async () => {
    const port = await getEphemeralPort();
    let mode = "compatible";
    let rpcHits = 0;
    const server = http.createServer((req, res) => {
      if (req.url === "/ping") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify(
            mode === "compatible"
              ? { status: "ok", server: BRIDGE_SERVER_ID, version: VERSION }
              : { status: "ok", version: "0.0.8" }
          )
        );
        return;
      }
      if (req.url === "/rpc") {
        rpcHits++;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

    const node = new Node(port, "127.0.0.1");
    const election = new Election(port, node);
    try {
      await election.start();
      election.stop();
      assert.equal(node.role, Role.Follower);

      mode = "alien";
      await election.checkAndUpdateRole();

      assert.equal(node.role, Role.Unknown);
      assert.match(node.getPortConflict() ?? "", /PORT CONFLICT/);
      const sendResult = await node.send("get_metadata");
      assert.match(sendResult.error ?? "", /PORT CONFLICT/);
      assert.equal(rpcHits, 0);
    } finally {
      election.stop();
      node.stop();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("rejects cross-socket requestId spoofing and uses UUID request IDs", async () => {
    const port = await getEphemeralPort();
    const prevToken = process.env.FIGMA_BRIDGE_TOKEN;
    delete process.env.FIGMA_BRIDGE_TOKEN;
    const leader = new Leader(port, "127.0.0.1");
    await leader.start();

    const connectPlugin = (fileKey) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/ws?fileKey=${fileKey}&fileName=${fileKey}`,
          {
            headers: { Origin: "null" },
          }
        );
        ws.once("open", () => resolve(ws));
        ws.once("error", reject);
      });

    let wsA = null;
    let wsB = null;
    try {
      [wsA, wsB] = await Promise.all([connectPlugin("file-a"), connectPlugin("file-b")]);
      const received = new Promise((resolve) => {
        wsA.once("message", (data) => resolve(JSON.parse(data.toString())));
      });

      let settled = false;
      const responsePromise = leader
        .getBridge()
        .send("get_metadata", undefined, "file-a")
        .then((resp) => {
          settled = true;
          return resp;
        });

      const req = await received;
      assert.match(req.requestId, /^req-[0-9a-f-]{36}$/);

      wsB.send(
        JSON.stringify({ type: "get_metadata", requestId: req.requestId, data: { spoofed: true } })
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(settled, false);

      wsA.send(
        JSON.stringify({ type: "get_metadata", requestId: req.requestId, data: { real: true } })
      );
      const resp = await responsePromise;
      assert.deepEqual(resp.data, { real: true });
    } finally {
      wsA?.close();
      wsB?.close();
      leader.stop();
      if (prevToken === undefined) {
        delete process.env.FIGMA_BRIDGE_TOKEN;
      } else {
        process.env.FIGMA_BRIDGE_TOKEN = prevToken;
      }
    }
  });

  it("rejects malformed upgrade URLs without crashing and falls back when ?token= is empty", async () => {
    const bridge = new Bridge();
    const written = [];
    let destroyed = false;
    bridge.handleUpgrade(
      { url: "http://[bad", headers: {} },
      {
        write(chunk) {
          written.push(chunk);
        },
        destroy() {
          destroyed = true;
        },
      },
      Buffer.alloc(0)
    );
    bridge.close();
    assert.equal(destroyed, true);
    assert.match(written.join(""), /^HTTP\/1\.1 400 Bad Request\r\n/);

    const port = await getEphemeralPort();
    const prevToken = process.env.FIGMA_BRIDGE_TOKEN;
    process.env.FIGMA_BRIDGE_TOKEN = "test-secret-token";
    const leader = new Leader(port, "127.0.0.1");
    await leader.start();

    try {
      await new Promise((resolve) => {
        const sock = net.connect(port, "127.0.0.1", () => {
          sock.write(
            "GET //[::xyz]/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
          );
        });
        sock.once("close", resolve);
        sock.once("error", resolve);
      });

      const ping = await httpGet(port, "/ping");
      assert.equal(ping.status, 200);

      const fallbackWs = await attemptWs(
        `ws://127.0.0.1:${port}/ws?fileKey=empty-tok&fileName=Fallback&token=`,
        { Origin: "null", "x-bridge-token": "test-secret-token" }
      );
      assert.equal(fallbackWs.opened, true);

      const missingHeaderWs = await attemptWs(
        `ws://127.0.0.1:${port}/ws?fileKey=empty-tok&fileName=Fallback&token=`,
        { Origin: "null" }
      );
      assert.equal(missingHeaderWs.opened, false);
      assert.equal(missingHeaderWs.status, 403);
    } finally {
      leader.stop();
      if (prevToken === undefined) {
        delete process.env.FIGMA_BRIDGE_TOKEN;
      } else {
        process.env.FIGMA_BRIDGE_TOKEN = prevToken;
      }
    }
  });

  it("decodes split multi-byte UTF-8 RPC bodies, enforces 16 MB limit, and validates request shape", async () => {
    const port = await getEphemeralPort();
    const prevToken = process.env.FIGMA_BRIDGE_TOKEN;
    delete process.env.FIGMA_BRIDGE_TOKEN;
    const leader = new Leader(port, "127.0.0.1");
    await leader.start();

    let ws = null;
    try {
      ws = new WebSocket(`ws://127.0.0.1:${port}/ws?fileKey=utf8-file&fileName=UTF8`, {
        headers: { Origin: "null" },
      });
      await new Promise((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      ws.on("message", (data) => {
        const req = JSON.parse(data.toString());
        ws.send(JSON.stringify({ type: req.type, requestId: req.requestId, data: req.params }));
      });

      const query = "中文🎨";
      const payload = Buffer.from(
        JSON.stringify({ tool: "search_nodes", params: { query } }),
        "utf8"
      );
      const emojiStart = payload.indexOf(Buffer.from("🎨", "utf8"));
      const splitIndex = emojiStart + 2;
      const utf8Res = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: "/rpc",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": payload.byteLength,
            },
          },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
              resolve({
                status: res.statusCode,
                body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
              });
            });
          }
        );
        req.on("error", reject);
        req.write(payload.subarray(0, splitIndex));
        setTimeout(() => req.end(payload.subarray(splitIndex)), 10);
      });
      assert.equal(utf8Res.status, 200);
      assert.equal(utf8Res.body.data.query, query);

      for (const badBody of [
        null,
        [],
        "str",
        { tool: "list_files", fileKey: "" },
        { tool: "list_files", fileKey: 123 },
      ]) {
        const badRes = await httpPost(port, "/rpc", badBody);
        assert.equal(badRes.status, 400);
      }

      const oversized = Buffer.alloc(16 * 1024 * 1024 + 1024, "a");
      const tooLargeRes = await new Promise((resolve, reject) => {
        let gotResponse = false;
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: "/rpc",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": oversized.byteLength,
            },
          },
          (res) => {
            gotResponse = true;
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
              resolve({
                status: res.statusCode,
                body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
              });
            });
          }
        );
        req.on("error", (err) => {
          if (!gotResponse) reject(err);
        });
        req.end(oversized);
      });
      assert.equal(tooLargeRes.status, 413);
      assert.match(tooLargeRes.body.error ?? "", /16 MB/);
    } finally {
      ws?.close();
      leader.stop();
      if (prevToken === undefined) {
        delete process.env.FIGMA_BRIDGE_TOKEN;
      } else {
        process.env.FIGMA_BRIDGE_TOKEN = prevToken;
      }
    }
  });

  it("surfaces body.error from Follower.listConnectedFiles() on 403", async () => {
    const port = await getEphemeralPort();
    const prevToken = process.env.FIGMA_BRIDGE_TOKEN;
    const server = http.createServer((_req, res) => {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden: invalid bridge token" }));
    });
    await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

    try {
      process.env.FIGMA_BRIDGE_TOKEN = "wrong-token";
      const follower = new Follower(`http://127.0.0.1:${port}`);
      await assert.rejects(() => follower.listConnectedFiles(), /Forbidden: invalid bridge token/);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      if (prevToken === undefined) {
        delete process.env.FIGMA_BRIDGE_TOKEN;
      } else {
        process.env.FIGMA_BRIDGE_TOKEN = prevToken;
      }
    }
  });
});
