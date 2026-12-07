import {
  addPoints,
  BACKGROUND_TYPE_BY_CODE,
  BORDER_STYLE_BY_CODE,
  compactFigletFontName,
  formatTixelColorToHex,
  HEAD_NOTATION_BY_CODE,
  HEAD_TYPE_BY_CODE,
  LINE_STYLE_BY_CODE,
  LINE_TYPE_BY_CODE,
  parseMonoJson,
  parsePoint,
  SHADOW_INTENSITY_BY_CODE,
  SIDE_BY_DIAMOND_POSITION,
  SIDE_BY_RECT_POSITION,
  TEXT_ALIGNMENT_BY_CODE,
  TEXT_POSITION_BY_CODE,
  TRIANGLE_ORIENTATION_BY_CODE,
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
  type ShadowIntensityName,
  type Side,
  type TextAlignmentName,
  type TextPositionName,
  type TriangleOrientationName,
} from "../schema/monojson.js";
import type { BorderCharsSpec, DashPattern, NodeKind, ShadowSpec } from "../schema/spec.js";
import { computeTriangleSize } from "./display-width.js";

const KNOWN_TYPE_IDS = new Set<number>(Object.values(TYPE_ID));

export interface ParsedShape {
  readonly objectId: string;
  readonly typeId: number;
  readonly kind: NodeKind;
  readonly name: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly bordered: boolean;
  readonly topAligned: boolean;
  readonly isContainer: boolean;
  readonly anchorPointId: string | undefined;
  readonly modelTextId: string | undefined;
  /** Companion centered label rect (if a diamond/ellipse owns one via center anchor). */
  readonly labelRectId?: string;
  readonly sideAnchorIds: Partial<Record<Side, string>>;
  readonly originOffset: GridPoint;
  readonly groupId?: string;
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
  readonly radius?: number;
  readonly orientation?: TriangleOrientationName;
  readonly length?: number;
}

/** Backwards-compatible alias for v1 callers. */
export type ParsedRect = ParsedShape;

export interface ParsedGroup {
  readonly objectId: string;
  readonly name: string;
  readonly allowSubshapeSelection: boolean;
  readonly parentGroupId?: string;
  readonly memberIds: readonly string[];
}

export type ParsedLineEndpoint =
  | { readonly kind: "rect"; readonly rectId: string; readonly rectName: string; readonly side: Side }
  | { readonly kind: "point"; readonly x: number; readonly y: number; readonly pointId: string }
  | {
      readonly kind: "line";
      readonly lineId: string;
      readonly rel: number;
      readonly pointIndex?: number;
      readonly attachmentId: string;
    }
  | { readonly kind: "unknown"; readonly refId: string };

export interface ParsedLine {
  readonly objectId: string;
  readonly name: string;
  readonly originOffset: GridPoint;
  readonly groupId?: string;
  readonly start: ParsedLineEndpoint;
  readonly end: ParsedLineEndpoint;
  readonly startArrow: boolean;
  readonly endArrow: boolean;
  readonly startHead: HeadTypeName;
  readonly endHead: HeadTypeName;
  readonly startHeadChar?: string;
  readonly endHeadChar?: string;
  readonly headNotation?: HeadNotationName;
  readonly lineStyle?: LineStyleName;
  readonly lineType?: LineTypeName;
  readonly dashed?: boolean;
  readonly dash?: DashPattern;
  readonly color?: string;
  readonly waypoints: readonly GridPoint[];
  readonly segmentEndIds: readonly string[];
  readonly segmentIds: readonly string[];
}

export interface ParsedDocument {
  readonly docId: string;
  readonly canvasId: string;
  readonly canvasName: string;
  readonly subshapeRefs: readonly string[];
  readonly groups: readonly ParsedGroup[];
  readonly rects: readonly ParsedShape[];
  readonly lines: readonly ParsedLine[];
  readonly unknownObjectCount: number;
  readonly raw: MonoJsonDocument;
}

export interface DiagramSummary {
  readonly canvasName: string;
  readonly groups?: readonly {
    readonly objectId: string;
    readonly name: string;
    readonly parent?: string;
    readonly members: readonly string[];
  }[];
  readonly containers: readonly {
    readonly objectId: string;
    readonly name: string;
    readonly text: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly children: readonly string[];
    readonly borderStyle?: BorderStyleName;
    readonly borderChars?: BorderCharsSpec;
    readonly dashed?: boolean;
    readonly color?: string;
    readonly borderColor?: string;
    readonly backgroundColor?: string;
    readonly textColor?: string;
    readonly shadow?: ShadowSpec;
    readonly group?: string;
  }[];
  readonly nodes: readonly {
    readonly objectId: string;
    readonly name: string;
    readonly text: string;
    readonly kind: NodeKind;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly container?: string;
    readonly group?: string;
    readonly borderStyle?: BorderStyleName;
    readonly borderChars?: BorderCharsSpec;
    readonly borderChar?: string;
    readonly dashed?: boolean;
    readonly background?: BackgroundTypeName;
    readonly color?: string;
    readonly borderColor?: string;
    readonly backgroundColor?: string;
    readonly textColor?: string;
    readonly shadow?: ShadowSpec;
    readonly font?: string;
    readonly radius?: number;
    readonly orientation?: TriangleOrientationName;
  }[];
  readonly edges: readonly {
    readonly objectId: string;
    readonly name: string;
    readonly from: string;
    readonly fromSide?: Side;
    readonly to: string;
    readonly toSide?: Side;
    readonly startArrow: boolean;
    readonly endArrow: boolean;
    readonly startHead?: HeadTypeName;
    readonly endHead?: HeadTypeName;
    readonly startHeadChar?: string;
    readonly endHeadChar?: string;
    readonly headNotation?: HeadNotationName;
    readonly lineStyle?: LineStyleName;
    readonly lineType?: LineTypeName;
    readonly dashed?: boolean;
    readonly color?: string;
    readonly group?: string;
  }[];
  readonly unknownObjectCount: number;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function parseDashDict(raw: unknown): DashPattern | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const d = raw as Record<string, unknown>;
  const p = asNumber(d.p);
  const u = asNumber(d.u);
  const o = asNumber(d.o) ?? 0;
  if (p !== undefined && u !== undefined && p >= 1 && u >= 1) {
    return { painted: Math.round(p), unpainted: Math.round(u), offset: Math.round(o) };
  }
  return undefined;
}

function parseShadow(obj: MonoJsonObject): ShadowSpec | undefined {
  if (obj.shadow_enabled !== true) return undefined;
  const intensityCode = asNumber(obj.shadow_intensity);
  const intensity: ShadowIntensityName =
    (intensityCode !== undefined ? SHADOW_INTENSITY_BY_CODE[intensityCode] : undefined) ?? "low";
  const offset = parsePoint(asString(obj.shadow_offset));
  const tixel = asString(obj.shadow_tixel);
  const color = formatTixelColorToHex(asNumber(obj.shadow_color));
  return {
    enabled: true,
    intensity,
    offsetX: offset.x,
    offsetY: offset.y,
    ...(tixel ? { char: tixel } : {}),
    ...(color ? { color } : {}),
  };
}

function parseShapeColors(obj: MonoJsonObject): {
  readonly color?: string;
  readonly borderColor?: string;
  readonly backgroundColor?: string;
} {
  const color = formatTixelColorToHex(asNumber(obj.content_color));
  const borderColor = formatTixelColorToHex(asNumber(obj.mps_border_color));
  const backgroundColor = formatTixelColorToHex(asNumber(obj.mps_bckg_color));
  return {
    ...(color ? { color } : {}),
    ...(borderColor ? { borderColor } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
  };
}

function parseRectBorderChars(obj: MonoJsonObject): BorderCharsSpec | undefined {
  const out: Record<string, string> = {};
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
  for (const [key, field] of map) {
    const val = asString(obj[field]);
    if (val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? (out as BorderCharsSpec) : undefined;
}

function parseDiamondBorderChars(obj: MonoJsonObject): BorderCharsSpec | undefined {
  const out: Record<string, string> = {};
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
  for (const [key, field] of map) {
    const val = asString(obj[field]);
    if (val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? (out as BorderCharsSpec) : undefined;
}

function parseBackground(obj: MonoJsonObject): {
  readonly background?: BackgroundTypeName;
  readonly backgroundChar?: string;
} {
  if (obj.background_enabled === false) {
    return { background: "none" };
  }
  const code = asNumber(obj.background_type);
  const bg = code !== undefined ? BACKGROUND_TYPE_BY_CODE[code] : undefined;
  const ch = asString(obj.background_tixel);
  return {
    ...(bg && bg !== "opaque" ? { background: bg } : {}),
    ...(ch ? { backgroundChar: ch } : {}),
  };
}

function rectContains(outer: ParsedShape, inner: ParsedShape): boolean {
  if (outer.objectId === inner.objectId) return false;
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function parseDocument(rawInput: unknown): ParsedDocument {
  const raw = parseMonoJson(rawInput);
  const byId = new Map<string, MonoJsonObject>();
  let unknownObjectCount = 0;

  for (const obj of raw.object_list) {
    byId.set(obj.object_id, obj);
    if (!KNOWN_TYPE_IDS.has(obj.type_id)) {
      unknownObjectCount += 1;
    }
  }

  const docObj = raw.object_list.find((o) => o.type_id === TYPE_ID.DOCUMENT);
  if (!docObj) {
    throw new Error("Invalid .monojson: missing Document object (type_id: 0).");
  }
  const canvasRefs = asStringArray(docObj.canvas_refs);
  const canvasObj =
    (canvasRefs[0] ? byId.get(canvasRefs[0]) : undefined) ??
    raw.object_list.find((o) => o.type_id === TYPE_ID.CANVAS);
  if (!canvasObj) {
    throw new Error("Invalid .monojson: missing Canvas object (type_id: 1).");
  }

  const subshapeRefs = asStringArray(canvasObj.subshape_refs);

  // Traverse canvas + native groups to compute accumulated origin offsets, group ownership, and z-order
  const shapeOrder = new Map<string, number>();
  const parentGroupByShapeId = new Map<string, string>();
  const ancestorOriginByShapeId = new Map<string, GridPoint>();
  const groups: ParsedGroup[] = [];
  let orderCounter = 0;

  const walkTree = (
    refs: readonly string[],
    parentGroupId: string | undefined,
    accumOrigin: GridPoint
  ): void => {
    for (const refId of refs) {
      if (shapeOrder.has(refId)) continue;
      shapeOrder.set(refId, orderCounter++);
      if (parentGroupId) {
        parentGroupByShapeId.set(refId, parentGroupId);
      }
      ancestorOriginByShapeId.set(refId, accumOrigin);
      const obj = byId.get(refId);
      if (!obj) continue;
      if (obj.type_id === TYPE_ID.GROUP) {
        const gOrigin = addPoints(accumOrigin, parsePoint(asString(obj.origin)));
        const members = asStringArray(obj.subshape_refs);
        groups.push({
          objectId: obj.object_id,
          name: asString(obj.name) ?? obj.object_id,
          allowSubshapeSelection: obj.subshape_selection !== false,
          ...(parentGroupId ? { parentGroupId } : {}),
          memberIds: members,
        });
        walkTree(members, obj.object_id, gOrigin);
      }
    }
  };
  walkTree(subshapeRefs, undefined, { x: 0, y: 0 });

  // Identify center anchors owned by diamonds (type_id 22 dpos=1) or ellipses (type_id 12 rect_position=5)
  // so companion centered text labels are folded into their parent shape cleanly.
  const centerOwnerByAnchorId = new Map<string, string>();
  for (const obj of raw.object_list) {
    if (obj.type_id === TYPE_ID.DIAMOND) {
      for (const pid of asStringArray(obj.position_refs)) {
        const pObj = byId.get(pid);
        if (pObj?.type_id === TYPE_ID.DIAMOND_POSITION && asNumber(pObj.dpos) === 1) {
          centerOwnerByAnchorId.set(pid, obj.object_id);
        }
      }
    } else if (obj.type_id === TYPE_ID.ELLIPSE) {
      for (const pid of asStringArray(obj.position_refs)) {
        const pObj = byId.get(pid);
        if (pObj?.type_id === TYPE_ID.RECT_POSITION && asNumber(pObj.rect_position) === 5) {
          centerOwnerByAnchorId.set(pid, obj.object_id);
        }
      }
    }
  }

  // Detect companion centered labels attached to diamond/ellipse center anchors
  const companionLabelByOwnerId = new Map<
    string,
    { readonly rectId: string; readonly modelTextId: string | undefined; readonly textObj: MonoJsonObject | undefined }
  >();
  const companionLabelRectIds = new Set<string>();
  for (const obj of raw.object_list) {
    if (obj.type_id !== TYPE_ID.RECT) continue;
    if (obj.rectangular_border_enabled !== false) continue;
    const anchorRef = asString(obj.frame_anchor_ref);
    if (!anchorRef) continue;
    const ownerId = centerOwnerByAnchorId.get(anchorRef);
    if (ownerId && !companionLabelByOwnerId.has(ownerId)) {
      const modelTextId = asString(obj.model_text);
      companionLabelByOwnerId.set(ownerId, {
        rectId: obj.object_id,
        modelTextId,
        textObj: modelTextId ? byId.get(modelTextId) : undefined,
      });
      companionLabelRectIds.add(obj.object_id);
    }
  }

  // Map anchor position object_id -> owning shape + side, and line_attachment -> owning line
  const shapeAnchorOwner = new Map<string, { rectId: string; rectName: string; side: Side }>();
  const lineAttachOwner = new Map<string, { lineId: string; rel: number; pointIndex?: number }>();

  const preliminaryShapes: ParsedShape[] = [];
  for (const obj of raw.object_list) {
    const ancestorOrigin = ancestorOriginByShapeId.get(obj.object_id) ?? { x: 0, y: 0 };
    const groupId = parentGroupByShapeId.get(obj.object_id);

    if (obj.type_id === TYPE_ID.RECT) {
      if (companionLabelRectIds.has(obj.object_id)) continue;

      const anchorId = asString(obj.frame_anchor_ref);
      const anchorObj = anchorId ? byId.get(anchorId) : undefined;
      const anchorPt = parsePoint(asString(anchorObj?.point));
      const originOffset = parsePoint(asString(obj.origin));
      const topLeft = addPoints(addPoints(anchorPt, originOffset), ancestorOrigin);
      const size = parsePoint(asString(obj.frame_size));
      const modelTextId = asString(obj.model_text);
      const textObj = modelTextId ? byId.get(modelTextId) : undefined;
      const text = asString(textObj?.text) ?? "";
      const posCode = asNumber(textObj?.position);
      const alignCode = asNumber(textObj?.alignment);
      const topAligned = posCode === 0;
      const bordered = obj.rectangular_border_enabled !== false;
      const font = compactFigletFontName(asString(textObj?.letter_font_id));
      const name = asString(obj.name) ?? text.replace(/\n/g, " ") ?? obj.object_id;

      const borderCode = asNumber(obj.rectangular_border);
      const borderStyle =
        borderCode !== undefined ? BORDER_STYLE_BY_CODE[borderCode] : undefined;
      // MonodrawCore quirk: border_dash is boolean, border_dash_enabled is {p, u, o}.
      const dashed = asBoolean(obj.border_dash) === true;
      const borderDash = dashed ? parseDashDict(obj.border_dash_enabled) : undefined;
      const borderChars = parseRectBorderChars(obj);
      const colors = parseShapeColors(obj);
      const textColor = formatTixelColorToHex(asNumber(textObj?.color));
      const bg = parseBackground(obj);
      const shadow = parseShadow(obj);

      const sideAnchorIds: Partial<Record<Side, string>> = {};
      for (const pid of asStringArray(obj.position_refs)) {
        const pObj = byId.get(pid);
        if (pObj?.type_id === TYPE_ID.RECT_POSITION) {
          const rp = asNumber(pObj.rect_position);
          const side = rp !== undefined ? SIDE_BY_RECT_POSITION[rp] : undefined;
          if (side) {
            sideAnchorIds[side] = pid;
            shapeAnchorOwner.set(pid, { rectId: obj.object_id, rectName: name, side });
          }
        }
      }

      const kind: NodeKind = font && !bordered ? "banner" : bordered ? "box" : "label";

      preliminaryShapes.push({
        objectId: obj.object_id,
        typeId: obj.type_id,
        kind,
        name,
        text,
        x: topLeft.x,
        y: topLeft.y,
        width: size.x,
        height: size.y,
        bordered,
        topAligned,
        isContainer: false,
        anchorPointId: anchorId,
        modelTextId,
        sideAnchorIds,
        originOffset,
        ...(groupId ? { groupId } : {}),
        ...(borderStyle && borderStyle !== "single-light" ? { borderStyle } : {}),
        ...(borderChars ? { borderChars } : {}),
        ...(dashed ? { dashed: true } : {}),
        ...(borderDash ? { borderDash } : {}),
        ...bg,
        ...colors,
        ...(textColor ? { textColor } : {}),
        ...(shadow ? { shadow } : {}),
        ...(font ? { font } : {}),
        ...(alignCode !== undefined && TEXT_ALIGNMENT_BY_CODE[alignCode]
          ? { textAlignment: TEXT_ALIGNMENT_BY_CODE[alignCode] }
          : {}),
        ...(posCode !== undefined && TEXT_POSITION_BY_CODE[posCode]
          ? { textPosition: TEXT_POSITION_BY_CODE[posCode] }
          : {}),
      });
    } else if (obj.type_id === TYPE_ID.DIAMOND) {
      const anchorId = asString(obj.anchor_point);
      const anchorObj = anchorId ? byId.get(anchorId) : undefined;
      const anchorPt = parsePoint(asString(anchorObj?.point));
      const originOffset = parsePoint(asString(obj.origin));
      const center = addPoints(addPoints(anchorPt, originOffset), ancestorOrigin);
      const radius = Math.max(1, Math.round(asNumber(obj.radius) ?? 3));
      const size = radius * 2 + 1;
      const companion = companionLabelByOwnerId.get(obj.object_id);
      const text = asString(companion?.textObj?.text) ?? "";
      const font = compactFigletFontName(asString(companion?.textObj?.letter_font_id));
      const alignCode = asNumber(companion?.textObj?.alignment);
      const name = asString(obj.name) ?? text.replace(/\n/g, " ") ?? obj.object_id;
      const bordered = obj.rectangular_border_enabled !== false;
      const borderChars = parseDiamondBorderChars(obj);
      const colors = parseShapeColors(obj);
      const textColor = formatTixelColorToHex(asNumber(companion?.textObj?.color));
      const bg = parseBackground(obj);
      const shadow = parseShadow(obj);

      const sideAnchorIds: Partial<Record<Side, string>> = {};
      for (const pid of asStringArray(obj.position_refs)) {
        const pObj = byId.get(pid);
        if (pObj?.type_id === TYPE_ID.DIAMOND_POSITION) {
          const dpos = asNumber(pObj.dpos);
          const side = dpos !== undefined ? SIDE_BY_DIAMOND_POSITION[dpos] : undefined;
          if (side) {
            sideAnchorIds[side] = pid;
            shapeAnchorOwner.set(pid, { rectId: obj.object_id, rectName: name, side });
          }
        }
      }

      preliminaryShapes.push({
        objectId: obj.object_id,
        typeId: obj.type_id,
        kind: "diamond",
        name,
        text,
        x: center.x - radius,
        y: center.y - radius,
        width: size,
        height: size,
        bordered,
        topAligned: false,
        isContainer: false,
        anchorPointId: anchorId,
        modelTextId: companion?.modelTextId,
        ...(companion ? { labelRectId: companion.rectId } : {}),
        sideAnchorIds,
        originOffset,
        radius,
        ...(groupId ? { groupId } : {}),
        ...(borderChars ? { borderChars } : {}),
        ...bg,
        ...colors,
        ...(textColor ? { textColor } : {}),
        ...(shadow ? { shadow } : {}),
        ...(font ? { font } : {}),
        ...(alignCode !== undefined && TEXT_ALIGNMENT_BY_CODE[alignCode]
          ? { textAlignment: TEXT_ALIGNMENT_BY_CODE[alignCode] }
          : {}),
      });
    } else if (obj.type_id === TYPE_ID.ELLIPSE) {
      const anchorId = asString(obj.frame_anchor_ref);
      const anchorObj = anchorId ? byId.get(anchorId) : undefined;
      const anchorPt = parsePoint(asString(anchorObj?.point));
      const originOffset = parsePoint(asString(obj.origin));
      const topLeft = addPoints(addPoints(anchorPt, originOffset), ancestorOrigin);
      const size = parsePoint(asString(obj.frame_size));
      const companion = companionLabelByOwnerId.get(obj.object_id);
      const nativeTextId = asString(obj.model_text_ref);
      const nativeTextObj = nativeTextId ? byId.get(nativeTextId) : undefined;
      const activeTextObj = companion?.textObj ?? nativeTextObj;
      const text = asString(activeTextObj?.text) ?? "";
      const font = compactFigletFontName(asString(activeTextObj?.letter_font_id));
      const alignCode = asNumber(activeTextObj?.alignment);
      const name = asString(obj.name) ?? text.replace(/\n/g, " ") ?? obj.object_id;
      const bordered = obj.rectangular_border_enabled !== false;
      const borderChar = asString(obj.border_tixel);
      const colors = parseShapeColors(obj);
      const textColor = formatTixelColorToHex(asNumber(activeTextObj?.color));
      const bg = parseBackground(obj);
      const shadow = parseShadow(obj);

      const sideAnchorIds: Partial<Record<Side, string>> = {};
      for (const pid of asStringArray(obj.position_refs)) {
        const pObj = byId.get(pid);
        if (pObj?.type_id === TYPE_ID.RECT_POSITION) {
          const rp = asNumber(pObj.rect_position);
          const side = rp !== undefined ? SIDE_BY_RECT_POSITION[rp] : undefined;
          if (side) {
            sideAnchorIds[side] = pid;
            shapeAnchorOwner.set(pid, { rectId: obj.object_id, rectName: name, side });
          }
        }
      }

      preliminaryShapes.push({
        objectId: obj.object_id,
        typeId: obj.type_id,
        kind: "ellipse",
        name,
        text,
        x: topLeft.x,
        y: topLeft.y,
        width: size.x,
        height: size.y,
        bordered,
        topAligned: false,
        isContainer: false,
        anchorPointId: anchorId,
        modelTextId: companion?.modelTextId ?? nativeTextId,
        ...(companion ? { labelRectId: companion.rectId } : {}),
        sideAnchorIds,
        originOffset,
        ...(groupId ? { groupId } : {}),
        ...(borderChar ? { borderChar } : {}),
        ...bg,
        ...colors,
        ...(textColor ? { textColor } : {}),
        ...(shadow ? { shadow } : {}),
        ...(font ? { font } : {}),
        ...(alignCode !== undefined && TEXT_ALIGNMENT_BY_CODE[alignCode]
          ? { textAlignment: TEXT_ALIGNMENT_BY_CODE[alignCode] }
          : {}),
      });
    } else if (obj.type_id === TYPE_ID.TRIANGLE) {
      const originOffset = parsePoint(asString(obj.origin));
      const triRaw = obj.triangle as Record<string, unknown> | undefined;
      const typeCode = asNumber(triRaw?.type) ?? 0;
      const orientation: TriangleOrientationName =
        TRIANGLE_ORIENTATION_BY_CODE[typeCode] ?? "up";
      const ox = asNumber(triRaw?.origin_x) ?? 0;
      const oy = asNumber(triRaw?.origin_y) ?? 0;
      const rawLen = asNumber(triRaw?.length) ?? 6;
      const { width, height, effectiveLength } = computeTriangleSize(orientation, rawLen);
      const basePt = addPoints(addPoints({ x: ox, y: oy }, originOffset), ancestorOrigin);
      const topLeftX = orientation === "left" ? basePt.x - effectiveLength / 2 : basePt.x;
      const topLeftY = orientation === "up" ? basePt.y - (effectiveLength / 2 - 1) : basePt.y;
      const name = asString(obj.name) ?? obj.object_id;
      const color = formatTixelColorToHex(asNumber(obj.content_color));
      const shadow = parseShadow(obj);

      preliminaryShapes.push({
        objectId: obj.object_id,
        typeId: obj.type_id,
        kind: "triangle",
        name,
        text: "",
        x: topLeftX,
        y: topLeftY,
        width,
        height,
        bordered: true,
        topAligned: false,
        isContainer: false,
        anchorPointId: undefined,
        modelTextId: undefined,
        sideAnchorIds: {},
        originOffset,
        orientation,
        length: effectiveLength,
        ...(groupId ? { groupId } : {}),
        ...(color ? { color } : {}),
        ...(shadow ? { shadow } : {}),
      });
    }
  }

  preliminaryShapes.sort((a, b) => {
    const oa = shapeOrder.get(a.objectId) ?? Number.MAX_SAFE_INTEGER;
    const ob = shapeOrder.get(b.objectId) ?? Number.MAX_SAFE_INTEGER;
    return oa - ob;
  });

  // Detect containers: bordered rectangular boxes that enclose at least one other shape (or topAligned large frames)
  const rects: ParsedShape[] = preliminaryShapes.map((shape) => {
    if (shape.typeId !== TYPE_ID.RECT) return shape;
    const enclosesAnother =
      shape.bordered && preliminaryShapes.some((other) => rectContains(shape, other));
    return {
      ...shape,
      isContainer: enclosesAnother || (shape.bordered && shape.topAligned && shape.height >= 6),
    };
  });

  // Register line attachments (type_id: 24)
  for (const obj of raw.object_list) {
    if (obj.type_id !== TYPE_ID.LINE) continue;
    for (const pid of asStringArray(obj.position_refs)) {
      const pObj = byId.get(pid);
      if (pObj?.type_id === TYPE_ID.LINE_ATTACHMENT) {
        const rel = asNumber(pObj.line_pt_rel) ?? 0.5;
        const pointIndex = asNumber(pObj.line_pt_idx);
        lineAttachOwner.set(pid, {
          lineId: obj.object_id,
          rel,
          ...(pointIndex !== undefined ? { pointIndex } : {}),
        });
      }
    }
  }

  const resolveEndpoint = (
    endObj: MonoJsonObject | undefined,
    lineOrigin: GridPoint
  ): ParsedLineEndpoint => {
    const refId = asString(endObj?.position_ref) ?? "";
    const shapeOwner = shapeAnchorOwner.get(refId);
    if (shapeOwner) {
      return {
        kind: "rect",
        rectId: shapeOwner.rectId,
        rectName: shapeOwner.rectName,
        side: shapeOwner.side,
      };
    }
    const lineOwner = lineAttachOwner.get(refId);
    if (lineOwner) {
      return {
        kind: "line",
        lineId: lineOwner.lineId,
        rel: lineOwner.rel,
        ...(lineOwner.pointIndex !== undefined ? { pointIndex: lineOwner.pointIndex } : {}),
        attachmentId: refId,
      };
    }
    const targetObj = byId.get(refId);
    if (targetObj?.type_id === TYPE_ID.POINT) {
      const pt = addPoints(parsePoint(asString(targetObj.point)), lineOrigin);
      return { kind: "point", x: pt.x, y: pt.y, pointId: refId };
    }
    return { kind: "unknown", refId };
  };

  const lines: ParsedLine[] = [];
  for (const obj of raw.object_list) {
    if (obj.type_id !== TYPE_ID.LINE) continue;
    const ancestorOrigin = ancestorOriginByShapeId.get(obj.object_id) ?? { x: 0, y: 0 };
    const originOffset = addPoints(parsePoint(asString(obj.origin)), ancestorOrigin);
    const groupId = parentGroupByShapeId.get(obj.object_id);
    const segmentEndIds = asStringArray(obj.segment_end_refs);
    const segmentIds = asStringArray(obj.segment_refs);
    const firstEnd = segmentEndIds[0] ? byId.get(segmentEndIds[0]) : undefined;
    const lastEnd =
      segmentEndIds.length > 0 ? byId.get(segmentEndIds[segmentEndIds.length - 1]!) : undefined;

    const waypoints: GridPoint[] = [];
    for (let i = 1; i < segmentEndIds.length - 1; i++) {
      const midEnd = byId.get(segmentEndIds[i]!);
      const ep = resolveEndpoint(midEnd, originOffset);
      if (ep.kind === "point") {
        waypoints.push({ x: ep.x, y: ep.y });
      }
    }

    const startHeadCode = asNumber(firstEnd?.head_type) ?? 0;
    const endHeadCode = asNumber(lastEnd?.head_type) ?? 0;
    const startHead: HeadTypeName = HEAD_TYPE_BY_CODE[startHeadCode] ?? "none";
    const endHead: HeadTypeName = HEAD_TYPE_BY_CODE[endHeadCode] ?? "none";

    const headNotationCode = asNumber(obj.head_notation);
    const headNotation =
      headNotationCode !== undefined ? HEAD_NOTATION_BY_CODE[headNotationCode] : undefined;
    const lineStyleCode = asNumber(obj.line_style);
    const lineStyle =
      lineStyleCode !== undefined ? LINE_STYLE_BY_CODE[lineStyleCode] : undefined;
    const lineTypeCode = asNumber(obj.line_type);
    const lineType = lineTypeCode !== undefined ? LINE_TYPE_BY_CODE[lineTypeCode] : undefined;
    const dashed = asBoolean(obj.line_dash_enabled) === true;
    const dash = dashed ? parseDashDict(obj.line_dash) : undefined;
    const color = formatTixelColorToHex(asNumber(obj.content_color));
    const startHeadChar = asString(obj.line_head_start_tixel);
    const endHeadChar = asString(obj.line_head_end_tixel);

    lines.push({
      objectId: obj.object_id,
      name: asString(obj.name) ?? obj.object_id,
      originOffset,
      ...(groupId ? { groupId } : {}),
      start: resolveEndpoint(firstEnd, originOffset),
      end: resolveEndpoint(lastEnd, originOffset),
      startArrow: startHeadCode !== 0,
      endArrow: endHeadCode !== 0,
      startHead,
      endHead,
      ...(startHeadChar ? { startHeadChar } : {}),
      ...(endHeadChar ? { endHeadChar } : {}),
      ...(headNotation ? { headNotation } : {}),
      ...(lineStyle && lineStyle !== "single-light" ? { lineStyle } : {}),
      ...(lineType && lineType !== "step" ? { lineType } : {}),
      ...(dashed ? { dashed: true } : {}),
      ...(dash ? { dash } : {}),
      ...(color ? { color } : {}),
      waypoints,
      segmentEndIds,
      segmentIds,
    });
  }

  return {
    docId: docObj.object_id,
    canvasId: canvasObj.object_id,
    canvasName: asString(canvasObj.name) ?? "Canvas 1",
    subshapeRefs,
    groups,
    rects,
    lines,
    unknownObjectCount,
    raw,
  };
}

export function summarizeDocument(parsed: ParsedDocument): DiagramSummary {
  const containers = parsed.rects.filter((r) => r.isContainer);
  const nonContainers = parsed.rects.filter((r) => !r.isContainer);
  const groupNameById = new Map(parsed.groups.map((g) => [g.objectId, g.name]));
  const nameById = new Map<string, string>();
  for (const r of parsed.rects) nameById.set(r.objectId, r.name);
  for (const l of parsed.lines) nameById.set(l.objectId, l.name);
  for (const g of parsed.groups) nameById.set(g.objectId, g.name);

  const enclosingContainer = (shape: ParsedShape): ParsedShape | undefined => {
    const candidates = containers.filter((c) => rectContains(c, shape));
    if (candidates.length === 0) return undefined;
    candidates.sort((a, b) => a.width * a.height - b.width * b.height);
    return candidates[0];
  };

  const childrenByContainer = new Map<string, string[]>();
  for (const c of containers) {
    childrenByContainer.set(c.objectId, []);
  }
  for (const r of parsed.rects) {
    const parent = enclosingContainer(r);
    if (parent) {
      childrenByContainer.get(parent.objectId)?.push(r.name);
    }
  }

  const formatEndpoint = (ep: ParsedLineEndpoint): { label: string; side?: Side } => {
    switch (ep.kind) {
      case "rect":
        return { label: ep.rectName, side: ep.side };
      case "point":
        return { label: `(${ep.x},${ep.y})` };
      case "line":
        return { label: `line:${ep.lineId}@${ep.rel.toFixed(2)}` };
      case "unknown":
        return { label: `ref:${ep.refId}` };
    }
  };

  return {
    canvasName: parsed.canvasName,
    ...(parsed.groups.length > 0
      ? {
          groups: parsed.groups.map((g) => ({
            objectId: g.objectId,
            name: g.name,
            ...(g.parentGroupId && groupNameById.has(g.parentGroupId)
              ? { parent: groupNameById.get(g.parentGroupId) }
              : {}),
            members: g.memberIds.map((id) => nameById.get(id) ?? id),
          })),
        }
      : {}),
    containers: containers.map((c) => ({
      objectId: c.objectId,
      name: c.name,
      text: c.text,
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
      children: childrenByContainer.get(c.objectId) ?? [],
      ...(c.borderStyle ? { borderStyle: c.borderStyle } : {}),
      ...(c.borderChars ? { borderChars: c.borderChars } : {}),
      ...(c.dashed ? { dashed: true } : {}),
      ...(c.color ? { color: c.color } : {}),
      ...(c.borderColor ? { borderColor: c.borderColor } : {}),
      ...(c.backgroundColor ? { backgroundColor: c.backgroundColor } : {}),
      ...(c.textColor ? { textColor: c.textColor } : {}),
      ...(c.shadow ? { shadow: c.shadow } : {}),
      ...(c.groupId && groupNameById.has(c.groupId) ? { group: groupNameById.get(c.groupId) } : {}),
    })),
    nodes: nonContainers.map((n) => {
      const parent = enclosingContainer(n);
      return {
        objectId: n.objectId,
        name: n.name,
        text: n.text,
        kind: n.kind,
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        ...(parent ? { container: parent.name } : {}),
        ...(n.groupId && groupNameById.has(n.groupId) ? { group: groupNameById.get(n.groupId) } : {}),
        ...(n.borderStyle ? { borderStyle: n.borderStyle } : {}),
        ...(n.borderChars ? { borderChars: n.borderChars } : {}),
        ...(n.borderChar ? { borderChar: n.borderChar } : {}),
        ...(n.dashed ? { dashed: true } : {}),
        ...(n.background ? { background: n.background } : {}),
        ...(n.color ? { color: n.color } : {}),
        ...(n.borderColor ? { borderColor: n.borderColor } : {}),
        ...(n.backgroundColor ? { backgroundColor: n.backgroundColor } : {}),
        ...(n.textColor ? { textColor: n.textColor } : {}),
        ...(n.shadow ? { shadow: n.shadow } : {}),
        ...(n.font ? { font: n.font } : {}),
        ...(n.radius !== undefined ? { radius: n.radius } : {}),
        ...(n.orientation ? { orientation: n.orientation } : {}),
      };
    }),
    edges: parsed.lines.map((l) => {
      const from = formatEndpoint(l.start);
      const to = formatEndpoint(l.end);
      return {
        objectId: l.objectId,
        name: l.name,
        from: from.label,
        ...(from.side ? { fromSide: from.side } : {}),
        to: to.label,
        ...(to.side ? { toSide: to.side } : {}),
        startArrow: l.startArrow,
        endArrow: l.endArrow,
        ...(l.startHead !== "none" ? { startHead: l.startHead } : {}),
        ...(l.endHead !== "none" ? { endHead: l.endHead } : {}),
        ...(l.startHeadChar ? { startHeadChar: l.startHeadChar } : {}),
        ...(l.endHeadChar ? { endHeadChar: l.endHeadChar } : {}),
        ...(l.headNotation ? { headNotation: l.headNotation } : {}),
        ...(l.lineStyle ? { lineStyle: l.lineStyle } : {}),
        ...(l.lineType ? { lineType: l.lineType } : {}),
        ...(l.dashed ? { dashed: true } : {}),
        ...(l.color ? { color: l.color } : {}),
        ...(l.groupId && groupNameById.has(l.groupId) ? { group: groupNameById.get(l.groupId) } : {}),
      };
    }),
    unknownObjectCount: parsed.unknownObjectCount,
  };
}

export function resolveShapeTarget<T extends { readonly objectId: string; readonly name: string }>(
  items: readonly T[],
  target: string,
  kindLabel: string
): T {
  const byId = items.find((i) => i.objectId === target);
  if (byId) return byId;

  const byName = items.filter((i) => i.name === target);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    const candidates = byName.map((c) => `${c.objectId} ("${c.name}")`).join(", ");
    throw new Error(
      `Ambiguous ${kindLabel} target "${target}": matches ${byName.length} items. Specify an object_id instead: ${candidates}`
    );
  }
  const available = items
    .slice(0, 12)
    .map((i) => `"${i.name}" (${i.objectId})`)
    .join(", ");
  throw new Error(`${kindLabel} "${target}" not found. Available: ${available || "(none)"}`);
}
