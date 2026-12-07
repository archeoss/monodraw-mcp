import {
  BACKGROUND_TYPE_TO_CODE,
  BORDER_STYLE_TO_CODE,
  DIAMOND_POSITION_BY_SIDE,
  DIAMOND_POSITION_CENTER,
  formatPoint,
  HEAD_NOTATION_TO_CODE,
  HEAD_TYPE,
  HEAD_TYPE_TO_CODE,
  LINE_STYLE_TO_CODE,
  LINE_TYPE_TO_CODE,
  newUuid,
  parseHexColorToTixelColor,
  RECT_POSITION_BY_SIDE,
  RECT_POSITION_CENTER,
  resolveFigletFont,
  SHADOW_INTENSITY_TO_CODE,
  SHAPE_TYPE,
  TEXT_ALIGNMENT_TO_CODE,
  TEXT_POSITION,
  TEXT_POSITION_TO_CODE,
  TRIANGLE_ORIENTATION_TO_CODE,
  TYPE_ID,
  type BackgroundTypeName,
  type BorderStyleName,
  type GridPoint,
  type HeadNotationName,
  type HeadTypeName,
  type LineStyleName,
  type LineTypeName,
  type MonoJsonDocument,
  type MonoJsonObject,
  type Side,
  type TextAlignmentName,
  type TextPositionName,
  type TriangleOrientationName,
} from "../schema/monojson.js";
import type { BorderCharsSpec, DashPattern, ShadowSpec } from "../schema/spec.js";
import { computeTriangleSize, measureTextBlock } from "./display-width.js";

export interface ShapeStyleInput {
  readonly borderStyle?: BorderStyleName;
  readonly borderChars?: BorderCharsSpec;
  readonly borderChar?: string;
  readonly dashed?: boolean;
  readonly borderDash?: DashPattern;
  readonly background?: BackgroundTypeName;
  readonly backgroundChar?: string;
  readonly color?: string;
  readonly borderColor?: string;
  readonly backgroundColor?: string;
  readonly textColor?: string;
  readonly shadow?: ShadowSpec;
  readonly font?: string;
  readonly textAlignment?: TextAlignmentName;
  readonly textPosition?: TextPositionName;
}

export interface BuiltRectInput extends ShapeStyleInput {
  readonly id?: string;
  readonly name: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly bordered: boolean;
  readonly topAligned?: boolean;
  readonly textAlignmentCode?: 0 | 1 | 2;
  readonly contentOffset?: GridPoint;
}

export interface BuiltShapeResult {
  readonly objectId: string;
  readonly sideAnchorIds?: Record<Side, string>;
  /** Extra top-level shape IDs to render immediately above this shape (e.g. centered labels on diamonds/ellipses). */
  readonly overlayShapeIds?: readonly string[];
  readonly objects: MonoJsonObject[];
}

export type BuiltRectResult = BuiltShapeResult & {
  readonly sideAnchorIds: Record<Side, string>;
};

export function buildShadowFields(shadow: ShadowSpec | undefined): Record<string, unknown> {
  if (!shadow) return {};
  if (shadow.enabled === false) {
    return { shadow_enabled: false };
  }
  return {
    shadow_enabled: true,
    shadow_intensity: SHADOW_INTENSITY_TO_CODE[shadow.intensity],
    shadow_offset: formatPoint(shadow.offsetX, shadow.offsetY),
    ...(shadow.char !== undefined ? { shadow_tixel: shadow.char } : {}),
    ...(shadow.color !== undefined ? { shadow_color: parseHexColorToTixelColor(shadow.color) } : {}),
  };
}

export function buildShapeColorFields(input: {
  readonly color?: string;
  readonly borderColor?: string;
  readonly backgroundColor?: string;
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.color !== undefined) {
    fields.content_color = parseHexColorToTixelColor(input.color);
  }
  if (input.borderColor !== undefined) {
    fields.mps_border_color = parseHexColorToTixelColor(input.borderColor);
  }
  if (input.backgroundColor !== undefined) {
    fields.mps_bckg_color = parseHexColorToTixelColor(input.backgroundColor);
  }
  return fields;
}

export function buildRectBorderCharFields(
  borderChars: BorderCharsSpec | undefined,
  includeEmpty = false
): Record<string, unknown> {
  if (!borderChars) return {};
  const map: ReadonlyArray<[keyof BorderCharsSpec, string]> = [
    ["tl", "border_tixel_tl"],
    ["tr", "border_tixel_tr"],
    ["bl", "border_tixel_bl"],
    ["br", "border_tixel_br"],
    ["top", "border_tixel_ts"],
    ["bottom", "border_tixel_bs"],
    ["left", "border_tixel_ls"],
    ["right", "border_tixel_rs"],
  ];
  const out: Record<string, unknown> = {};
  for (const [key, field] of map) {
    const val = borderChars[key];
    if (val !== undefined && (includeEmpty || val !== "")) out[field] = val;
  }
  return out;
}

export function buildDiamondBorderCharFields(
  borderChars: BorderCharsSpec | undefined,
  includeEmpty = false
): Record<string, unknown> {
  if (!borderChars) return {};
  const map: ReadonlyArray<[keyof BorderCharsSpec, string]> = [
    ["top", "bt_tp"],
    ["bottom", "bt_bp"],
    ["left", "bt_lp"],
    ["right", "bt_rp"],
    ["ul", "btd_ul"],
    ["ur", "btd_ur"],
    ["ll", "btd_ll"],
    ["lr", "btd_lr"],
  ];
  const out: Record<string, unknown> = {};
  for (const [key, field] of map) {
    const val = borderChars[key];
    if (val !== undefined && (includeEmpty || val !== "")) out[field] = val;
  }
  return out;
}

export function buildBackgroundFields(
  background: BackgroundTypeName | undefined,
  backgroundChar: string | undefined
): Record<string, unknown> {
  if (background === undefined && backgroundChar === undefined) return {};
  const bgType: BackgroundTypeName = background ?? (backgroundChar !== undefined ? "char" : "opaque");
  if (bgType === "none") {
    return {
      background_enabled: false,
      background_type: BACKGROUND_TYPE_TO_CODE.none,
    };
  }
  return {
    background_enabled: true,
    background_type: BACKGROUND_TYPE_TO_CODE[bgType],
    ...(backgroundChar !== undefined ? { background_tixel: backgroundChar } : {}),
  };
}

export function buildRectBorderFields(input: {
  readonly bordered: boolean;
  readonly borderStyle?: BorderStyleName;
  readonly dashed?: boolean;
  readonly borderDash?: DashPattern;
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (!input.bordered || input.borderStyle === "none") {
    fields.rectangular_border_enabled = false;
    if (input.borderStyle === "none") {
      fields.rectangular_border = BORDER_STYLE_TO_CODE.none;
    }
    return fields;
  }

  if (input.borderStyle !== undefined) {
    fields.rectangular_border = BORDER_STYLE_TO_CODE[input.borderStyle];
  }

  const impliedDashed =
    input.borderStyle === "dashed-light" || input.borderStyle === "dashed-heavy";
  const wantDash =
    input.dashed === false
      ? false
      : Boolean(input.borderDash || input.dashed || impliedDashed);

  if (wantDash) {
    const d = input.borderDash ?? { painted: 2, unpainted: 1, offset: 0 };
    // MonodrawCore quirk: border_dash is the boolean toggle; border_dash_enabled holds {p, u, o}.
    fields.border_dash = true;
    fields.border_dash_enabled = { p: d.painted, u: d.unpainted, o: d.offset };
  } else if (input.dashed === false) {
    fields.border_dash = false;
  }

  return fields;
}

export function buildRectObjects(docId: string, input: BuiltRectInput): BuiltRectResult {
  const rectId = newUuid();
  const anchorId = newUuid();
  const borderTixelsId = newUuid();
  const contentTixelsId = newUuid();
  const modelTextId = newUuid();

  const sideAnchorIds: Record<Side, string> = {
    top: newUuid(),
    left: newUuid(),
    right: newUuid(),
    bottom: newUuid(),
  };

  const resolvedFont = input.font ? resolveFigletFont(input.font) : undefined;
  const textAlignmentCode =
    input.textAlignmentCode ??
    (input.textAlignment ? TEXT_ALIGNMENT_TO_CODE[input.textAlignment] : undefined);
  const textPositionCode = input.textPosition
    ? TEXT_POSITION_TO_CODE[input.textPosition]
    : input.topAligned
      ? TEXT_POSITION.TOP
      : undefined;

  const objects: MonoJsonObject[] = [
    {
      doc_ref: docId,
      object_id: anchorId,
      point: formatPoint(input.x, input.y),
      type_id: TYPE_ID.POINT,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.top,
      rect_position: RECT_POSITION_BY_SIDE.top,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.left,
      rect_position: RECT_POSITION_BY_SIDE.left,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.right,
      rect_position: RECT_POSITION_BY_SIDE.right,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.bottom,
      rect_position: RECT_POSITION_BY_SIDE.bottom,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: borderTixelsId,
      type_id: TYPE_ID.TIXELS,
    },
    {
      doc_ref: docId,
      object_id: contentTixelsId,
      type_id: TYPE_ID.TIXELS,
    },
    {
      doc_ref: docId,
      object_id: modelTextId,
      text: input.text,
      type_id: TYPE_ID.TEXT,
      ...(textPositionCode !== undefined ? { position: textPositionCode } : {}),
      ...(textAlignmentCode !== undefined ? { alignment: textAlignmentCode } : {}),
      ...(resolvedFont
        ? { letter_font_id: resolvedFont.id, letter_font_name: resolvedFont.name }
        : {}),
      ...(input.textColor !== undefined
        ? { color: parseHexColorToTixelColor(input.textColor) }
        : {}),
    },
    {
      border_tixels: borderTixelsId,
      content_tixels: contentTixelsId,
      doc_ref: docId,
      frame_anchor_ref: anchorId,
      frame_size: formatPoint(input.width, input.height),
      model_text: modelTextId,
      name: input.name,
      object_id: rectId,
      position_refs: [
        anchorId,
        sideAnchorIds.top,
        sideAnchorIds.left,
        sideAnchorIds.right,
        sideAnchorIds.bottom,
      ],
      type_id: TYPE_ID.RECT,
      ...buildRectBorderFields({
        bordered: input.bordered,
        borderStyle: input.borderStyle,
        dashed: input.dashed,
        borderDash: input.borderDash,
      }),
      ...buildRectBorderCharFields(input.borderChars),
      ...buildBackgroundFields(
        input.background ?? (!input.bordered && input.backgroundChar === undefined ? "none" : undefined),
        input.backgroundChar
      ),
      ...buildShapeColorFields({
        color: input.color,
        borderColor: input.borderColor,
        backgroundColor: input.backgroundColor,
      }),
      ...buildShadowFields(input.shadow),
      ...(input.contentOffset
        ? { content_offset: formatPoint(input.contentOffset.x, input.contentOffset.y) }
        : {}),
    },
  ];

  return { objectId: rectId, sideAnchorIds, objects };
}

function buildCenterAnchoredLabel(params: {
  readonly docId: string;
  readonly centerAnchorId: string;
  readonly ownerName: string;
  readonly text: string;
  readonly font?: string;
  readonly textAlignment?: TextAlignmentName;
  readonly textColor?: string;
}): { readonly labelId: string; readonly objects: MonoJsonObject[] } {
  const labelId = newUuid();
  const contentTixelsId = newUuid();
  const borderTixelsId = newUuid();
  const modelTextId = newUuid();
  const { maxWidth, lineCount } = measureTextBlock(params.text);
  const resolvedFont = params.font ? resolveFigletFont(params.font) : undefined;
  const alignment = params.textAlignment ? TEXT_ALIGNMENT_TO_CODE[params.textAlignment] : 1;

  const objects: MonoJsonObject[] = [
    { doc_ref: params.docId, object_id: contentTixelsId, type_id: TYPE_ID.TIXELS, tixels: {} },
    { doc_ref: params.docId, object_id: borderTixelsId, type_id: TYPE_ID.TIXELS, tixels: {} },
    {
      doc_ref: params.docId,
      object_id: modelTextId,
      type_id: TYPE_ID.TEXT,
      enabled: true,
      text: params.text,
      alignment,
      position: 1,
      ...(resolvedFont
        ? { letter_font_id: resolvedFont.id, letter_font_name: resolvedFont.name }
        : {}),
      ...(params.textColor !== undefined
        ? { color: parseHexColorToTixelColor(params.textColor) }
        : {}),
    },
    {
      doc_ref: params.docId,
      object_id: labelId,
      type_id: TYPE_ID.RECT,
      shape_type: SHAPE_TYPE.TEXT_FIELD,
      name: `${params.ownerName} Label`,
      origin: "0,0",
      frame_anchor_ref: params.centerAnchorId,
      frame_corner: RECT_POSITION_CENTER,
      frame_offset: "0,0",
      frame_size: formatPoint(Math.max(1, maxWidth), Math.max(1, lineCount)),
      content_tixels: contentTixelsId,
      border_tixels: borderTixelsId,
      model_text: modelTextId,
      rectangular_border_enabled: false,
      background_enabled: false,
      position_refs: [],
      subshape_refs: [],
    },
  ];
  return { labelId, objects };
}

export interface BuiltDiamondInput {
  readonly name: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly bordered?: boolean;
  readonly borderChars?: BorderCharsSpec;
  readonly background?: BackgroundTypeName;
  readonly backgroundChar?: string;
  readonly color?: string;
  readonly borderColor?: string;
  readonly backgroundColor?: string;
  readonly textColor?: string;
  readonly shadow?: ShadowSpec;
  readonly font?: string;
  readonly textAlignment?: TextAlignmentName;
}

export function buildDiamondObjects(docId: string, input: BuiltDiamondInput): BuiltRectResult {
  const diamondId = newUuid();
  const anchorId = newUuid();
  const contentTixelsId = newUuid();
  const centerAnchorId = newUuid();
  const sideAnchorIds: Record<Side, string> = {
    top: newUuid(),
    bottom: newUuid(),
    left: newUuid(),
    right: newUuid(),
  };

  const centerX = input.x + input.radius;
  const centerY = input.y + input.radius;

  const objects: MonoJsonObject[] = [
    {
      doc_ref: docId,
      object_id: anchorId,
      point: formatPoint(centerX, centerY),
      type_id: TYPE_ID.POINT,
    },
    {
      doc_ref: docId,
      object_id: centerAnchorId,
      dpos: DIAMOND_POSITION_CENTER,
      type_id: TYPE_ID.DIAMOND_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.top,
      dpos: DIAMOND_POSITION_BY_SIDE.top,
      type_id: TYPE_ID.DIAMOND_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.bottom,
      dpos: DIAMOND_POSITION_BY_SIDE.bottom,
      type_id: TYPE_ID.DIAMOND_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.left,
      dpos: DIAMOND_POSITION_BY_SIDE.left,
      type_id: TYPE_ID.DIAMOND_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.right,
      dpos: DIAMOND_POSITION_BY_SIDE.right,
      type_id: TYPE_ID.DIAMOND_POSITION,
    },
    {
      doc_ref: docId,
      object_id: contentTixelsId,
      tixels: {},
      type_id: TYPE_ID.TIXELS,
    },
    {
      doc_ref: docId,
      object_id: diamondId,
      type_id: TYPE_ID.DIAMOND,
      shape_type: SHAPE_TYPE.DIAMOND,
      name: input.name,
      origin: "0,0",
      anchor_point: anchorId,
      anchor_pos: DIAMOND_POSITION_CENTER,
      radius: input.radius,
      content_tixels: contentTixelsId,
      rectangular_border_enabled: input.bordered !== false,
      ...buildDiamondBorderCharFields(input.borderChars),
      ...buildBackgroundFields(
        input.background ?? (input.backgroundChar !== undefined ? "char" : "opaque"),
        input.backgroundChar
      ),
      ...buildShapeColorFields({
        color: input.color,
        borderColor: input.borderColor,
        backgroundColor: input.backgroundColor,
      }),
      ...buildShadowFields(input.shadow),
      position_refs: [
        anchorId,
        centerAnchorId,
        sideAnchorIds.top,
        sideAnchorIds.bottom,
        sideAnchorIds.left,
        sideAnchorIds.right,
      ],
      subshape_refs: [],
    },
  ];

  const overlayShapeIds: string[] = [];
  if (input.text.length > 0) {
    const lbl = buildCenterAnchoredLabel({
      docId,
      centerAnchorId,
      ownerName: input.name,
      text: input.text,
      font: input.font,
      textAlignment: input.textAlignment,
      textColor: input.textColor,
    });
    objects.push(...lbl.objects);
    overlayShapeIds.push(lbl.labelId);
  }

  return { objectId: diamondId, sideAnchorIds, overlayShapeIds, objects };
}

export interface BuiltEllipseInput {
  readonly name: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly bordered?: boolean;
  readonly borderChar?: string;
  readonly background?: BackgroundTypeName;
  readonly backgroundChar?: string;
  readonly color?: string;
  readonly borderColor?: string;
  readonly backgroundColor?: string;
  readonly textColor?: string;
  readonly shadow?: ShadowSpec;
  readonly font?: string;
  readonly textAlignment?: TextAlignmentName;
}

export function buildEllipseObjects(docId: string, input: BuiltEllipseInput): BuiltRectResult {
  const ellipseId = newUuid();
  const anchorId = newUuid();
  const modelTextId = newUuid();
  const centerAnchorId = newUuid();
  const sideAnchorIds: Record<Side, string> = {
    top: newUuid(),
    left: newUuid(),
    right: newUuid(),
    bottom: newUuid(),
  };

  const objects: MonoJsonObject[] = [
    {
      doc_ref: docId,
      object_id: anchorId,
      point: formatPoint(input.x, input.y),
      type_id: TYPE_ID.POINT,
    },
    {
      doc_ref: docId,
      object_id: centerAnchorId,
      rect_position: RECT_POSITION_CENTER,
      position_flags: 1,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.top,
      rect_position: RECT_POSITION_BY_SIDE.top,
      position_flags: 1,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.left,
      rect_position: RECT_POSITION_BY_SIDE.left,
      position_flags: 1,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.right,
      rect_position: RECT_POSITION_BY_SIDE.right,
      position_flags: 1,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      doc_ref: docId,
      object_id: sideAnchorIds.bottom,
      rect_position: RECT_POSITION_BY_SIDE.bottom,
      position_flags: 1,
      type_id: TYPE_ID.RECT_POSITION,
    },
    {
      // Keep native model_text_ref disabled so text renders identically in both CLI and Monodraw.app
      // via the center-anchored label below (HTEllipseShape._textRect skips text in headless CLI).
      doc_ref: docId,
      object_id: modelTextId,
      type_id: TYPE_ID.TEXT,
      enabled: false,
      text: "",
    },
    {
      doc_ref: docId,
      object_id: ellipseId,
      type_id: TYPE_ID.ELLIPSE,
      shape_type: SHAPE_TYPE.ELLIPSE,
      name: input.name,
      origin: "0,0",
      frame_anchor_ref: anchorId,
      frame_corner: 1,
      frame_offset: "0,0",
      frame_size: formatPoint(input.width, input.height),
      model_text_ref: modelTextId,
      text_container_control: 0.5,
      ...(input.borderChar !== undefined ? { border_tixel: input.borderChar } : {}),
      rectangular_border_enabled: input.bordered !== false,
      ...buildBackgroundFields(
        input.background ?? (input.backgroundChar !== undefined ? "char" : "opaque"),
        input.backgroundChar
      ),
      ...buildShapeColorFields({
        color: input.color,
        borderColor: input.borderColor,
        backgroundColor: input.backgroundColor,
      }),
      ...buildShadowFields(input.shadow),
      position_refs: [
        anchorId,
        centerAnchorId,
        sideAnchorIds.top,
        sideAnchorIds.left,
        sideAnchorIds.right,
        sideAnchorIds.bottom,
      ],
      subshape_refs: [],
    },
  ];

  const overlayShapeIds: string[] = [];
  if (input.text.length > 0) {
    const lbl = buildCenterAnchoredLabel({
      docId,
      centerAnchorId,
      ownerName: input.name,
      text: input.text,
      font: input.font,
      textAlignment: input.textAlignment,
      textColor: input.textColor,
    });
    objects.push(...lbl.objects);
    overlayShapeIds.push(lbl.labelId);
  }

  return { objectId: ellipseId, sideAnchorIds, overlayShapeIds, objects };
}

export interface BuiltTriangleInput {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly orientation: TriangleOrientationName;
  readonly length: number;
  readonly color?: string;
  readonly shadow?: ShadowSpec;
}

export function buildTriangleObjects(docId: string, input: BuiltTriangleInput): BuiltShapeResult {
  const triId = newUuid();
  const { effectiveLength } = computeTriangleSize(input.orientation, input.length);
  let originX = input.x;
  let originY = input.y;
  if (input.orientation === "up") {
    originY = input.y + effectiveLength / 2 - 1;
  } else if (input.orientation === "left") {
    originX = input.x + effectiveLength / 2;
  }

  const obj: MonoJsonObject = {
    doc_ref: docId,
    object_id: triId,
    type_id: TYPE_ID.TRIANGLE,
    shape_type: SHAPE_TYPE.TRIANGLE,
    name: input.name,
    origin: "0,0",
    triangle: {
      type: TRIANGLE_ORIENTATION_TO_CODE[input.orientation],
      origin_x: originX,
      origin_y: originY,
      length: effectiveLength,
    },
    ...(input.color !== undefined ? { content_color: parseHexColorToTixelColor(input.color) } : {}),
    ...buildShadowFields(input.shadow),
    position_refs: [],
    subshape_refs: [],
  };
  return { objectId: triId, objects: [obj] };
}

export interface BuiltGroupInput {
  readonly objectId?: string;
  readonly name: string;
  readonly allowSubshapeSelection?: boolean;
  readonly subshapeRefs: readonly string[];
}

export function buildGroupObjects(docId: string, input: BuiltGroupInput): BuiltShapeResult {
  const groupId = input.objectId ?? newUuid();
  const obj: MonoJsonObject = {
    doc_ref: docId,
    object_id: groupId,
    type_id: TYPE_ID.GROUP,
    shape_type: SHAPE_TYPE.GROUP,
    name: input.name,
    origin: "0,0",
    subshape_selection: input.allowSubshapeSelection ?? true,
    position_refs: [],
    subshape_refs: [...input.subshapeRefs],
  };
  return { objectId: groupId, objects: [obj] };
}

export type BuiltLineEndpoint =
  | { readonly kind: "anchor"; readonly anchorId: string }
  | { readonly kind: "point"; readonly x: number; readonly y: number }
  | { readonly kind: "lineTap"; readonly targetLineIndex: number; readonly rel: number }
  | { readonly kind: "existingLineTap"; readonly targetLineObjectId: string; readonly rel: number };

export interface BuiltLineInput {
  readonly objectId?: string;
  readonly name: string;
  readonly start: BuiltLineEndpoint;
  readonly end: BuiltLineEndpoint;
  readonly waypoints?: readonly GridPoint[];
  readonly startArrow?: boolean;
  readonly endArrow?: boolean;
  readonly startHead?: HeadTypeName;
  readonly endHead?: HeadTypeName;
  readonly startHeadChar?: string;
  readonly endHeadChar?: string;
  readonly headNotation?: HeadNotationName;
  readonly color?: string;
  readonly lineStyle?: LineStyleName;
  readonly lineType?: LineTypeName;
  readonly dashed?: boolean;
  readonly dash?: DashPattern;
  readonly direction?: 1 | 2;
  /** Live type_id: 24 attachment objects owned by this line (populated before serialization). */
  readonly extraPositionRefs?: readonly string[];
}

export interface BuiltLineResult {
  readonly objectId: string;
  readonly objects: MonoJsonObject[];
}

export function resolveHeadCode(
  head: HeadTypeName | undefined,
  arrowFallback: boolean | undefined
): number {
  if (head !== undefined) {
    return HEAD_TYPE_TO_CODE[head];
  }
  return arrowFallback ? HEAD_TYPE.ARROW : HEAD_TYPE.NONE;
}

export function buildLineObjects(docId: string, input: BuiltLineInput): BuiltLineResult {
  const lineId = input.objectId ?? newUuid();
  const tixmapId = newUuid();
  const objects: MonoJsonObject[] = [
    {
      doc_ref: docId,
      object_id: tixmapId,
      type_id: TYPE_ID.TIXELS,
    },
  ];

  const positionRefs: string[] = [...(input.extraPositionRefs ?? [])];
  const segmentEndRefs: string[] = [];
  const segmentRefs: string[] = [];

  const startHeadCode = resolveHeadCode(
    input.startHead,
    input.startArrow || (input.startHeadChar !== undefined && input.startHeadChar.length > 0)
  );
  const endHeadCode = resolveHeadCode(
    input.endHead,
    input.endArrow || (input.endHeadChar !== undefined && input.endHeadChar.length > 0)
  );

  const endpoints: Array<{ ep: BuiltLineEndpoint; headCode: number }> = [
    { ep: input.start, headCode: startHeadCode },
    ...(input.waypoints ?? []).map((wp) => ({
      ep: { kind: "point" as const, x: wp.x, y: wp.y },
      headCode: HEAD_TYPE.NONE,
    })),
    { ep: input.end, headCode: endHeadCode },
  ];

  for (const { ep, headCode } of endpoints) {
    let targetPosRef: string;
    if (ep.kind === "anchor") {
      targetPosRef = ep.anchorId;
    } else if (ep.kind === "point") {
      const ptId = newUuid();
      objects.push({
        doc_ref: docId,
        object_id: ptId,
        point: formatPoint(ep.x, ep.y),
        type_id: TYPE_ID.POINT,
      });
      positionRefs.push(ptId);
      targetPosRef = ptId;
    } else {
      throw new Error(
        `Unresolved lineTap endpoint on line "${input.name}"; materialize type_id: 24 attachment anchors before calling buildLineObjects.`
      );
    }

    const endId = newUuid();
    objects.push({
      doc_ref: docId,
      object_id: endId,
      position_ref: targetPosRef,
      type_id: TYPE_ID.LINE_END,
      ...(headCode !== HEAD_TYPE.NONE ? { head_type: headCode } : {}),
    });
    positionRefs.push(endId);
    segmentEndRefs.push(endId);
  }

  for (let i = 0; i < segmentEndRefs.length - 1; i++) {
    const segId = newUuid();
    objects.push({
      doc_ref: docId,
      object_id: segId,
      direction: input.direction ?? 1,
      type_id: TYPE_ID.SEGMENT,
    });
    segmentRefs.push(segId);
  }

  const impliedDashed =
    input.lineStyle === "dashed-light" || input.lineStyle === "dashed-heavy";
  const wantDash =
    input.dashed === false
      ? false
      : Boolean(input.dash || input.dashed || impliedDashed);

  const lineExtra: Record<string, unknown> = {};
  if (input.lineStyle !== undefined) {
    lineExtra.line_style = LINE_STYLE_TO_CODE[input.lineStyle];
  }
  if (input.lineType !== undefined) {
    lineExtra.line_type = LINE_TYPE_TO_CODE[input.lineType];
  }
  if (input.headNotation !== undefined) {
    lineExtra.head_notation = HEAD_NOTATION_TO_CODE[input.headNotation];
  }
  if (input.color !== undefined) {
    lineExtra.content_color = parseHexColorToTixelColor(input.color);
  }
  if (input.startHeadChar !== undefined) {
    lineExtra.line_head_start_tixel = input.startHeadChar;
  }
  if (input.endHeadChar !== undefined) {
    lineExtra.line_head_end_tixel = input.endHeadChar;
  }
  if (wantDash) {
    const d = input.dash ?? { painted: 2, unpainted: 1, offset: 0 };
    lineExtra.line_dash_enabled = true;
    lineExtra.line_dash = { p: d.painted, u: d.unpainted, o: d.offset };
  } else if (input.dashed === false) {
    lineExtra.line_dash_enabled = false;
  }

  objects.push({
    content_tixmap_ref: tixmapId,
    doc_ref: docId,
    name: input.name,
    object_id: lineId,
    position_refs: positionRefs,
    segment_end_refs: segmentEndRefs,
    segment_refs: segmentRefs,
    type_id: TYPE_ID.LINE,
    ...lineExtra,
  });

  return { objectId: lineId, objects };
}

export function buildLineAttachmentObject(params: {
  readonly docId: string;
  readonly rel: number;
  readonly pointIndex?: number;
}): { readonly attachmentId: string; readonly object: MonoJsonObject } {
  const attachmentId = newUuid();
  return {
    attachmentId,
    object: {
      doc_ref: params.docId,
      object_id: attachmentId,
      type_id: TYPE_ID.LINE_ATTACHMENT,
      line_pt_idx: params.pointIndex ?? -1,
      line_pt_rel: Math.max(0, Math.min(1, params.rel)),
    },
  };
}

export function buildMonoJsonDocument(params: {
  readonly canvasName: string;
  readonly docId?: string;
  readonly canvasId?: string;
  readonly rectCount: number;
  readonly lineCount: number;
  readonly subshapeRefs: readonly string[];
  readonly objects: readonly MonoJsonObject[];
}): MonoJsonDocument {
  const docId = params.docId ?? newUuid();
  const canvasId = params.canvasId ?? newUuid();

  const docObj: MonoJsonObject = {
    canvas_refs: [canvasId],
    object_id: docId,
    shape_seq_numbers: {
      "1": 1,
      "2": Math.max(1, params.rectCount),
      "4": Math.max(1, params.lineCount),
      "6": 1,
    },
    type_id: TYPE_ID.DOCUMENT,
  };

  const canvasObj: MonoJsonObject = {
    doc_ref: docId,
    name: params.canvasName,
    object_id: canvasId,
    subshape_refs: [...params.subshapeRefs],
    type_id: TYPE_ID.CANVAS,
  };

  return {
    header: { v: 5 },
    object_list: [docObj, ...params.objects, canvasObj],
  };
}
