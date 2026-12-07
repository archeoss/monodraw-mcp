#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import {
  opCreateDiagram,
  opInspectDiagram,
  opListDiagrams,
  opOpenDiagram,
  opRenderDiagram,
  opUpdateDiagram,
} from "./core/operations.js";
import {
  DiagramPatchSchema,
  DiagramSpecSchema,
  type DiagramPatchInput,
  type DiagramSpecInput,
} from "./schema/spec.js";

const SERVER_NAME = "monodraw-mcp";
const SERVER_VERSION = "2.3.1";

/**
 * Compact wire schemas keep tools/list tiny (<900 B/tool, ~3.5 KB total, zero anyOf)
 * so harnesses with cumulative MCP schema budgets never drop create/update.
 * Strict full validation runs via DiagramSpecSchema / DiagramPatchSchema inside operations.ts,
 * and the full JSON Schemas are served on demand via monodraw://schema/{spec,patch}.
 */
const WireSpecSchema = z
  .looseObject({})
  .describe("Spec {direction?,containers?,nodes?,edges?,groups?}; full: monodraw://schema/spec");

const WirePatchSchema = z
  .looseObject({})
  .describe("Patch {relayout?,updateNodes?,updateEdges?,addNodes?,addEdges?,removeTargets?}; full: monodraw://schema/patch");

export function createServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerResource(
    "spec_schema",
    "monodraw://schema/spec",
    {
      title: "Monodraw DiagramSpec JSON Schema",
      description: "Full strict JSON Schema for monodraw_create_diagram spec argument",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(z.toJSONSchema(DiagramSpecSchema), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    "patch_schema",
    "monodraw://schema/patch",
    {
      title: "Monodraw DiagramPatch JSON Schema",
      description: "Full strict JSON Schema for monodraw_update_diagram patch argument",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(z.toJSONSchema(DiagramPatchSchema), null, 2),
        },
      ],
    })
  );

  server.registerTool(
    "monodraw_create_diagram",
    {
      title: "Create Monodraw Diagram",
      description: "Create a Monodraw v5 .monojson/.monopic diagram from a spec with CLI preview & lint.",
      inputSchema: z.strictObject({
        filePath: z.string().min(1).describe(".monojson/.monopic path"),
        spec: WireSpecSchema,
        overwrite: z.boolean().default(false),
        dryRun: z.boolean().default(false),
        unicode: z.boolean().default(false),
        trimWhitespace: z.boolean().default(true),
        open: z.boolean().default(false),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opCreateDiagram({
        ...args,
        spec: args.spec as DiagramSpecInput,
      });
      const header = result.dryRun
        ? `Dry-run validated (not written): ${result.filePath}`
        : `Created ${result.filePath}${result.opened ? " (opened in Monodraw)" : ""}`;
      const groupsLine = result.groupIds ? `\nGroups: ${JSON.stringify(result.groupIds)}` : "";
      const warningsLine =
        result.warnings && result.warnings.length > 0
          ? `\nWarnings:\n${result.warnings.map((w) => `- [${w.code}] ${w.message}`).join("\n")}`
          : "";
      const text = `${header}\n\n\`\`\`text\n${result.preview.trimEnd()}\n\`\`\`\n\nNodes: ${JSON.stringify(result.nodeIds)}${groupsLine}${warningsLine}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "monodraw_inspect_diagram",
    {
      title: "Inspect Monodraw Diagram",
      description:
        "Inspect a .monojson/.monopic (v5) diagram: groups, containers, shapes, edges, lint warnings, and optional preview.",
      inputSchema: z.strictObject({
        filePath: z.string().min(1).describe(".monojson/.monopic path"),
        includePreview: z.boolean().default(false),
        unicode: z.boolean().default(false),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opInspectDiagram(args);
      const parts: string[] = [JSON.stringify(result.summary ?? { note: result.note }, null, 2)];
      if (result.warnings && result.warnings.length > 0) {
        parts.push(
          `\nWarnings:\n${result.warnings.map((w) => `- [${w.code}] ${w.message}`).join("\n")}`
        );
      }
      if (result.preview !== undefined) {
        parts.push(`\nPreview:\n\`\`\`text\n${result.preview.trimEnd()}\n\`\`\``);
      }
      return {
        content: [{ type: "text", text: parts.join("\n") }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "monodraw_update_diagram",
    {
      title: "Update Monodraw Diagram",
      description:
        "Patch a .monojson/.monopic diagram conservatively (relayout=false default) with CLI preview & lint.",
      inputSchema: z.strictObject({
        filePath: z.string().min(1).describe(".monojson/.monopic path"),
        patch: WirePatchSchema,
        dryRun: z.boolean().default(false),
        unicode: z.boolean().default(false),
        trimWhitespace: z.boolean().default(true),
        open: z.boolean().default(false),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opUpdateDiagram({
        ...args,
        patch: args.patch as DiagramPatchInput,
      });
      const header = result.dryRun
        ? `Dry-run validated patch (not written): ${result.filePath}`
        : `Updated ${result.filePath}${result.opened ? " (opened in Monodraw)" : ""}`;
      const warningsLine =
        result.warnings && result.warnings.length > 0
          ? `\nWarnings:\n${result.warnings.map((w) => `- [${w.code}] ${w.message}`).join("\n")}`
          : "";
      const text = `${header}\nChanges: ${JSON.stringify(result.changes)}${warningsLine}\n\n\`\`\`text\n${result.preview.trimEnd()}\n\`\`\``;
      return {
        content: [{ type: "text", text }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "monodraw_render_diagram",
    {
      title: "Render Monodraw Diagram",
      description: "Render a .monojson/.monopic diagram via /usr/local/bin/monodraw to text or JSON.",
      inputSchema: z.strictObject({
        filePath: z.string().min(1).describe(".monojson/.monopic path"),
        unicode: z.boolean().default(false),
        trimWhitespace: z.boolean().default(true),
        format: z.enum(["text", "json"]).default("text"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opRenderDiagram(args);
      return {
        content: [{ type: "text", text: result.output }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "monodraw_open_diagram",
    {
      title: "Open in Monodraw.app",
      description: "Open a .monojson/.monopic diagram in macOS Monodraw.app.",
      inputSchema: z.strictObject({
        filePath: z.string().min(1).describe("Existing .monojson or .monopic path"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opOpenDiagram(args);
      return {
        content: [{ type: "text", text: `Opened ${result.filePath} in Monodraw.app` }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "monodraw_list_diagrams",
    {
      title: "List Monodraw Diagrams",
      description: "Find .monojson and .monopic files in a directory.",
      inputSchema: z.strictObject({
        directory: z.string().default(".").describe("Directory to search"),
        recursive: z.boolean().default(true).describe("Search recursively"),
        maxResults: z.number().int().min(1).max(500).default(100).describe("Max results (1-500)"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opListDiagrams(args);
      const text =
        result.files.length === 0
          ? `No .monojson or .monopic files found under ${result.directory}.`
          : `Found ${result.count} diagram(s)${result.truncated ? " (truncated)" : ""}:\n${result.files.join("\n")}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  return server;
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  serveStdio(createServer);
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}
