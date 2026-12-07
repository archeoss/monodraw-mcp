import { charDisplayWidth, measureTextBlock } from "./display-width.js";
import { boxesOverlap } from "./layout.js";
import type { ParsedDocument, ParsedLineEndpoint, ParsedShape } from "./parser.js";

export type DiagramWarningCode =
  | "overlap"
  | "clipped_text"
  | "out_of_bounds"
  | "header_overlap"
  | "text_obscured"
  | "non_ascii";

export interface DiagramWarning {
  readonly code: DiagramWarningCode;
  readonly message: string;
  readonly targets: readonly string[];
}

export interface LintOptions {
  /** Rendered CLI preview text; when provided, checks for obscured node/header text and (optionally) non-ASCII output. */
  readonly preview?: string;
  /** When true (e.g. asciiHeads=true with unicode=false), warns if preview contains any non-7-bit ASCII character. */
  readonly checkAscii?: boolean;
}

const DIVIDER_LINE_RE = /^[-─━═]{3,}$/;

function shapeContains(outer: ParsedShape, inner: ParsedShape): boolean {
  if (outer.objectId === inner.objectId) return false;
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/**
 * Slice a line of monospace preview text by display-column range [startCol, endCol),
 * accounting for 2-cell wide characters (CJK/emoji) and combining marks.
 */
function sliceByDisplayColumns(line: string, startCol: number, endCol: number): string {
  if (endCol <= startCol) return "";
  let col = 0;
  let out = "";
  for (const ch of line) {
    const cp = ch.codePointAt(0);
    const w = cp !== undefined ? charDisplayWidth(cp) : 1;
    if (col >= endCol) break;
    if (col + Math.max(1, w) > startCol && col < endCol) {
      out += ch;
    }
    col += w;
  }
  return out;
}

function charAtDisplayColumn(line: string, targetCol: number): string {
  if (targetCol < 0) return " ";
  let col = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0);
    const w = cp !== undefined ? charDisplayWidth(cp) : 1;
    if (col === targetCol) return ch;
    col += w;
    if (col > targetCol) return ch;
  }
  return " ";
}

function estimateDocumentOrigin(parsed: ParsedDocument): { readonly x: number; readonly y: number } {
  let minX = Infinity;
  let minY = Infinity;

  for (const r of parsed.rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    if (r.shadow?.enabled !== false && r.shadow) {
      minX = Math.min(minX, r.x + r.shadow.offsetX);
      minY = Math.min(minY, r.y + r.shadow.offsetY);
    }
  }

  const considerEp = (ep: ParsedLineEndpoint): void => {
    if (ep.kind === "point") {
      minX = Math.min(minX, ep.x);
      minY = Math.min(minY, ep.y);
    }
  };
  for (const l of parsed.lines) {
    considerEp(l.start);
    considerEp(l.end);
    for (const wp of l.waypoints) {
      minX = Math.min(minX, wp.x);
      minY = Math.min(minY, wp.y);
    }
  }

  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(minY)) minY = 0;
  return { x: minX, y: minY };
}

/**
 * Calibrate the exact (originX, originY) crop offset of Monodraw's rendered text output.
 * Monodraw crops tightly to the bounding box of all drawn cells; shadows, ER heads, or
 * auto-routed line loops can extend a few cells past geometric shape coordinates.
 */
function calibratePreviewOrigin(
  parsed: ParsedDocument,
  previewLines: readonly string[]
): { readonly x: number; readonly y: number } {
  const est = estimateDocumentOrigin(parsed);
  const borderedBoxes = parsed.rects.filter((r) => r.kind === "box" && r.bordered && r.width >= 3 && r.height >= 3);
  const textShapes = parsed.rects.filter((r) => !r.font && r.text.trim().length > 0);

  let bestX = est.x;
  let bestY = est.y;
  let bestScore = -1;

  // Monodraw can only add rendered cells to the left/top of geometric bounds (decreasing origin),
  // or shift slightly if a free point wasn't drawn. Search a small window around est.
  for (let dx = 0; dx <= 8; dx++) {
    for (let dy = 0; dy <= 6; dy++) {
      const ox = est.x - dx;
      const oy = est.y - dy;
      let score = 0;

      for (const b of borderedBoxes) {
        const topRow = previewLines[b.y - oy];
        const botRow = previewLines[b.y + b.height - 1 - oy];
        if (!topRow || !botRow) continue;
        const leftCol = b.x - ox;
        const rightCol = b.x + b.width - 1 - ox;
        if (charAtDisplayColumn(topRow, leftCol) !== " ") score += 2;
        if (charAtDisplayColumn(topRow, rightCol) !== " ") score += 2;
        if (charAtDisplayColumn(botRow, leftCol) !== " ") score += 2;
        if (charAtDisplayColumn(botRow, rightCol) !== " ") score += 2;
      }

      for (const s of textShapes) {
        const firstLine = s.text
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length > 0 && !DIVIDER_LINE_RE.test(l));
        if (!firstLine) continue;
        const startRow = Math.max(0, s.y - oy);
        const endRow = Math.min(previewLines.length, s.y + (s.isContainer ? 3 : s.height) - oy);
        const startCol = Math.max(0, s.x - ox);
        const endCol = s.x + s.width - ox;
        for (let row = startRow; row < endRow; row++) {
          if (sliceByDisplayColumns(previewLines[row]!, startCol, endCol).includes(firstLine)) {
            score += 5;
            break;
          }
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestX = ox;
        bestY = oy;
      }
    }
  }

  return { x: bestX, y: bestY };
}

/**
 * Detect common layout/readability defects on a parsed Monodraw document:
 * overlapping non-container shapes, clipped text inside bordered shapes,
 * shapes intruding into a container's header row, negative coordinates,
 * rendered text obscured at its own shape coordinates (when preview is supplied), and non-ASCII glyphs.
 */
export function lintDiagram(
  parsed: ParsedDocument,
  options: LintOptions = {}
): DiagramWarning[] {
  const warnings: DiagramWarning[] = [];
  const containers = parsed.rects.filter((r) => r.isContainer);
  const nonContainers = parsed.rects.filter((r) => !r.isContainer);
  const clippedIds = new Set<string>();

  // 1. Out-of-bounds (negative coordinates)
  for (const s of parsed.rects) {
    if (s.x < 0 || s.y < 0) {
      warnings.push({
        code: "out_of_bounds",
        message: `Shape "${s.name}" has negative coordinates (${s.x}, ${s.y}).`,
        targets: [s.objectId],
      });
    }
  }

  // 2. Overlapping non-container shapes
  for (let i = 0; i < nonContainers.length; i++) {
    const a = nonContainers[i]!;
    for (let j = i + 1; j < nonContainers.length; j++) {
      const b = nonContainers[j]!;
      if (boxesOverlap(a, b, 0)) {
        warnings.push({
          code: "overlap",
          message: `Shapes "${a.name}" (${a.x},${a.y} ${a.width}x${a.height}) and "${b.name}" (${b.x},${b.y} ${b.width}x${b.height}) overlap.`,
          targets: [a.objectId, b.objectId],
        });
      }
    }
  }

  // 3. Container header intrusion
  for (const c of containers) {
    if (!c.text.trim()) continue;
    for (const s of parsed.rects) {
      if (s.objectId === c.objectId) continue;
      if (!shapeContains(c, s)) continue;
      // Check smallest enclosing container so deeply nested children are checked against their direct parent
      const tighter = containers.some(
        (other) => other.objectId !== c.objectId && shapeContains(c, other) && shapeContains(other, s)
      );
      if (tighter) continue;
      if (s.y <= c.y + 1) {
        warnings.push({
          code: "header_overlap",
          message: `Shape "${s.name}" (y=${s.y}) overlaps header row of container "${c.name}" (y=${c.y}).`,
          targets: [c.objectId, s.objectId],
        });
      }
    }
  }

  // 4. Clipped text inside bordered non-container shapes (skip FIGlet banners which use font metrics)
  for (const s of nonContainers) {
    if (!s.text || s.font) continue;
    const metrics = measureTextBlock(s.text);
    if (s.kind === "box" && s.bordered) {
      const innerW = Math.max(0, s.width - 2);
      const innerH = Math.max(0, s.height - 2);
      if (metrics.maxWidth > innerW || metrics.lineCount > innerH) {
        clippedIds.add(s.objectId);
        warnings.push({
          code: "clipped_text",
          message: `Box "${s.name}" inner area (${innerW}x${innerH}) is smaller than text (${metrics.maxWidth}x${metrics.lineCount}).`,
          targets: [s.objectId],
        });
      }
    } else if (s.kind === "diamond" || s.kind === "ellipse") {
      const innerW = Math.max(0, s.width - 2);
      const innerH = Math.max(0, s.height - 2);
      if (metrics.maxWidth > innerW || metrics.lineCount > innerH) {
        clippedIds.add(s.objectId);
        warnings.push({
          code: "clipped_text",
          message: `${s.kind[0]!.toUpperCase()}${s.kind.slice(1)} "${s.name}" inner area (${innerW}x${innerH}) is smaller than text (${metrics.maxWidth}x${metrics.lineCount}).`,
          targets: [s.objectId],
        });
      }
    }
  }

  // 5. Coordinate-aware preview check: verify each shape's text appears intact inside its OWN
  // bounding window (catches "can│el" even when "cancelling" or a matching label exists elsewhere).
  if (options.preview !== undefined) {
    const previewLines = options.preview.split("\n");
    const origin = calibratePreviewOrigin(parsed, previewLines);

    for (const s of parsed.rects) {
      if (!s.text || s.font || clippedIds.has(s.objectId)) continue;
      const contentLines = s.text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !DIVIDER_LINE_RE.test(l));
      if (contentLines.length === 0) continue;

      const startRow = Math.max(0, s.y - origin.y);
      const endRow = Math.min(previewLines.length, s.y + (s.isContainer ? 3 : s.height) - origin.y);
      const startCol = Math.max(0, s.x - origin.x);
      const endCol = s.x + s.width - origin.x;

      const windowRows: string[] = [];
      for (let row = startRow; row < endRow; row++) {
        windowRows.push(sliceByDisplayColumns(previewLines[row]!, startCol, endCol));
      }

      for (const expectedLine of contentLines) {
        const foundIntact = windowRows.some((wRow) => wRow.includes(expectedLine));
        if (!foundIntact) {
          warnings.push({
            code: "text_obscured",
            message: `Text "${expectedLine}" in shape "${s.name}" is obscured in rendered preview (likely crossed by an edge or overlapping shape).`,
            targets: [s.objectId],
          });
          break;
        }
      }
    }

    // 6. Optional strict 7-bit ASCII check
    if (options.checkAscii) {
      const nonAsciiChars: string[] = [];
      const seen = new Set<string>();
      for (const ch of options.preview) {
        const cp = ch.codePointAt(0);
        if (cp !== undefined && cp > 0x7f && !seen.has(ch)) {
          seen.add(ch);
          nonAsciiChars.push(`${ch} (U+${cp.toString(16).toUpperCase().padStart(4, "0")})`);
          if (nonAsciiChars.length >= 8) break;
        }
      }
      if (nonAsciiChars.length > 0) {
        warnings.push({
          code: "non_ascii",
          message: `Rendered preview contains non-ASCII characters: ${nonAsciiChars.join(", ")}.`,
          targets: [],
        });
      }
    }
  }

  return warnings;
}
