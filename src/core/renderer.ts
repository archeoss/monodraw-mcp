import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  link,
  mkdir,
  open,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { encodeMonopic, type MonoJsonDocument } from "../schema/monojson.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_MONODRAW_CLI = process.env.MONODRAW_CLI_PATH || "/usr/local/bin/monodraw";

export interface RenderOptions {
  readonly unicode?: boolean;
  readonly trimWhitespace?: boolean;
  readonly format?: "text" | "json";
  readonly cliPath?: string;
}

export interface RenderResult {
  readonly output: string;
  readonly unicode: boolean;
  readonly trimWhitespace: boolean;
  readonly format: "text" | "json";
}

export async function renderDiagramFile(
  filePath: string,
  options: RenderOptions = {}
): Promise<RenderResult> {
  const cliPath = options.cliPath ?? DEFAULT_MONODRAW_CLI;
  const unicode = options.unicode ?? false;
  const trimWhitespace = options.trimWhitespace ?? true;
  const format = options.format ?? "text";

  try {
    await access(cliPath);
  } catch {
    throw new Error(
      `Monodraw CLI not found at "${cliPath}". Install Monodraw.app and its CLI tool (or set MONODRAW_CLI_PATH).`
    );
  }

  const args: string[] = [];
  if (unicode) args.push("--unicode");
  if (trimWhitespace) args.push("--trim-whitespace");
  if (format === "json") args.push("--json");
  args.push(filePath);

  try {
    const { stdout } = await execFileAsync(cliPath, args, {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15_000,
    });
    return {
      output: stdout,
      unicode,
      trimWhitespace,
      format,
    };
  } catch (err) {
    const e = err as { stderr?: string; message?: string; code?: number | string };
    const detail = (e.stderr ?? e.message ?? String(err)).trim();
    throw new Error(`Monodraw CLI failed rendering "${filePath}": ${detail}`);
  }
}

/**
 * Acquire an exclusive per-target-file advisory lockfile so concurrent create/update
 * operations on the same .monojson serialize cleanly without lost edits.
 */
export async function withFileLock<T>(
  filePath: string,
  fn: () => Promise<T>,
  timeoutMs = 15_000
): Promise<T> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const hash = createHash("sha256").update(path.basename(filePath)).digest("hex").slice(0, 12);
  const lockPath = path.join(dir, `.monodraw-mcp-lock-${hash}`);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const handle = await open(lockPath, "wx");
      await handle.writeFile(`${process.pid}:${Date.now()}\n`, "utf8");
      await handle.close();
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;
      // Clean up genuinely stale locks (>30s old)
      try {
        const st = await stat(lockPath);
        if (Date.now() - st.mtimeMs > 30_000) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock on "${filePath}".`);
      }
      await new Promise((r) => setTimeout(r, 20 + Math.floor(Math.random() * 25)));
    }
  }

  try {
    return await fn();
  } finally {
    await unlink(lockPath).catch(() => {});
  }
}

export interface AtomicWriteResult {
  readonly filePath: string;
  readonly written: boolean;
  readonly preview: string;
}

/**
 * Atomically serialize, validate with /usr/local/bin/monodraw, and (unless dryRun)
 * commit into place. When exclusive=true (create with overwrite=false), uses POSIX
 * hard-link creation so concurrent creators can never silently overwrite each other.
 */
export async function validateAndWriteMonoJson(params: {
  readonly filePath: string;
  readonly doc: MonoJsonDocument;
  readonly dryRun?: boolean;
  readonly exclusive?: boolean;
  readonly unicode?: boolean;
  readonly trimWhitespace?: boolean;
  readonly cliPath?: string;
}): Promise<AtomicWriteResult> {
  const {
    filePath,
    doc,
    dryRun = false,
    exclusive = false,
    unicode = false,
    trimWhitespace = true,
    cliPath,
  } = params;
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });

  const isMonopic = filePath.toLowerCase().endsWith(".monopic");
  const tmpExt = isMonopic ? ".monopic" : ".monojson";
  const tmpName = `.monodraw-mcp-${process.pid}-${randomBytes(6).toString("hex")}${tmpExt}`;
  const tmpPath = path.join(dir, tmpName);

  try {
    if (isMonopic) {
      await writeFile(tmpPath, encodeMonopic(doc));
    } else {
      await writeFile(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    }
    const rendered = await renderDiagramFile(tmpPath, {
      unicode,
      trimWhitespace,
      format: "text",
      cliPath,
    });
    if (dryRun) {
      await unlink(tmpPath);
      return { filePath, written: false, preview: rendered.output };
    }
    if (exclusive) {
      try {
        await link(tmpPath, filePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error(
            `Refused to overwrite existing file "${filePath}". Pass overwrite=true to replace it, or use monodraw_update_diagram to edit it.`
          );
        }
        throw err;
      }
      await unlink(tmpPath);
    } else {
      await rename(tmpPath, filePath);
    }
    return { filePath, written: true, preview: rendered.output };
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup failure if temp file was not created or already moved.
    }
    throw err;
  }
}

export async function openInMonodraw(filePath: string): Promise<void> {
  try {
    await access(filePath);
  } catch {
    throw new Error(`Diagram file not found: "${filePath}".`);
  }
  await execFileAsync("/usr/bin/open", ["-a", "Monodraw", filePath], {
    timeout: 10_000,
  });
}

const SKIP_DIRS = new Set([".git", ".jj", "node_modules", "dist", ".next", "target", "graphify-out"]);

export async function listDiagramFiles(params: {
  readonly directory: string;
  readonly recursive?: boolean;
  readonly maxResults?: number;
}): Promise<{ readonly files: string[]; readonly truncated: boolean }> {
  const root = path.resolve(params.directory);
  const recursive = params.recursive ?? true;
  const maxResults = params.maxResults ?? 100;
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 500) {
    throw new Error(`Invalid maxResults "${String(maxResults)}": expected an integer between 1 and 500.`);
  }
  const found: string[] = [];
  let truncated = false;

  async function walk(current: string): Promise<void> {
    if (found.length >= maxResults) {
      truncated = true;
      return;
    }
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= maxResults) {
        truncated = true;
        return;
      }
      if (entry.isDirectory()) {
        if (recursive && !SKIP_DIRS.has(entry.name)) {
          await walk(path.join(current, entry.name));
        }
      } else if (entry.isFile()) {
        if (entry.name.startsWith(".monodraw-mcp-")) continue;
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".monojson") || lower.endsWith(".monopic")) {
          found.push(path.join(current, entry.name));
        }
      }
    }
  }

  await walk(root);
  return { files: found, truncated };
}
