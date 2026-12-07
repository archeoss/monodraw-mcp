import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { tryDecodeMonopicJson } from "../schema/monojson.js";
import { lintDiagram, type DiagramWarning } from "./lint.js";
import { applyDiagramPatch, createMonoJsonFromSpec, type PatchSummary } from "./patcher.js";
import { parseDocument, summarizeDocument, type DiagramSummary } from "./parser.js";
import {
  listDiagramFiles,
  openInMonodraw,
  renderDiagramFile,
  validateAndWriteMonoJson,
  withFileLock,
} from "./renderer.js";
import {
  DiagramPatchSchema,
  DiagramSpecSchema,
  resolveAndValidatePath,
  type DiagramPatchInput,
  type DiagramSpecInput,
} from "../schema/spec.js";

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export interface CreateDiagramOutput {
  readonly filePath: string;
  readonly written: boolean;
  readonly dryRun: boolean;
  readonly opened: boolean;
  readonly nodeIds: Readonly<Record<string, string>>;
  readonly groupIds?: Readonly<Record<string, string>>;
  readonly lineIds: readonly string[];
  readonly preview: string;
  readonly warnings?: readonly DiagramWarning[];
}

export async function opCreateDiagram(params: {
  readonly filePath: string;
  readonly spec: DiagramSpecInput;
  readonly overwrite?: boolean;
  readonly dryRun?: boolean;
  readonly unicode?: boolean;
  readonly trimWhitespace?: boolean;
  readonly open?: boolean;
  readonly cliPath?: string;
}): Promise<CreateDiagramOutput> {
  const resolved = resolveAndValidatePath(params.filePath, [".monojson", ".monopic"]);
  const overwrite = params.overwrite ?? false;
  const dryRun = params.dryRun ?? false;
  const parsedSpec = DiagramSpecSchema.parse(params.spec);

  const built = createMonoJsonFromSpec(parsedSpec);
  const runWrite = () =>
    validateAndWriteMonoJson({
      filePath: resolved,
      doc: built.doc,
      dryRun,
      exclusive: !overwrite,
      unicode: params.unicode ?? false,
      trimWhitespace: params.trimWhitespace ?? true,
      cliPath: params.cliPath,
    });

  const result = dryRun ? await runWrite() : await withFileLock(resolved, runWrite);

  let opened = false;
  if (params.open && result.written) {
    await openInMonodraw(resolved);
    opened = true;
  }

  const warnings = lintDiagram(parseDocument(built.doc), {
    preview: result.preview,
    checkAscii: parsedSpec.asciiHeads === true && !(params.unicode ?? false),
  });

  return {
    filePath: resolved,
    written: result.written,
    dryRun,
    opened,
    nodeIds: built.nodeIds,
    ...(Object.keys(built.groupIds).length > 0 ? { groupIds: built.groupIds } : {}),
    lineIds: built.lineIds,
    preview: result.preview,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export interface InspectDiagramOutput {
  readonly filePath: string;
  readonly format: "monojson" | "monopic";
  readonly summary?: DiagramSummary;
  readonly preview?: string;
  readonly warnings?: readonly DiagramWarning[];
  readonly note?: string;
}

export async function opInspectDiagram(params: {
  readonly filePath: string;
  readonly includePreview?: boolean;
  readonly unicode?: boolean;
  readonly cliPath?: string;
}): Promise<InspectDiagramOutput> {
  const resolved = resolveAndValidatePath(params.filePath, [".monojson", ".monopic"]);
  if (!(await fileExists(resolved))) {
    throw new Error(`Diagram file not found: "${resolved}".`);
  }

  const ext = path.extname(resolved).toLowerCase();
  if (ext === ".monopic") {
    const rawBuf = await readFile(resolved);
    const decoded = tryDecodeMonopicJson(rawBuf);
    let summary: DiagramSummary | undefined;
    let parsedMonopic: ReturnType<typeof parseDocument> | undefined;
    let note: string | undefined;
    if (decoded !== undefined) {
      try {
        parsedMonopic = parseDocument(decoded);
        summary = summarizeDocument(parsedMonopic);
        note =
          "Decoded from native compressed .monopic (v5); can be patched directly with monodraw_update_diagram.";
      } catch (err) {
        note = `Could not semantically parse .monopic payload (${(err as Error).message}); returning CLI preview only.`;
      }
    } else {
      note =
        "Binary .monopic payload could not be decoded; export as .monojson in Monodraw.app for structured editing.";
    }

    let preview: string | undefined;
    if (params.includePreview || !summary) {
      const rendered = await renderDiagramFile(resolved, {
        unicode: params.unicode ?? false,
        trimWhitespace: true,
        format: "text",
        cliPath: params.cliPath,
      });
      preview = rendered.output;
    }

    const warnings = parsedMonopic ? lintDiagram(parsedMonopic, { preview }) : [];

    return {
      filePath: resolved,
      format: "monopic",
      ...(summary ? { summary } : {}),
      ...(preview !== undefined ? { preview } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(note ? { note } : {}),
    };
  }

  const rawText = await readFile(resolved, "utf8");
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON in "${resolved}": ${(err as Error).message}`);
  }

  const parsed = parseDocument(rawJson);
  const summary = summarizeDocument(parsed);

  let preview: string | undefined;
  if (params.includePreview) {
    const rendered = await renderDiagramFile(resolved, {
      unicode: params.unicode ?? false,
      trimWhitespace: true,
      format: "text",
      cliPath: params.cliPath,
    });
    preview = rendered.output;
  }

  const warnings = lintDiagram(parsed, { preview });

  return {
    filePath: resolved,
    format: "monojson",
    summary,
    ...(preview !== undefined ? { preview } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export interface UpdateDiagramOutput {
  readonly filePath: string;
  readonly written: boolean;
  readonly dryRun: boolean;
  readonly opened: boolean;
  readonly changes: PatchSummary;
  readonly preview: string;
  readonly warnings?: readonly DiagramWarning[];
}

export async function opUpdateDiagram(params: {
  readonly filePath: string;
  readonly patch: DiagramPatchInput;
  readonly dryRun?: boolean;
  readonly unicode?: boolean;
  readonly trimWhitespace?: boolean;
  readonly open?: boolean;
  readonly cliPath?: string;
}): Promise<UpdateDiagramOutput> {
  const resolved = resolveAndValidatePath(params.filePath, [".monojson", ".monopic"]);
  const parsedPatch = DiagramPatchSchema.parse(params.patch);
  const dryRun = params.dryRun ?? false;

  const executeUpdate = async () => {
    if (!(await fileExists(resolved))) {
      throw new Error(
        `Diagram file not found: "${resolved}". Use monodraw_create_diagram to create a new .monojson or .monopic file.`
      );
    }

    const ext = path.extname(resolved).toLowerCase();
    let rawJson: unknown;
    if (ext === ".monopic") {
      const rawBuf = await readFile(resolved);
      rawJson = tryDecodeMonopicJson(rawBuf);
      if (rawJson === undefined) {
        throw new Error(
          `Could not decode .monopic payload in "${resolved}": expected native v5 .monopic (header + gzipped JSON).`
        );
      }
    } else {
      const rawText = await readFile(resolved, "utf8");
      try {
        rawJson = JSON.parse(rawText);
      } catch (err) {
        throw new Error(`Invalid JSON in "${resolved}": ${(err as Error).message}`);
      }
    }

    const patched = applyDiagramPatch(rawJson, parsedPatch);
    const result = await validateAndWriteMonoJson({
      filePath: resolved,
      doc: patched.doc,
      dryRun,
      unicode: params.unicode ?? false,
      trimWhitespace: params.trimWhitespace ?? true,
      cliPath: params.cliPath,
    });
    return { patched, result };
  };

  const { patched, result } = dryRun
    ? await executeUpdate()
    : await withFileLock(resolved, executeUpdate);

  let opened = false;
  if (params.open && result.written) {
    await openInMonodraw(resolved);
    opened = true;
  }

  const warnings = lintDiagram(parseDocument(patched.doc), {
    preview: result.preview,
    checkAscii: parsedPatch.asciiHeads === true && !(params.unicode ?? false),
  });

  return {
    filePath: resolved,
    written: result.written,
    dryRun,
    opened,
    changes: patched.summary,
    preview: result.preview,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export async function opRenderDiagram(params: {
  readonly filePath: string;
  readonly unicode?: boolean;
  readonly trimWhitespace?: boolean;
  readonly format?: "text" | "json";
  readonly cliPath?: string;
}) {
  const resolved = resolveAndValidatePath(params.filePath, [".monojson", ".monopic"]);
  if (!(await fileExists(resolved))) {
    throw new Error(`Diagram file not found: "${resolved}".`);
  }
  const res = await renderDiagramFile(resolved, {
    unicode: params.unicode ?? false,
    trimWhitespace: params.trimWhitespace ?? true,
    format: params.format ?? "text",
    cliPath: params.cliPath,
  });
  return { filePath: resolved, ...res };
}

export async function opOpenDiagram(params: { readonly filePath: string }) {
  const resolved = resolveAndValidatePath(params.filePath, [".monojson", ".monopic"]);
  await openInMonodraw(resolved);
  return { filePath: resolved, opened: true };
}

export async function opListDiagrams(params: {
  readonly directory: string;
  readonly recursive?: boolean;
  readonly maxResults?: number;
}) {
  const directory = path.resolve(params.directory);
  const res = await listDiagramFiles({
    directory,
    recursive: params.recursive ?? true,
    maxResults: params.maxResults ?? 100,
  });
  return { directory, count: res.files.length, truncated: res.truncated, files: res.files };
}
