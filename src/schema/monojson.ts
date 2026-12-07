import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import * as z from "zod/v4";

export const TYPE_ID = {
  DOCUMENT: 0,
  CANVAS: 1,
  GROUP: 3,
  LINE: 5,
  TRIANGLE: 7,
  SEGMENT: 9,
  LINE_END: 10,
  POINT: 11,
  RECT_POSITION: 12,
  PASTEBOARD: 13,
  LINE_SEGMENT_POSITION: 16,
  RECT_CONTENT_POSITION: 17,
  TIXELS: 18,
  LINE_DIAGRAM_POSITION: 19,
  RECT: 20,
  DIAMOND: 21,
  DIAMOND_POSITION: 22,
  DIAMOND_CONTENT_POSITION: 23,
  LINE_ATTACHMENT: 24,
  IMAGE: 25,
  TABLE: 26,
  TEXT: 27,
  ELLIPSE: 28,
  TABLE_CELL: 29,
} as const;

export const SHAPE_TYPE = {
  RECTANGLE: 1,
  LINE: 2,
  TRIANGLE: 3,
  TEXT_FIELD: 4,
  SURFACE: 5,
  CANVAS: 6,
  GROUP: 8,
  DIAMOND: 9,
  IMAGE: 10,
  TABLE: 11,
  ELLIPSE: 12,
} as const;

export const RECT_POSITION_BY_SIDE = {
  top: 12,
  left: 15,
  right: 16,
  bottom: 19,
} as const;

export const RECT_POSITION_CENTER = 5;

export type Side = keyof typeof RECT_POSITION_BY_SIDE;

export const SIDE_BY_RECT_POSITION: Readonly<Record<number, Side>> = {
  12: "top",
  15: "left",
  16: "right",
  19: "bottom",
};

export const DIAMOND_POSITION_CENTER = 1;

export const DIAMOND_POSITION_BY_SIDE = {
  top: 3,
  bottom: 5,
  left: 7,
  right: 9,
} as const satisfies Record<Side, number>;

export const SIDE_BY_DIAMOND_POSITION: Readonly<Record<number, Side>> = {
  2: "top",
  3: "top",
  4: "bottom",
  5: "bottom",
  6: "left",
  7: "left",
  8: "right",
  9: "right",
};

export const HEAD_TYPE = {
  NONE: 0,
  ARROW: 1,
  HOLLOW_ARROW: 2,
  SQUARE: 3,
  HOLLOW_SQUARE: 4,
  BULLSEYE_SQUARE: 5,
  DIAMOND: 6,
  HOLLOW_DIAMOND: 7,
  BULLSEYE_DIAMOND: 8,
  CIRCLE: 9,
  HOLLOW_CIRCLE: 10,
  DOTTED_CIRCLE: 11,
  BULLSEYE_CIRCLE: 12,
  SHADED_CIRCLE: 13,
  ER_ONE: 14,
  ER_MANY: 15,
  ER_ONE_ONLY: 16,
  ER_ZERO_OR_ONE: 17,
  ER_ONE_OR_MANY: 18,
  ER_ZERO_OR_MANY: 19,
  ARROW_UP: 20,
  ARROW_DOWN: 21,
  ARROW_LEFT: 22,
  ARROW_RIGHT: 23,
  HOLLOW_ARROW_UP: 24,
  HOLLOW_ARROW_DOWN: 25,
  HOLLOW_ARROW_LEFT: 26,
  HOLLOW_ARROW_RIGHT: 27,
} as const;

export const HEAD_TYPE_NAMES = [
  "none",
  "arrow",
  "hollow-arrow",
  "square",
  "hollow-square",
  "bullseye-square",
  "diamond",
  "hollow-diamond",
  "bullseye-diamond",
  "circle",
  "hollow-circle",
  "dotted-circle",
  "bullseye-circle",
  "shaded-circle",
  "er-one",
  "er-many",
  "er-one-only",
  "er-zero-or-one",
  "er-one-or-many",
  "er-zero-or-many",
  "arrow-up",
  "arrow-down",
  "arrow-left",
  "arrow-right",
  "hollow-arrow-up",
  "hollow-arrow-down",
  "hollow-arrow-left",
  "hollow-arrow-right",
] as const;

export type HeadTypeName = (typeof HEAD_TYPE_NAMES)[number];

export const HEAD_TYPE_TO_CODE: Readonly<Record<HeadTypeName, number>> = {
  none: 0,
  arrow: 1,
  "hollow-arrow": 2,
  square: 3,
  "hollow-square": 4,
  "bullseye-square": 5,
  diamond: 6,
  "hollow-diamond": 7,
  "bullseye-diamond": 8,
  circle: 9,
  "hollow-circle": 10,
  "dotted-circle": 11,
  "bullseye-circle": 12,
  "shaded-circle": 13,
  "er-one": 14,
  "er-many": 15,
  "er-one-only": 16,
  "er-zero-or-one": 17,
  "er-one-or-many": 18,
  "er-zero-or-many": 19,
  "arrow-up": 20,
  "arrow-down": 21,
  "arrow-left": 22,
  "arrow-right": 23,
  "hollow-arrow-up": 24,
  "hollow-arrow-down": 25,
  "hollow-arrow-left": 26,
  "hollow-arrow-right": 27,
};

export const HEAD_TYPE_BY_CODE: Readonly<Record<number, HeadTypeName>> = Object.fromEntries(
  Object.entries(HEAD_TYPE_TO_CODE).map(([name, code]) => [code, name as HeadTypeName])
);

export const HEAD_NOTATION_NAMES = ["orthogonal", "diagonal", "hat"] as const;
export type HeadNotationName = (typeof HEAD_NOTATION_NAMES)[number];

export const HEAD_NOTATION_TO_CODE: Readonly<Record<HeadNotationName, number>> = {
  orthogonal: 1,
  diagonal: 2,
  hat: 3,
};

export const HEAD_NOTATION_BY_CODE: Readonly<Record<number, HeadNotationName>> = {
  1: "orthogonal",
  2: "diagonal",
  3: "hat",
};

export const BORDER_STYLE_NAMES = [
  "none",
  "transparent",
  "opaque",
  "single-light",
  "single-heavy",
  "double",
  "dashed-light",
  "dashed-heavy",
] as const;
export type BorderStyleName = (typeof BORDER_STYLE_NAMES)[number];

export const BORDER_STYLE_TO_CODE: Readonly<Record<BorderStyleName, number>> = {
  none: 1,
  transparent: 2,
  opaque: 3,
  "single-light": 4,
  "single-heavy": 5,
  double: 6,
  "dashed-light": 7,
  "dashed-heavy": 8,
};

export const BORDER_STYLE_BY_CODE: Readonly<Record<number, BorderStyleName>> = {
  1: "none",
  2: "transparent",
  3: "opaque",
  4: "single-light",
  5: "single-heavy",
  6: "double",
  7: "dashed-light",
  8: "dashed-heavy",
};

export const BACKGROUND_TYPE_NAMES = ["none", "opaque", "char", "block"] as const;
export type BackgroundTypeName = (typeof BACKGROUND_TYPE_NAMES)[number];

export const BACKGROUND_TYPE_TO_CODE: Readonly<Record<BackgroundTypeName, number>> = {
  none: 1,
  opaque: 2,
  char: 3,
  block: 4,
};

export const BACKGROUND_TYPE_BY_CODE: Readonly<Record<number, BackgroundTypeName>> = {
  1: "none",
  2: "opaque",
  3: "char",
  4: "block",
};

export const SHADOW_INTENSITY_NAMES = ["low", "medium", "high", "full"] as const;
export type ShadowIntensityName = (typeof SHADOW_INTENSITY_NAMES)[number];

export const SHADOW_INTENSITY_TO_CODE: Readonly<Record<ShadowIntensityName, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  full: 4,
};

export const SHADOW_INTENSITY_BY_CODE: Readonly<Record<number, ShadowIntensityName>> = {
  1: "low",
  2: "medium",
  3: "high",
  4: "full",
};

export const LINE_STYLE_NAMES = [
  "opaque",
  "transparent",
  "single-light",
  "single-heavy",
  "double",
  "dashed-light",
  "dashed-heavy",
] as const;
export type LineStyleName = (typeof LINE_STYLE_NAMES)[number];

export const LINE_STYLE_TO_CODE: Readonly<Record<LineStyleName, number>> = {
  opaque: 1,
  transparent: 2,
  "single-light": 3,
  "single-heavy": 4,
  double: 5,
  "dashed-light": 6,
  "dashed-heavy": 7,
};

export const LINE_STYLE_BY_CODE: Readonly<Record<number, LineStyleName>> = {
  1: "opaque",
  2: "transparent",
  3: "single-light",
  4: "single-heavy",
  5: "double",
  6: "dashed-light",
  7: "dashed-heavy",
};

export const LINE_TYPE_NAMES = ["step", "auto", "diagram", "manual", "staggered"] as const;
export type LineTypeName = (typeof LINE_TYPE_NAMES)[number];

export const LINE_TYPE_TO_CODE: Readonly<Record<LineTypeName, number>> = {
  step: 1,
  auto: 2,
  diagram: 3,
  manual: 4,
  staggered: 5,
};

export const LINE_TYPE_BY_CODE: Readonly<Record<number, LineTypeName>> = {
  1: "step",
  2: "auto",
  3: "diagram",
  4: "manual",
  5: "staggered",
};

export const TRIANGLE_ORIENTATION_NAMES = ["up", "down", "left", "right"] as const;
export type TriangleOrientationName = (typeof TRIANGLE_ORIENTATION_NAMES)[number];

export const TRIANGLE_ORIENTATION_TO_CODE: Readonly<Record<TriangleOrientationName, number>> = {
  up: 0,
  down: 1,
  left: 2,
  right: 3,
};

export const TRIANGLE_ORIENTATION_BY_CODE: Readonly<Record<number, TriangleOrientationName>> = {
  0: "up",
  1: "down",
  2: "left",
  3: "right",
};

export const TEXT_ALIGNMENT_NAMES = ["left", "center", "right"] as const;
export type TextAlignmentName = (typeof TEXT_ALIGNMENT_NAMES)[number];

export const TEXT_ALIGNMENT_TO_CODE: Readonly<Record<TextAlignmentName, 0 | 1 | 2>> = {
  left: 0,
  center: 1,
  right: 2,
};

export const TEXT_ALIGNMENT_BY_CODE: Readonly<Record<number, TextAlignmentName>> = {
  0: "left",
  1: "center",
  2: "right",
};

export const TEXT_POSITION_NAMES = ["top", "center", "bottom"] as const;
export type TextPositionName = (typeof TEXT_POSITION_NAMES)[number];

export const TEXT_POSITION_TO_CODE: Readonly<Record<TextPositionName, 0 | 1 | 2>> = {
  top: 0,
  center: 1,
  bottom: 2,
};

export const TEXT_POSITION_BY_CODE: Readonly<Record<number, TextPositionName>> = {
  0: "top",
  1: "center",
  2: "bottom",
};

export const TEXT_POSITION = {
  TOP: 0,
  CENTER: 1,
  BOTTOM: 2,
} as const;

export const FIGLET_FONT_PRESETS: Readonly<Record<string, { readonly id: string; readonly name: string }>> = {
  standard: { id: "com.helftone.monodraw.figlet-font.standard", name: "Standard" },
  banner: { id: "com.helftone.monodraw.figlet-font.banner", name: "Banner" },
  big: { id: "com.helftone.monodraw.figlet-font.big", name: "Standard - Big" },
  block: { id: "com.helftone.monodraw.figlet-font.block", name: "Block" },
  bubble: { id: "com.helftone.monodraw.figlet-font.bubble", name: "Bubble" },
  digital: { id: "com.helftone.monodraw.figlet-font.digital", name: "Digital" },
  ivrit: { id: "com.helftone.monodraw.figlet-font.ivrit", name: "Ivrit" },
  lean: { id: "com.helftone.monodraw.figlet-font.lean", name: "Block - Italic" },
  script: { id: "com.helftone.monodraw.figlet-font.script", name: "Script" },
  shadow: { id: "com.helftone.monodraw.figlet-font.shadow", name: "Shadow" },
  slant: { id: "com.helftone.monodraw.figlet-font.slant", name: "Slant" },
  small: { id: "com.helftone.monodraw.figlet-font.small", name: "Standard - Small" },
  smscript: { id: "com.helftone.monodraw.figlet-font.smscript", name: "Script - Small" },
  smshadow: { id: "com.helftone.monodraw.figlet-font.smshadow", name: "Shadow - Small" },
  smslant: { id: "com.helftone.monodraw.figlet-font.smslant", name: "Slant - Small" },
};

export function resolveFigletFont(font: string): { readonly id: string; readonly name: string } {
  const lower = font.trim().toLowerCase();
  const preset = FIGLET_FONT_PRESETS[lower];
  if (preset) return preset;
  if (font.includes(".")) {
    const tail = font.split(".").pop() ?? font;
    return {
      id: font,
      name: tail.charAt(0).toUpperCase() + tail.slice(1),
    };
  }
  return {
    id: `com.helftone.monodraw.figlet-font.${lower}`,
    name: font,
  };
}

export function compactFigletFontName(fontId: string | undefined): string | undefined {
  if (!fontId) return undefined;
  const prefix = "com.helftone.monodraw.figlet-font.";
  if (fontId.startsWith(prefix)) {
    return fontId.slice(prefix.length);
  }
  return fontId;
}

export interface GridPoint {
  readonly x: number;
  readonly y: number;
}

export const MonoJsonObjectBaseSchema = z.looseObject({
  object_id: z.string().min(1),
  type_id: z.number().int(),
  doc_ref: z.string().min(1).optional(),
});

export type MonoJsonObject = z.infer<typeof MonoJsonObjectBaseSchema>;

export const MonoJsonHeaderSchema = z.looseObject({
  v: z.number().int(),
});

export const MonoJsonDocumentSchema = z.looseObject({
  header: MonoJsonHeaderSchema,
  object_list: z.array(MonoJsonObjectBaseSchema),
});

export type MonoJsonDocument = z.infer<typeof MonoJsonDocumentSchema>;

export function newUuid(): string {
  return randomUUID().toUpperCase();
}

export function parsePoint(raw: string | undefined): GridPoint {
  if (!raw) {
    return { x: 0, y: 0 };
  }
  const parts = raw.split(",");
  if (parts.length !== 2) {
    throw new Error(`Invalid Monodraw point string "${raw}"; expected "x,y".`);
  }
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`Non-numeric Monodraw point string "${raw}".`);
  }
  return { x: Math.round(x), y: Math.round(y) };
}

export function formatPoint(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

export function addPoints(a: GridPoint, b: GridPoint): GridPoint {
  return { x: a.x + b.x, y: a.y + b.y };
}

export const TIXEL_COLOR_DEFAULT = 4294967296;
export const TIXEL_COLOR_TRANSPARENT = 0;

export const HEX_COLOR_REGEX =
  /^(default|transparent|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/;

export function parseHexColorToTixelColor(raw: string): number {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "default") return TIXEL_COLOR_DEFAULT;
  if (trimmed === "transparent") return TIXEL_COLOR_TRANSPARENT;
  if (!trimmed.startsWith("#")) {
    throw new Error(`Invalid color "${raw}": expected #RGB, #RGBA, #RRGGBB, #RRGGBBAA, "default", or "transparent".`);
  }
  const hex = trimmed.slice(1);
  let r: number;
  let g: number;
  let b: number;
  let a = 255;
  if (hex.length === 3 || hex.length === 4) {
    r = parseInt(hex[0]! + hex[0]!, 16);
    g = parseInt(hex[1]! + hex[1]!, 16);
    b = parseInt(hex[2]! + hex[2]!, 16);
    if (hex.length === 4) a = parseInt(hex[3]! + hex[3]!, 16);
  } else if (hex.length === 6 || hex.length === 8) {
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
    if (hex.length === 8) a = parseInt(hex.slice(6, 8), 16);
  } else {
    throw new Error(`Invalid hex color "${raw}".`);
  }
  if (![r, g, b, a].every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) {
    throw new Error(`Invalid hex color "${raw}".`);
  }
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0;
}

export function formatTixelColorToHex(code: number | undefined): string | undefined {
  if (code === undefined || code === TIXEL_COLOR_DEFAULT) return undefined;
  if (code === TIXEL_COLOR_TRANSPARENT) return "transparent";
  const u = code >>> 0;
  const r = u & 0xff;
  const g = (u >>> 8) & 0xff;
  const b = (u >>> 16) & 0xff;
  const a = (u >>> 24) & 0xff;
  const hex2 = (n: number) => n.toString(16).padStart(2, "0");
  if (a === 255) {
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${hex2(a)}`;
}

export const MONOPIC_MAGIC = Buffer.from([0xff, 0x4d, 0x4f, 0x4e, 0x4f, 0x50, 0x49, 0x43, 0x01]);

export function encodeMonopic(doc: MonoJsonDocument): Buffer {
  const jsonBytes = Buffer.from(`${JSON.stringify(doc)}\n`, "utf8");
  return Buffer.concat([MONOPIC_MAGIC, gzipSync(jsonBytes)]);
}

export function tryDecodeMonopicJson(buf: Buffer): unknown | undefined {
  if (buf.length <= MONOPIC_MAGIC.length) return undefined;
  if (!buf.subarray(0, MONOPIC_MAGIC.length).equals(MONOPIC_MAGIC)) return undefined;
  try {
    const jsonBytes = gunzipSync(buf.subarray(MONOPIC_MAGIC.length));
    return JSON.parse(jsonBytes.toString("utf8"));
  } catch {
    return undefined;
  }
}

export function parseMonoJson(rawJson: unknown): MonoJsonDocument {
  const doc = MonoJsonDocumentSchema.parse(rawJson);
  if (doc.header.v !== 5) {
    throw new Error(
      `Unsupported .monojson version ${doc.header.v}; monodraw-mcp supports v5.`
    );
  }
  return doc;
}
