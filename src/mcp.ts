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
import { DiagramPatchSchema, DiagramSpecSchema } from "./schema/spec.js";

const SERVER_NAME = "monodraw-mcp";
const SERVER_VERSION = "2.2.0";

export function createServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    "monodraw_create_diagram",
    {
      title: "Create Monodraw Diagram",
      description:
        "Create a native Monodraw v5 .monojson or .monopic diagram from a semantic spec: nested containers (auto-wrapping explicit or auto-laid-out children), sectioned ER/UML entity boxes, boxes, diamonds, ellipses, triangles, FIGlet banners, floating labels, native groups, border/line styles & dashes, custom border/head glyphs, hex colors, drop shadows, backgrounds, rich arrowheads & ER crow's-foot notation, parallel bidirectional pairs, and live type_id: 24 T-junctions. Validates atomically via /usr/local/bin/monodraw, runs layout lint checks (overlap/clipping/bounds warnings), and returns the rendered ASCII/Unicode preview inline. Refuses to overwrite existing files unless overwrite=true. Stays headless unless open=true.",
      inputSchema: z.strictObject({
        filePath: z
          .string()
          .min(1)
          .describe("Target .monojson or .monopic file path (absolute or cwd-relative)"),
        spec: DiagramSpecSchema.describe("High-level diagram structure"),
        overwrite: z
          .boolean()
          .default(false)
          .describe("Allow replacing an existing diagram file"),
        dryRun: z
          .boolean()
          .default(false)
          .describe("Validate and return rendered preview without writing to disk"),
        unicode: z
          .boolean()
          .default(false)
          .describe("Render preview with Unicode box-drawing chars instead of ASCII"),
        trimWhitespace: z
          .boolean()
          .default(true)
          .describe("Trim trailing whitespace in the rendered preview"),
        open: z
          .boolean()
          .default(false)
          .describe("Open the written file in Monodraw.app after creation"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opCreateDiagram(args);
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
        "Inspect an existing .monojson or .monopic (v5) diagram and return its groups, containers, shapes (boxes, diamonds, ellipses, triangles, banners, labels with object_id, styles, bounds), edges (heads, ER notation, styles, dashes, T-junctions), unknown preserved object count, and optional rendered preview. Use the returned object_id or unique name as targets in monodraw_update_diagram.",
      inputSchema: z.strictObject({
        filePath: z
          .string()
          .min(1)
          .describe("Path to an existing .monojson or .monopic file"),
        includePreview: z
          .boolean()
          .default(false)
          .describe("Also run /usr/local/bin/monodraw and include rendered text preview"),
        unicode: z
          .boolean()
          .default(false)
          .describe("Use Unicode box-drawing characters when includePreview=true"),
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
        "Patch an existing .monojson or .monopic (v5) diagram conservatively (relayout=false by default preserves manual positions and unknown Monodraw objects verbatim). Supports updating text, geometry, borders, dashes, custom glyphs, hex colors, shadows, backgrounds, FIGlet fonts, arrowheads, ER notation, line styles/types, and adding/removing shapes, groups (removing a group also removes its member shapes and their orphaned edges), and live T-junction edges. Validates atomically via /usr/local/bin/monodraw before replacing the file and returns the updated preview inline.",
      inputSchema: z.strictObject({
        filePath: z
          .string()
          .min(1)
          .describe("Path to an existing .monojson or .monopic file"),
        patch: DiagramPatchSchema.describe("Conservative or relayout patch operations"),
        dryRun: z
          .boolean()
          .default(false)
          .describe("Validate and preview the patched diagram without modifying disk"),
        unicode: z
          .boolean()
          .default(false)
          .describe("Render preview with Unicode box-drawing chars"),
        trimWhitespace: z
          .boolean()
          .default(true)
          .describe("Trim trailing whitespace in the rendered preview"),
        open: z
          .boolean()
          .default(false)
          .describe("Open the updated file in Monodraw.app after writing"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await opUpdateDiagram(args);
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
      description:
        "Render an existing .monojson or .monopic diagram via /usr/local/bin/monodraw to plain ASCII, Unicode box-drawing text, or Monodraw JSON output.",
      inputSchema: z.strictObject({
        filePath: z
          .string()
          .min(1)
          .describe("Path to an existing .monojson or .monopic file"),
        unicode: z
          .boolean()
          .default(false)
          .describe("Use Unicode box-drawing characters (-u)"),
        trimWhitespace: z
          .boolean()
          .default(true)
          .describe("Trim trailing whitespace from every line (-w)"),
        format: z
          .enum(["text", "json"])
          .default("text")
          .describe("'text' for plain diagram text, 'json' for Monodraw CLI --json output"),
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
      description:
        "Open an existing .monojson or .monopic diagram in the macOS Monodraw desktop app for visual inspection or manual polishing.",
      inputSchema: z.strictObject({
        filePath: z
          .string()
          .min(1)
          .describe("Path to an existing .monojson or .monopic file"),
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
      description:
        "Find .monojson and .monopic diagram files in a directory (skips .git, .jj, node_modules, dist, graphify-out).",
      inputSchema: z.strictObject({
        directory: z
          .string()
          .default(".")
          .describe("Directory to search (absolute or cwd-relative)"),
        recursive: z
          .boolean()
          .default(true)
          .describe("Search subdirectories recursively"),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(500)
          .default(100)
          .describe("Maximum number of diagram paths to return"),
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
