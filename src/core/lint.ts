import { measureTextBlock } from "./display-width.js";
import { boxesOverlap } from "./layout.js";
import type { ParsedDocument, ParsedShape } from "./parser.js";

export type DiagramWarningCode = "overlap" | "clipped_text" | "out_of_bounds" | "header_overlap";

export interface DiagramWarning {
  readonly code: DiagramWarningCode;
  readonly message: string;
  readonly targets: readonly string[];
}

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
 * Detect common layout/readability defects on a parsed Monodraw document:
 * overlapping non-container shapes, clipped text inside bordered shapes,
 * shapes intruding into a container's header row, and negative coordinates.
 */
export function lintDiagram(parsed: ParsedDocument): DiagramWarning[] {
  const warnings: DiagramWarning[] = [];
  const containers = parsed.rects.filter((r) => r.isContainer);
  const nonContainers = parsed.rects.filter((r) => !r.isContainer);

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
        warnings.push({
          code: "clipped_text",
          message: `${s.kind[0]!.toUpperCase()}${s.kind.slice(1)} "${s.name}" inner area (${innerW}x${innerH}) is smaller than text (${metrics.maxWidth}x${metrics.lineCount}).`,
          targets: [s.objectId],
        });
      }
    }
  }

  return warnings;
}
