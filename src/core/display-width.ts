import type { BorderStyleName, TriangleOrientationName } from "../schema/monojson.js";

/**
 * Monospace terminal/Monodraw cell width measurement for UTF-8 strings
 * (Latin, Cyrillic, Greek, box-drawing = 1; combining marks = 0; CJK/emoji = 2).
 */
export function charDisplayWidth(codePoint: number): number {
  // Control chars & combining marks
  if (
    codePoint === 0 ||
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint < 0xa0) ||
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f)
  ) {
    return 0;
  }

  // East Asian Wide / Fullwidth & common emoji ranges
  if (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0x3247 && codePoint !== 0x303f) ||
      (codePoint >= 0x3250 && codePoint <= 0x4dbf) ||
      (codePoint >= 0x4e00 && codePoint <= 0xa4c6) ||
      (codePoint >= 0xa960 && codePoint <= 0xa97c) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6b) ||
      (codePoint >= 0xff01 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1f9ff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  ) {
    return 2;
  }

  return 1;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) {
      width += charDisplayWidth(cp);
    }
  }
  return width;
}

export interface TextBlockMetrics {
  readonly lines: readonly string[];
  readonly maxWidth: number;
  readonly lineCount: number;
}

export function measureTextBlock(text: string): TextBlockMetrics {
  const lines = text.split("\n");
  let maxWidth = 0;
  for (const line of lines) {
    const w = displayWidth(line);
    if (w > maxWidth) {
      maxWidth = w;
    }
  }
  return {
    lines,
    maxWidth,
    lineCount: lines.length,
  };
}

const DIVIDER_LINE_RE = /^[-─━═]{3,}$/;

/**
 * Format a multi-section box (ER entity / UML class) with centered header (section 0),
 * left-padded body lines, and full-width horizontal divider rules between sections.
 */
export function formatSectionedBox(params: {
  readonly text?: string;
  readonly sections: readonly (readonly string[])[];
  readonly borderStyle?: BorderStyleName;
  readonly explicitWidth?: number;
  readonly dividerChar?: string;
}): { readonly text: string; readonly width: number; readonly height: number } {
  const allSections: Array<readonly string[]> = [];
  if (params.text && params.text.length > 0) {
    allSections.push(params.text.split("\n"));
  }
  for (const sec of params.sections) {
    if (sec.length > 0) allSections.push(sec);
  }
  if (allSections.length === 0) {
    return { text: "", width: 5, height: 3 };
  }

  let maxLineW = 0;
  for (const sec of allSections) {
    for (const line of sec) {
      const w = displayWidth(line);
      if (w > maxLineW) maxLineW = w;
    }
  }

  let innerWidth: number;
  if (params.explicitWidth !== undefined) {
    innerWidth = Math.max(3, params.explicitWidth - 2);
  } else {
    innerWidth = Math.max(5, maxLineW + 2);
    // Prefer odd total width (innerWidth + 2) so top/bottom anchors sit cleanly on a single column.
    if ((innerWidth + 2) % 2 === 0) {
      innerWidth += 1;
    }
  }

  const divChar =
    params.dividerChar && params.dividerChar.length > 0
      ? params.dividerChar
      : params.borderStyle === "double"
        ? "═"
        : params.borderStyle === "single-heavy"
          ? "━"
          : "─";
  const divUnitW = Math.max(1, displayWidth(divChar));
  const divider = divChar.repeat(Math.max(1, Math.floor(innerWidth / divUnitW)));

  const outLines: string[] = [];
  allSections.forEach((sec, secIdx) => {
    if (secIdx > 0) outLines.push(divider);
    for (const line of sec) {
      const w = displayWidth(line);
      if (secIdx === 0) {
        const padLeft = Math.max(0, Math.floor((innerWidth - w) / 2));
        outLines.push(`${" ".repeat(padLeft)}${line}`);
      } else {
        outLines.push(w + 1 <= innerWidth ? ` ${line}` : line);
      }
    }
  });

  return {
    text: outLines.join("\n"),
    width: innerWidth + 2,
    height: Math.max(3, outLines.length + 2),
  };
}

/**
 * Compute natural Monodraw frame_size (width, height) for a text box or floating label.
 * Bordered boxes need +2 for left/right borders +2 for comfortable inner margin (odd widths center arrows well).
 * Pre-formatted sectioned boxes with wall-to-wall divider rows preserve their exact inner width.
 */
export function computeNaturalRectSize(
  text: string,
  bordered: boolean
): { readonly width: number; readonly height: number } {
  const { lines, maxWidth, lineCount } = measureTextBlock(text);
  if (!bordered) {
    return {
      width: Math.max(3, maxWidth + 2),
      height: Math.max(1, lineCount),
    };
  }
  const hasFullWidthDivider = lines.some(
    (l) => DIVIDER_LINE_RE.test(l) && displayWidth(l) === maxWidth
  );
  if (hasFullWidthDivider) {
    return {
      width: Math.max(5, maxWidth + 2),
      height: Math.max(3, lineCount + 2),
    };
  }
  const minInnerW = Math.max(3, maxWidth + 2);
  let width = minInnerW + 2;
  // Prefer odd width so top/bottom center anchors align cleanly on a single column.
  if (width % 2 === 0) {
    width += 1;
  }
  const height = Math.max(3, lineCount + 2);
  return { width, height };
}

/**
 * Compute natural diamond radius so multiline text fits cleanly inside the diagonal walls.
 * A diamond of radius r has bounding box (2r + 1) x (2r + 1).
 */
export function computeNaturalDiamondRadius(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 3;
  const { maxWidth, lineCount } = measureTextBlock(text);
  const dy = Math.floor(lineCount / 2);
  const minForWidth = Math.ceil((maxWidth + 3) / 2) + dy;
  const minForHeight = Math.ceil((lineCount + 2) / 2);
  return Math.max(3, minForWidth, minForHeight);
}

/**
 * Compute natural ellipse bounding box (odd width & height for symmetric curves and centered anchors).
 */
export function computeNaturalEllipseSize(
  text: string
): { readonly width: number; readonly height: number } {
  const { maxWidth, lineCount } = measureTextBlock(text);
  let width = Math.max(11, maxWidth + 8);
  if (width % 2 === 0) width += 1;
  let height = Math.max(5, lineCount + 4);
  if (height % 2 === 0) height += 1;
  return { width, height };
}

/**
 * Compute bounding box dimensions for a Monodraw triangle of given orientation and base length.
 */
export function computeTriangleSize(
  orientation: TriangleOrientationName,
  length: number
): { readonly width: number; readonly height: number; readonly effectiveLength: number } {
  const effectiveLength = Math.max(2, Math.floor(Math.abs(length) / 2) * 2);
  if (orientation === "up" || orientation === "down") {
    return { width: effectiveLength, height: effectiveLength / 2, effectiveLength };
  }
  return { width: effectiveLength / 2 + 1, height: effectiveLength, effectiveLength };
}

/**
 * Compute generous bounding box for a FIGlet banner text shape so glyphs do not clip.
 */
export function computeNaturalBannerSize(
  text: string,
  font?: string
): { readonly width: number; readonly height: number } {
  const { maxWidth, lineCount } = measureTextBlock(text);
  const lower = (font ?? "standard").toLowerCase();
  const compact = lower.includes("digital") || lower.includes("bubble") || lower.startsWith("sm");
  const charW = compact ? 6 : 8;
  const rowH = compact ? 5 : 7;
  return {
    width: Math.max(12, maxWidth * charW + 4),
    height: Math.max(rowH, lineCount * rowH),
  };
}
