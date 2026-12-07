import { measureTextBlock } from "./display-width.js";
import { boxesOverlap } from "./layout.js";
import type { ParsedDocument, ParsedShape } from "./parser.js";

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

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while (true) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    count += 1;
    idx = found + needle.length;
  }
  return count;
}

/**
 * Detect common layout/readability defects on a parsed Monodraw document:
 * overlapping non-container shapes, clipped text inside bordered shapes,
 * shapes intruding into a container's header row, negative coordinates,
 * rendered text obscured by crossing lines (when preview is supplied), and non-ASCII glyphs.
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

  // 5. Rendered preview check: catch edges or overlapping glyphs cutting through shape/header text (e.g. "gene│ated")
  if (options.preview !== undefined) {
    const preview = options.preview;
    const expectedEntries: Array<{ readonly shape: ParsedShape; readonly line: string }> = [];
    const expectedCounts = new Map<string, number>();

    for (const s of parsed.rects) {
      if (!s.text || s.font || clippedIds.has(s.objectId)) continue;
      for (const rawLine of s.text.split("\n")) {
        const trimmed = rawLine.trim();
        if (!trimmed || DIVIDER_LINE_RE.test(trimmed)) continue;
        expectedEntries.push({ shape: s, line: trimmed });
        expectedCounts.set(trimmed, (expectedCounts.get(trimmed) ?? 0) + 1);
      }
    }

    const reportedShapes = new Set<string>();
    const reportedDeficitLines = new Set<string>();

    for (const { shape, line } of expectedEntries) {
      if (reportedShapes.has(shape.objectId)) continue;
      const actual = countOccurrences(preview, line);
      const expected = expectedCounts.get(line) ?? 1;
      if (actual === 0) {
        reportedShapes.add(shape.objectId);
        warnings.push({
          code: "text_obscured",
          message: `Text "${line}" in shape "${shape.name}" is obscured in rendered preview (likely crossed by an edge or overlapping shape).`,
          targets: [shape.objectId],
        });
      } else if (actual < expected && !reportedDeficitLines.has(line)) {
        reportedDeficitLines.add(line);
        const matchingIds = expectedEntries
          .filter((e) => e.line === line)
          .map((e) => e.shape.objectId);
        warnings.push({
          code: "text_obscured",
          message: `Text "${line}" appears ${actual} time(s) in rendered preview but ${expected} shape(s) contain it (at least one copy is obscured).`,
          targets: [...new Set(matchingIds)],
        });
      }
    }

    // 6. Optional strict 7-bit ASCII check
    if (options.checkAscii) {
      const nonAsciiChars: string[] = [];
      const seen = new Set<string>();
      for (const ch of preview) {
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
