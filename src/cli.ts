#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import {
  opCreateDiagram,
  opInspectDiagram,
  opListDiagrams,
  opOpenDiagram,
  opRenderDiagram,
  opUpdateDiagram,
} from "./core/operations.js";
import type { DiagramPatch, DiagramSpec } from "./schema/spec.js";

function usage(): string {
  return [
    "Usage: monodraw-cli <command> [args]",
    "",
    "Commands:",
    "  create <file.monojson|file.monopic> --spec <spec.json|-> [--overwrite] [--dry-run] [--unicode] [--open]",
    "  inspect <file.monojson|file.monopic> [--preview] [--unicode]",
    "  update <file.monojson|file.monopic> --patch <patch.json|-> [--dry-run] [--unicode] [--open]",
    "  render <file.monojson|file.monopic> [--unicode] [--no-trim] [--json]",
    "  open <file.monojson|file.monopic>",
    "  list [directory] [--no-recursive] [--max N]",
  ].join("\n");
}

async function readJsonArg(source: string): Promise<unknown> {
  if (source === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  return JSON.parse(await readFile(source, "utf8"));
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === "-h" || cmd === "--help") {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  switch (cmd) {
    case "create": {
      const filePath = rest[0];
      const specSrc = getFlagValue(rest, "--spec");
      if (!filePath || !specSrc) {
        throw new Error("create requires <file.monojson|file.monopic> and --spec <spec.json|->.");
      }
      const spec = (await readJsonArg(specSrc)) as DiagramSpec;
      const res = await opCreateDiagram({
        filePath,
        spec,
        overwrite: rest.includes("--overwrite"),
        dryRun: rest.includes("--dry-run"),
        unicode: rest.includes("--unicode"),
        open: rest.includes("--open"),
      });
      process.stdout.write(res.preview);
      break;
    }

    case "inspect": {
      const filePath = rest[0];
      if (!filePath) throw new Error("inspect requires <file.monojson|file.monopic>.");
      const res = await opInspectDiagram({
        filePath,
        includePreview: rest.includes("--preview"),
        unicode: rest.includes("--unicode"),
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      break;
    }

    case "update": {
      const filePath = rest[0];
      const patchSrc = getFlagValue(rest, "--patch");
      if (!filePath || !patchSrc) {
        throw new Error("update requires <file.monojson|file.monopic> and --patch <patch.json|->.");
      }
      const patch = (await readJsonArg(patchSrc)) as DiagramPatch;
      const res = await opUpdateDiagram({
        filePath,
        patch,
        dryRun: rest.includes("--dry-run"),
        unicode: rest.includes("--unicode"),
        open: rest.includes("--open"),
      });
      process.stdout.write(res.preview);
      break;
    }

    case "render": {
      const filePath = rest[0];
      if (!filePath) throw new Error("render requires <file.monojson|file.monopic>.");
      const res = await opRenderDiagram({
        filePath,
        unicode: rest.includes("--unicode"),
        trimWhitespace: !rest.includes("--no-trim"),
        format: rest.includes("--json") ? "json" : "text",
      });
      process.stdout.write(res.output);
      break;
    }

    case "open": {
      const filePath = rest[0];
      if (!filePath) throw new Error("open requires <file.monojson|file.monopic>.");
      await opOpenDiagram({ filePath });
      process.stdout.write(`Opened ${filePath}\n`);
      break;
    }

    case "list": {
      const directory = rest[0] && !rest[0].startsWith("--") ? rest[0] : ".";
      const maxStr = getFlagValue(rest, "--max");
      let maxResults = 100;
      if (maxStr !== undefined) {
        if (!/^\d+$/.test(maxStr)) {
          throw new Error(`Invalid --max value "${maxStr}": expected an integer between 1 and 500.`);
        }
        maxResults = Number(maxStr);
      }
      const res = await opListDiagrams({
        directory,
        recursive: !rest.includes("--no-recursive"),
        maxResults,
      });
      process.stdout.write(`${res.files.join("\n")}${res.files.length ? "\n" : ""}`);
      break;
    }

    default:
      throw new Error(`Unknown command "${cmd}".\n\n${usage()}`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
