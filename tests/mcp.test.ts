import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DIST_MCP = path.resolve(import.meta.dir, "../dist/mcp.js");
const DIST_CLI = path.resolve(import.meta.dir, "../dist/cli.js");
const BUN_BIN = process.execPath;

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function runMcpSession(
  requests: Array<Record<string, unknown>>
): Promise<Array<Record<string, unknown>>> {
  const proc = spawn(BUN_BIN, [DIST_MCP], { stdio: ["pipe", "pipe", "pipe"] });
  const responses: Array<Record<string, unknown>> = [];
  let buffer = "";
  let stderr = "";
  const waiters: Array<(msg: Record<string, unknown>) => void> = [];

  proc.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  proc.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.length > 0) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) waiter(msg);
      }
      nl = buffer.indexOf("\n");
    }
  });

  const nextResponse = (): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`MCP request timed out. stderr=${stderr}`));
      }, 15_000);
      waiters.push((msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });

  try {
    for (const req of requests) {
      const hasId = "id" in req;
      const wait = hasId ? nextResponse() : undefined;
      proc.stdin.write(`${JSON.stringify(req)}\n`);
      if (wait) {
        responses.push(await wait);
      }
    }
    return responses;
  } finally {
    proc.kill();
  }
}

describe("monodraw-mcp stdio protocol & CLI", () => {
  test("serves all 6 tools and runs create -> inspect -> update -> render -> list over stdio JSON-RPC", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "monodraw-mcp-stdio-"));
    tempDirs.push(dir);
    const diagramPath = path.join(dir, "flow.monojson");

    const responses = await runMcpSession([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "monodraw_create_diagram",
          arguments: {
            filePath: diagramPath,
            spec: {
              direction: "LR",
              nodes: [
                { id: "src", text: "Client" },
                { id: "dst", text: "Server" },
              ],
              edges: [{ from: "src", to: "dst", label: "HTTP" }],
            },
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "monodraw_inspect_diagram",
          arguments: { filePath: diagramPath, includePreview: true },
        },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "monodraw_update_diagram",
          arguments: {
            filePath: diagramPath,
            patch: {
              updateNodes: [{ target: "dst", text: "Backend API" }],
            },
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "monodraw_render_diagram",
          arguments: { filePath: diagramPath, unicode: true },
        },
      },
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "monodraw_list_diagrams",
          arguments: { directory: dir },
        },
      },
    ]);

    const init = responses[0]?.result as { serverInfo?: { name?: string; version?: string } };
    expect(init?.serverInfo?.name).toBe("monodraw-mcp");
    expect(init?.serverInfo?.version).toBe("2.3.2");

    const toolsRes = responses[1]?.result as { tools: Array<Record<string, unknown> & { name: string }> };
    expect(toolsRes.tools.map((t) => t.name).sort()).toEqual([
      "monodraw_create_diagram",
      "monodraw_inspect_diagram",
      "monodraw_list_diagrams",
      "monodraw_open_diagram",
      "monodraw_render_diagram",
      "monodraw_update_diagram",
    ]);

    // Regression: keep every tool's wire schema compact (<= 950 B, zero anyOf/oneOf) so harnesses
    // with cumulative MCP tool-schema budgets never drop create/update.
    let totalWireBytes = 0;
    for (const tool of toolsRes.tools) {
      const serialized = JSON.stringify(tool);
      const bytes = Buffer.byteLength(serialized, "utf8");
      totalWireBytes += bytes;
      expect(bytes).toBeLessThanOrEqual(950);
      expect(serialized).not.toContain('"anyOf"');
      expect(serialized).not.toContain('"oneOf"');
    }
    expect(totalWireBytes).toBeLessThanOrEqual(4500);

    const createText = ((responses[2]?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
    expect(createText).toContain("Client");
    expect(createText).toContain("Server");
    expect(createText).toContain("HTTP");

    const inspectText = ((responses[3]?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
    expect(inspectText).toContain('"src"');
    expect(inspectText).toContain('"dst"');

    const updateText = ((responses[4]?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
    expect(updateText).toContain("Backend API");

    const renderText = ((responses[5]?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
    expect(renderText).toContain("┌");
    expect(renderText).toContain("Backend API");

    const listText = ((responses[6]?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "";
    expect(listText).toContain(diagramPath);
  });

  test("standalone CLI renders diagram and rejects invalid --max values", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "monodraw-cli-"));
    tempDirs.push(dir);
    const samplePath = path.join(dir, "cli-sample.monojson");
    const specPath = path.join(dir, "spec.json");
    await Bun.write(
      specPath,
      JSON.stringify({
        direction: "LR",
        nodes: [
          { id: "x", text: "CLI Box A" },
          { id: "y", text: "CLI Box B" },
        ],
        edges: [{ from: "x", to: "y" }],
      })
    );

    const created = Bun.spawnSync([BUN_BIN, DIST_CLI, "create", samplePath, "--spec", specPath]);
    expect(created.exitCode).toBe(0);
    expect(created.stdout.toString()).toContain("CLI Box A");

    const rendered = Bun.spawnSync([BUN_BIN, DIST_CLI, "render", samplePath]);
    expect(rendered.exitCode).toBe(0);
    expect(rendered.stdout.toString()).toContain("CLI Box B");

    const badMax = Bun.spawnSync([BUN_BIN, DIST_CLI, "list", dir, "--max", "oops"]);
    expect(badMax.exitCode).not.toBe(0);
    expect(badMax.stderr.toString()).toContain("Invalid --max");
  });

  test("serves stdio when launched via Node through a symlinked bin alias", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "monodraw-bin-alias-"));
    tempDirs.push(dir);
    const aliasPath = path.join(dir, "monodraw-mcp");
    await chmod(DIST_MCP, 0o755);
    await symlink(DIST_MCP, aliasPath);

    const proc = spawn("node", [aliasPath], { stdio: ["pipe", "pipe", "pipe"] });
    const resp = await new Promise<Record<string, unknown>>((resolve, reject) => {
      let buf = "";
      let err = "";
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error(`Node symlinked bin alias timed out. stderr=${err}`));
      }, 10_000);
      proc.stderr.on("data", (c: Buffer) => {
        err += c.toString("utf8");
      });
      proc.stdout.on("data", (c: Buffer) => {
        buf += c.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          clearTimeout(timer);
          proc.kill();
          resolve(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>);
        }
      });
      proc.on("exit", (code) => {
        if (!buf.includes("\n")) {
          clearTimeout(timer);
          reject(new Error(`Node symlinked bin exited early with code ${code}. stderr=${err}`));
        }
      });
      proc.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "node-alias-test", version: "1.0" },
          },
        })}\n`
      );
    });

    const serverInfo = (resp.result as { serverInfo?: { name?: string } })?.serverInfo;
    expect(serverInfo?.name).toBe("monodraw-mcp");
  });

  test("serves full JSON Schemas via MCP resources and enforces strict validation on compact wire schemas", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "monodraw-mcp-res-"));
    tempDirs.push(dir);
    const outPath = path.join(dir, "strict.monojson");

    const responses = await runMcpSession([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "resources/list", params: {} },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri: "monodraw://schema/spec" },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "resources/read",
        params: { uri: "monodraw://schema/patch" },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "monodraw_create_diagram",
          arguments: {
            filePath: outPath,
            spec: {
              direction: "LR",
              bogusUnknownField: 123,
              nodes: [{ id: "a", text: "A" }],
            },
          },
        },
      },
    ]);

    const resList = responses[1]?.result as { resources: Array<{ uri: string }> };
    expect(resList.resources.map((r) => r.uri).sort()).toEqual([
      "monodraw://schema/patch",
      "monodraw://schema/spec",
    ]);

    const specSchemaText =
      (responses[2]?.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? "";
    expect(specSchemaText).toContain("er-zero-or-many");
    expect(specSchemaText).toContain("borderChars");

    const patchSchemaText =
      (responses[3]?.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? "";
    expect(patchSchemaText).toContain("updateNodes");
    expect(patchSchemaText).toContain("removeTargets");

    // Compact wire schema still enforces strict DiagramSpecSchema validation inside opCreateDiagram
    const invalidCall = responses[4]?.result as { isError?: boolean; content?: Array<{ text: string }> };
    expect(invalidCall?.isError).toBe(true);
    expect(invalidCall?.content?.[0]?.text).toContain("bogusUnknownField");
  });
});
