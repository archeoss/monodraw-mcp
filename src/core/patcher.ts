import {
  computeNaturalBannerSize,
  computeNaturalDiamondRadius,
  computeNaturalEllipseSize,
  computeNaturalRectSize,
  computeTriangleSize,
  displayWidth,
  formatSectionedBox,
  measureTextBlock,
} from "./display-width.js";
import {
  computeNodeMetrics,
  findFreePosition,
  layoutDiagram,
  type BoxBounds,
  type PositionedRect,
} from "./layout.js";
import { parseDocument, resolveShapeTarget, type ParsedDocument, type ParsedShape } from "./parser.js";
import {
  expandOrthogonalPolyline,
  routeEdges,
  sideMidpoint,
  type ExistingLineLookup,
  type ShapeAnchorLookup,
} from "./router.js";
import {
  buildBackgroundFields,
  buildDiamondBorderCharFields,
  buildDiamondObjects,
  buildEllipseObjects,
  buildGroupObjects,
  buildLineAttachmentObject,
  buildLineObjects,
  buildMonoJsonDocument,
  buildRectBorderCharFields,
  buildRectBorderFields,
  buildRectObjects,
  buildShadowFields,
  buildShapeColorFields,
  buildTriangleObjects,
  type BuiltLineEndpoint,
  type BuiltLineInput,
} from "./serializer.js";
import {
  addPoints,
  DIAMOND_POSITION_CENTER,
  formatPoint,
  HEAD_NOTATION_TO_CODE,
  HEAD_TYPE,
  HEAD_TYPE_TO_CODE,
  LINE_STYLE_TO_CODE,
  LINE_TYPE_TO_CODE,
  newUuid,
  parseHexColorToTixelColor,
  parsePoint,
  RECT_POSITION_CENTER,
  resolveFigletFont,
  SHAPE_TYPE,
  TEXT_ALIGNMENT_TO_CODE,
  TEXT_POSITION_TO_CODE,
  TRIANGLE_ORIENTATION_TO_CODE,
  TYPE_ID,
  type GridPoint,
  type MonoJsonDocument,
  type MonoJsonObject,
  type Side,
} from "../schema/monojson.js";
import type {
  ContainerSpec,
  DiagramPatch,
  DiagramSpec,
  EdgeSpec,
  GroupSpec,
  NodeSpec,
} from "../schema/spec.js";

const MODELED_TYPE_IDS = new Set<number>([
  TYPE_ID.DOCUMENT,
  TYPE_ID.CANVAS,
  TYPE_ID.GROUP,
  TYPE_ID.LINE,
  TYPE_ID.TRIANGLE,
  TYPE_ID.SEGMENT,
  TYPE_ID.LINE_END,
  TYPE_ID.POINT,
  TYPE_ID.RECT_POSITION,
  TYPE_ID.TIXELS,
  TYPE_ID.RECT,
  TYPE_ID.DIAMOND,
  TYPE_ID.DIAMOND_POSITION,
  TYPE_ID.LINE_ATTACHMENT,
  TYPE_ID.TEXT,
  TYPE_ID.ELLIPSE,
]);

export interface BuildFromSpecResult {
  readonly doc: MonoJsonDocument;
  readonly nodeIds: Readonly<Record<string, string>>;
  readonly groupIds: Readonly<Record<string, string>>;
  readonly lineIds: readonly string[];
  readonly lineIdsByEdgeId: Readonly<Record<string, readonly string[]>>;
  readonly sideAnchorsByNodeId: Readonly<Record<string, Readonly<Record<Side, string>>>>;
}

interface ResolvedGroupMembership {
  readonly shapeToGroup: Map<string, string>;
  readonly edgeToGroup: Map<string, string>;
  readonly groupToParent: Map<string, string>;
}

function resolveMemberGroups(spec: DiagramSpec): ResolvedGroupMembership {
  const shapeIds = new Set<string>([
    ...spec.containers.map((c) => c.id),
    ...spec.nodes.map((n) => n.id),
  ]);
  const groupIds = new Set<string>(spec.groups.map((g) => g.id));
  const edgeKeys = new Set<string>();
  for (const e of spec.edges) {
    if (e.id) edgeKeys.add(e.id);
    if (e.name) edgeKeys.add(e.name);
  }

  const shapeToGroup = new Map<string, string>();
  const edgeToGroup = new Map<string, string>();
  const groupToParent = new Map<string, string>();

  const assignMap = (map: Map<string, string>, key: string, groupId: string, label: string): void => {
    const prev = map.get(key);
    if (prev && prev !== groupId) {
      throw new Error(`${label} "${key}" is assigned to multiple groups ("${prev}" and "${groupId}").`);
    }
    map.set(key, groupId);
  };

  for (const g of spec.groups) {
    if (g.parent) assignMap(groupToParent, g.id, g.parent, "Group");
  }
  for (const c of spec.containers) {
    if (c.group) assignMap(shapeToGroup, c.id, c.group, "Container");
  }
  for (const n of spec.nodes) {
    if (n.group) assignMap(shapeToGroup, n.id, n.group, "Node");
  }
  for (const e of spec.edges) {
    if (e.group && e.id) assignMap(edgeToGroup, e.id, e.group, "Edge");
    if (e.group && e.name) assignMap(edgeToGroup, e.name, e.group, "Edge");
  }
  for (const g of spec.groups) {
    for (const member of g.members ?? []) {
      if (groupIds.has(member)) {
        assignMap(groupToParent, member, g.id, "Group");
      } else if (shapeIds.has(member)) {
        assignMap(shapeToGroup, member, g.id, "Shape");
      } else if (edgeKeys.has(member)) {
        assignMap(edgeToGroup, member, g.id, "Edge");
      } else {
        throw new Error(`Group "${g.id}" lists unknown member "${member}".`);
      }
    }
  }

  return { shapeToGroup, edgeToGroup, groupToParent };
}

function materializeRoutedLines(params: {
  readonly docId: string;
  readonly routedLines: readonly BuiltLineInput[];
  readonly existingLinesById?: ReadonlyMap<string, MonoJsonObject>;
}): {
  readonly lineIds: string[];
  readonly objects: MonoJsonObject[];
} {
  const { docId, routedLines, existingLinesById } = params;
  const lineIds = routedLines.map((l) => l.objectId ?? newUuid());
  const extraPosRefsByLineIdx: string[][] = routedLines.map(() => []);
  const attachmentObjects: MonoJsonObject[] = [];

  const resolveEp = (ep: BuiltLineEndpoint): BuiltLineEndpoint => {
    if (ep.kind === "lineTap") {
      const att = buildLineAttachmentObject({ docId, rel: ep.rel });
      attachmentObjects.push(att.object);
      extraPosRefsByLineIdx[ep.targetLineIndex]!.push(att.attachmentId);
      return { kind: "anchor", anchorId: att.attachmentId };
    }
    if (ep.kind === "existingLineTap") {
      const targetLineObj = existingLinesById?.get(ep.targetLineObjectId);
      if (!targetLineObj) {
        throw new Error(
          `Existing line "${ep.targetLineObjectId}" not found when creating T-junction attachment.`
        );
      }
      const att = buildLineAttachmentObject({ docId, rel: ep.rel });
      attachmentObjects.push(att.object);
      const posRefs = asStringArray(targetLineObj.position_refs);
      posRefs.push(att.attachmentId);
      targetLineObj.position_refs = posRefs;
      return { kind: "anchor", anchorId: att.attachmentId };
    }
    return ep;
  };

  const resolvedInputs: BuiltLineInput[] = routedLines.map((lineInput, idx) => ({
    ...lineInput,
    objectId: lineIds[idx],
    start: resolveEp(lineInput.start),
    end: resolveEp(lineInput.end),
  }));

  const objects: MonoJsonObject[] = [...attachmentObjects];
  resolvedInputs.forEach((lineInput, idx) => {
    const built = buildLineObjects(docId, {
      ...lineInput,
      extraPositionRefs: [
        ...(lineInput.extraPositionRefs ?? []),
        ...extraPosRefsByLineIdx[idx]!,
      ],
    });
    objects.push(...built.objects);
  });

  return { lineIds, objects };
}

export function createMonoJsonFromSpec(spec: DiagramSpec): BuildFromSpecResult {
  const docId = newUuid();
  const canvasId = newUuid();
  const layout = layoutDiagram(spec);
  const { shapeToGroup, edgeToGroup, groupToParent } = resolveMemberGroups(spec);

  const objects: MonoJsonObject[] = [];
  const nodeIds: Record<string, string> = {};
  const groupIds: Record<string, string> = {};
  const shapeAnchors = new Map<string, ShapeAnchorLookup>();
  const nonAttachableNames = new Set<string>();

  // Detect containers whose top header row is crossed by a cross-container edge,
  // and widen/right-align their header so incoming vertical lines never slice through title text.
  const adjustedRects: Array<{ -readonly [K in keyof PositionedRect]: PositionedRect[K] }> =
    layout.rects.map((r) => ({ ...r }));
  const adjustedById = new Map(adjustedRects.map((r) => [r.semanticId, r]));
  const headerAlignById = new Map<string, { alignment: 0 | 1 | 2; offsetX: number }>();

  for (const c of adjustedRects.filter((r) => r.isContainer)) {
    const crossingXs: number[] = [];
    for (const e of spec.edges) {
      if (typeof e.from !== "string" || typeof e.to !== "string") continue;
      const f = adjustedById.get(e.from);
      const t = adjustedById.get(e.to);
      if (!f || !t) continue;
      const fInside =
        f.x >= c.x &&
        f.y >= c.y &&
        f.x + f.width <= c.x + c.width &&
        f.y + f.height <= c.y + c.height;
      const tInside =
        t.x >= c.x &&
        t.y >= c.y &&
        t.x + t.width <= c.x + c.width &&
        t.y + t.height <= c.y + c.height;
      if (fInside !== tInside) {
        const inner = fInside ? f : t;
        const outer = fInside ? t : f;
        if (outer.y + outer.height <= c.y + 2) {
          crossingXs.push(inner.x + Math.floor(inner.width / 2));
        }
      }
    }
    if (crossingXs.length > 0) {
      const labelW = displayWidth(c.text);
      const maxCrossX = Math.max(...crossingXs);
      const minRightNeeded = maxCrossX + 3 + labelW + 2;
      if (c.x + c.width < minRightNeeded) {
        c.width = minRightNeeded - c.x;
      }
      headerAlignById.set(c.semanticId, { alignment: 2, offsetX: -1 });
    }
  }
  for (let i = adjustedRects.length - 1; i >= 0; i--) {
    const child = adjustedRects[i]!;
    if (!child.parentContainer) continue;
    const parent = adjustedById.get(child.parentContainer);
    if (parent && child.x + child.width + 3 > parent.x + parent.width) {
      parent.width = child.x + child.width + 3 - parent.x;
    }
  }

  interface ScopeBuckets {
    edgeLabels: string[];
    lines: string[];
    nodes: string[];
    childGroups: string[];
    containers: string[];
  }
  const scopes = new Map<string | undefined, ScopeBuckets>();
  const getScope = (groupSemId: string | undefined): ScopeBuckets => {
    let bucket = scopes.get(groupSemId);
    if (!bucket) {
      bucket = { edgeLabels: [], lines: [], nodes: [], childGroups: [], containers: [] };
      scopes.set(groupSemId, bucket);
    }
    return bucket;
  };
  getScope(undefined);
  for (const g of spec.groups) {
    groupIds[g.id] = newUuid();
    getScope(g.id);
  }

  let rectLikeCount = 0;
  for (const rect of adjustedRects) {
    const scopeId = shapeToGroup.get(rect.semanticId) ?? rect.group;
    const scope = getScope(scopeId);
    const headerAlign = headerAlignById.get(rect.semanticId);

    if (rect.kind === "diamond") {
      const built = buildDiamondObjects(docId, {
        name: rect.name,
        text: rect.text,
        x: rect.x,
        y: rect.y,
        radius: rect.radius ?? 3,
        bordered: rect.bordered,
        borderChars: rect.borderChars,
        background: rect.background,
        backgroundChar: rect.backgroundChar,
        color: rect.color,
        borderColor: rect.borderColor,
        backgroundColor: rect.backgroundColor,
        textColor: rect.textColor,
        shadow: rect.shadow,
        font: rect.font,
        textAlignment: rect.textAlignment,
      });
      objects.push(...built.objects);
      scope.nodes.push(...(built.overlayShapeIds ?? []), built.objectId);
      nodeIds[rect.semanticId] = built.objectId;
      shapeAnchors.set(rect.semanticId, {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        sideAnchorIds: built.sideAnchorIds,
      });
      rectLikeCount += 1;
    } else if (rect.kind === "ellipse") {
      const built = buildEllipseObjects(docId, {
        name: rect.name,
        text: rect.text,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        bordered: rect.bordered,
        borderChar: rect.borderChar,
        background: rect.background,
        backgroundChar: rect.backgroundChar,
        color: rect.color,
        borderColor: rect.borderColor,
        backgroundColor: rect.backgroundColor,
        textColor: rect.textColor,
        shadow: rect.shadow,
        font: rect.font,
        textAlignment: rect.textAlignment,
      });
      objects.push(...built.objects);
      scope.nodes.push(...(built.overlayShapeIds ?? []), built.objectId);
      nodeIds[rect.semanticId] = built.objectId;
      shapeAnchors.set(rect.semanticId, {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        sideAnchorIds: built.sideAnchorIds,
      });
      rectLikeCount += 1;
    } else if (rect.kind === "triangle") {
      const built = buildTriangleObjects(docId, {
        name: rect.name,
        x: rect.x,
        y: rect.y,
        orientation: rect.orientation ?? "up",
        length: rect.length ?? 6,
        color: rect.color,
        shadow: rect.shadow,
      });
      objects.push(...built.objects);
      scope.nodes.push(built.objectId);
      nodeIds[rect.semanticId] = built.objectId;
      nonAttachableNames.add(rect.semanticId);
      nonAttachableNames.add(rect.name);
      rectLikeCount += 1;
    } else {
      const built = buildRectObjects(docId, {
        name: rect.name,
        text: rect.text,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        bordered: rect.bordered,
        topAligned: rect.topAligned,
        borderStyle: rect.borderStyle,
        borderChars: rect.borderChars,
        dashed: rect.dashed,
        borderDash: rect.borderDash,
        background: rect.background,
        backgroundChar: rect.backgroundChar,
        color: rect.color,
        borderColor: rect.borderColor,
        backgroundColor: rect.backgroundColor,
        textColor: rect.textColor,
        shadow: rect.shadow,
        font: rect.font,
        textAlignment: rect.textAlignment,
        textPosition: rect.textPosition,
        ...(headerAlign
          ? {
              textAlignmentCode: headerAlign.alignment,
              contentOffset: { x: headerAlign.offsetX, y: 0 },
            }
          : {}),
      });
      objects.push(...built.objects);
      if (rect.isContainer) {
        scope.containers.push(built.objectId);
      } else {
        scope.nodes.push(built.objectId);
      }
      nodeIds[rect.semanticId] = built.objectId;
      shapeAnchors.set(rect.semanticId, {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        sideAnchorIds: built.sideAnchorIds,
      });
      rectLikeCount += 1;
    }
  }

  const nonContainerBoxes = adjustedRects.filter((r) => !r.isContainer);
  const containerBoxes = adjustedRects.filter((r) => r.isContainer);
  const routed = routeEdges({
    edges: spec.edges,
    shapes: shapeAnchors,
    nonContainerBoxes,
    containers: containerBoxes,
    nonAttachableNames,
    asciiHeads: spec.asciiHeads,
  });

  const materializedLines = materializeRoutedLines({
    docId,
    routedLines: routed.lines,
  });
  objects.push(...materializedLines.objects);

  const lineIds = materializedLines.lineIds;
  const lineIdsByEdgeId: Record<string, string[]> = {};
  lineIds.forEach((lineObjId, idx) => {
    const srcEdgeId = routed.lineEdgeIds[idx];
    const lineName = routed.lines[idx]?.name;
    const scopeId =
      routed.lineGroups[idx] ??
      (srcEdgeId ? edgeToGroup.get(srcEdgeId) : undefined) ??
      (lineName ? edgeToGroup.get(lineName) : undefined);
    getScope(scopeId).lines.push(lineObjId);
    if (srcEdgeId) {
      const bucket = lineIdsByEdgeId[srcEdgeId] ?? [];
      bucket.push(lineObjId);
      lineIdsByEdgeId[srcEdgeId] = bucket;
    }
  });

  routed.edgeLabels.forEach((lblInput, idx) => {
    const built = buildRectObjects(docId, lblInput);
    objects.push(...built.objects);
    const scopeId = routed.edgeLabelGroups[idx];
    getScope(scopeId).edgeLabels.push(built.objectId);
    rectLikeCount += 1;
  });

  // Register child groups into their parent scope (via g.parent OR parentGroup.members)
  for (const g of spec.groups) {
    const effectiveParent = groupToParent.get(g.id);
    getScope(effectiveParent).childGroups.push(groupIds[g.id]!);
  }

  const flattenScope = (scopeId: string | undefined): string[] => {
    const s = getScope(scopeId);
    return [
      ...s.edgeLabels,
      ...s.lines,
      ...s.nodes,
      ...s.childGroups,
      ...[...s.containers].reverse(),
    ];
  };

  for (const g of spec.groups) {
    const built = buildGroupObjects(docId, {
      objectId: groupIds[g.id]!,
      name: g.name ?? g.id,
      allowSubshapeSelection: g.allowSubshapeSelection,
      subshapeRefs: flattenScope(g.id),
    });
    objects.push(...built.objects);
  }

  const subshapeRefs = flattenScope(undefined);

  const doc = buildMonoJsonDocument({
    canvasName: spec.canvasName,
    docId,
    canvasId,
    rectCount: rectLikeCount,
    lineCount: lineIds.length,
    subshapeRefs,
    objects,
  });

  const sideAnchorsByNodeId: Record<string, Readonly<Record<Side, string>>> = {};
  for (const [semId, lookup] of shapeAnchors.entries()) {
    sideAnchorsByNodeId[semId] = lookup.sideAnchorIds;
  }

  return { doc, nodeIds, groupIds, lineIds, lineIdsByEdgeId, sideAnchorsByNodeId };
}

export interface PatchSummary {
  readonly updatedNodes: readonly string[];
  readonly updatedEdges: readonly string[];
  readonly addedGroups?: Readonly<Record<string, string>>;
  readonly addedContainers: Readonly<Record<string, string>>;
  readonly addedNodes: Readonly<Record<string, string>>;
  readonly addedEdges: readonly string[];
  readonly removedTargets: readonly string[];
  readonly relayoutApplied: boolean;
}

export interface PatchResult {
  readonly doc: MonoJsonDocument;
  readonly summary: PatchSummary;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function cloneDoc(doc: MonoJsonDocument): MonoJsonDocument {
  return structuredClone(doc);
}

function applyCommonPrimitiveUpdates(
  shapeObj: MonoJsonObject,
  upd: DiagramPatch["updateNodes"][number]
): void {
  if (upd.background !== undefined || upd.backgroundChar !== undefined) {
    const bgFields = buildBackgroundFields(upd.background, upd.backgroundChar);
    Object.assign(shapeObj, bgFields);
    if (upd.background === "none" || (upd.background !== undefined && upd.background !== "char" && upd.backgroundChar === undefined)) {
      delete shapeObj.background_tixel;
    }
  }
  if (upd.shadow !== undefined) {
    const shFields = buildShadowFields(upd.shadow);
    Object.assign(shapeObj, shFields);
    if (upd.shadow.enabled === false || upd.shadow.char === undefined) {
      delete shapeObj.shadow_tixel;
    }
    if (upd.shadow.enabled === false || upd.shadow.color === undefined) {
      delete shapeObj.shadow_color;
    }
  }
  const colorFields = buildShapeColorFields({
    color: upd.color,
    borderColor: upd.borderColor,
    backgroundColor: upd.backgroundColor,
  });
  Object.assign(shapeObj, colorFields);
}

function applyTextStyleUpdates(
  textObj: MonoJsonObject,
  upd: DiagramPatch["updateNodes"][number]
): void {
  if (upd.text !== undefined) {
    textObj.text = upd.text;
    textObj.enabled = upd.text.length > 0;
  }
  if (upd.font !== undefined) {
    if (upd.font === "") {
      delete textObj.letter_font_id;
      delete textObj.letter_font_name;
    } else {
      const resolved = resolveFigletFont(upd.font);
      textObj.letter_font_id = resolved.id;
      textObj.letter_font_name = resolved.name;
    }
  }
  if (upd.textAlignment !== undefined) {
    textObj.alignment = TEXT_ALIGNMENT_TO_CODE[upd.textAlignment];
  }
  if (upd.textPosition !== undefined) {
    textObj.position = TEXT_POSITION_TO_CODE[upd.textPosition];
  }
  if (upd.textColor !== undefined) {
    textObj.color = parseHexColorToTixelColor(upd.textColor);
  }
}

function computeAccumulatedGroupOrigin(
  groupId: string | undefined,
  parsed: ParsedDocument,
  byId: ReadonlyMap<string, MonoJsonObject>
): GridPoint {
  const groupById = new Map(parsed.groups.map((g) => [g.objectId, g]));
  let curGroupId = groupId;
  let ox = 0;
  let oy = 0;
  while (curGroupId) {
    const gObj = byId.get(curGroupId);
    if (gObj && typeof gObj.origin === "string") {
      const pt = parsePoint(gObj.origin);
      ox += pt.x;
      oy += pt.y;
    }
    curGroupId = groupById.get(curGroupId)?.parentGroupId;
  }
  return { x: ox, y: oy };
}

function pointToSegmentManhattan(pt: GridPoint, a: GridPoint, b: GridPoint): number {
  if (a.x === b.x) {
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    const dy = pt.y < minY ? minY - pt.y : pt.y > maxY ? pt.y - maxY : 0;
    return Math.abs(pt.x - a.x) + dy;
  }
  if (a.y === b.y) {
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const dx = pt.x < minX ? minX - pt.x : pt.x > maxX ? pt.x - maxX : 0;
    return dx + Math.abs(pt.y - a.y);
  }
  // Fallback for non-axis-aligned segment
  const t =
    ((pt.x - a.x) * (b.x - a.x) + (pt.y - a.y) * (b.y - a.y)) /
    ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
  const clamped = Math.max(0, Math.min(1, t));
  const projX = a.x + (b.x - a.x) * clamped;
  const projY = a.y + (b.y - a.y) * clamped;
  return Math.abs(pt.x - projX) + Math.abs(pt.y - projY);
}

function distanceToExpandedPolyline(
  pt: GridPoint,
  rawPoints: readonly GridPoint[]
): { readonly distance: number; readonly rel: number } {
  const pts = expandOrthogonalPolyline(rawPoints);
  if (pts.length === 0) return { distance: Infinity, rel: 0.5 };
  if (pts.length === 1) {
    const p = pts[0]!;
    return { distance: Math.abs(pt.x - p.x) + Math.abs(pt.y - p.y), rel: 0.5 };
  }
  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const len = Math.abs(pts[i]!.x - pts[i - 1]!.x) + Math.abs(pts[i]!.y - pts[i - 1]!.y);
    segLens.push(len);
    totalLen += len;
  }
  let bestDist = Infinity;
  let bestAlong = 0;
  let accum = 0;
  for (let i = 0; i < segLens.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const d = pointToSegmentManhattan(pt, a, b);
    if (d < bestDist) {
      bestDist = d;
      const segLen = segLens[i]!;
      let projAlong = 0;
      if (a.x === b.x) {
        const clampedY = Math.max(Math.min(a.y, b.y), Math.min(Math.max(a.y, b.y), pt.y));
        projAlong = Math.abs(clampedY - a.y);
      } else if (a.y === b.y) {
        const clampedX = Math.max(Math.min(a.x, b.x), Math.min(Math.max(a.x, b.x), pt.x));
        projAlong = Math.abs(clampedX - a.x);
      } else {
        projAlong = segLen / 2;
      }
      bestAlong = accum + projAlong;
    }
    accum += segLens[i]!;
  }
  const rel = totalLen === 0 ? 0.5 : Math.max(0, Math.min(1, bestAlong / totalLen));
  return { distance: bestDist, rel };
}

/**
 * Apply conservative (or opt-in relayout) patches to an existing .monojson document,
 * preserving untouched shapes, manual positions, and unknown/unmodeled Monodraw objects verbatim.
 */
export function applyDiagramPatch(rawInput: unknown, patch: DiagramPatch): PatchResult {
  const parsed: ParsedDocument = parseDocument(rawInput);
  const doc = cloneDoc(parsed.raw);
  const byId = new Map<string, MonoJsonObject>(doc.object_list.map((o) => [o.object_id, o]));
  const docId = parsed.docId;
  const canvasObj = byId.get(parsed.canvasId);
  if (!canvasObj) {
    throw new Error("Canvas object disappeared during patch initialization.");
  }

  const subshapeRefs = asStringArray(canvasObj.subshape_refs);
  const removedObjectIds = new Set<string>();
  const removedTargetNames: string[] = [];
  const updatedNodeIds: string[] = [];
  const updatedEdgeIds: string[] = [];
  const addedGroups: Record<string, string> = {};
  const addedContainers: Record<string, string> = {};
  const addedNodes: Record<string, string> = {};
  const addedEdges: string[] = [];

  const insertShapeBeforeInParent = (
    siblingId: string,
    newId: string,
    parentGroupId: string | undefined
  ): void => {
    if (parentGroupId) {
      const gObj = byId.get(parentGroupId);
      if (gObj) {
        const refs = asStringArray(gObj.subshape_refs);
        const idx = refs.indexOf(siblingId);
        if (idx >= 0) refs.splice(idx, 0, newId);
        else refs.unshift(newId);
        gObj.subshape_refs = refs;
        return;
      }
    }
    const idx = subshapeRefs.indexOf(siblingId);
    if (idx >= 0) subshapeRefs.splice(idx, 0, newId);
    else subshapeRefs.unshift(newId);
  };

  // 1. Update existing nodes/containers/diamonds/ellipses/triangles/labels
  for (const rawUpd of patch.updateNodes) {
    const upd =
      rawUpd.text === undefined && rawUpd.label !== undefined
        ? { ...rawUpd, text: rawUpd.label }
        : rawUpd;
    const shape = resolveShapeTarget(parsed.rects, upd.target, "shape");
    const shapeObj = byId.get(shape.objectId)!;
    const ancOrigin = computeAccumulatedGroupOrigin(shape.groupId, parsed, byId);

    if (upd.name !== undefined) {
      shapeObj.name = upd.name;
      if (shape.labelRectId) {
        const lblObj = byId.get(shape.labelRectId);
        if (lblObj) lblObj.name = `${upd.name} Label`;
      }
    }

    if (shape.typeId === TYPE_ID.TRIANGLE) {
      const triRaw = (shapeObj.triangle as Record<string, unknown> | undefined) ?? {
        type: 0,
        origin_x: 0,
        origin_y: 0,
        length: 6,
      };
      const nextOrientation = upd.orientation ?? shape.orientation ?? "up";
      const nextLength = upd.length ?? shape.length ?? 6;
      const { effectiveLength } = computeTriangleSize(nextOrientation, nextLength);
      const nextX = (upd.x ?? shape.x) - ancOrigin.x;
      const nextY = (upd.y ?? shape.y) - ancOrigin.y;
      const originX = nextOrientation === "left" ? nextX + effectiveLength / 2 : nextX;
      const originY = nextOrientation === "up" ? nextY + effectiveLength / 2 - 1 : nextY;
      shapeObj.triangle = {
        ...triRaw,
        type: TRIANGLE_ORIENTATION_TO_CODE[nextOrientation],
        origin_x: originX,
        origin_y: originY,
        length: effectiveLength,
      };
      shapeObj.origin = "0,0";
      if (upd.shadow !== undefined) {
        Object.assign(shapeObj, buildShadowFields(upd.shadow));
        if (upd.shadow.enabled === false || upd.shadow.char === undefined) {
          delete shapeObj.shadow_tixel;
        }
        if (upd.shadow.enabled === false || upd.shadow.color === undefined) {
          delete shapeObj.shadow_color;
        }
      }
      if (upd.color !== undefined) {
        shapeObj.content_color = parseHexColorToTixelColor(upd.color);
      }
      updatedNodeIds.push(shape.objectId);
      continue;
    }

    if (shape.typeId === TYPE_ID.DIAMOND) {
      if (upd.bordered !== undefined) {
        shapeObj.rectangular_border_enabled = upd.bordered;
      }
      if (upd.borderChars !== undefined) {
        for (const [k, v] of Object.entries(buildDiamondBorderCharFields(upd.borderChars, true))) {
          if (v === "") delete shapeObj[k];
          else shapeObj[k] = v;
        }
      }
      applyCommonPrimitiveUpdates(shapeObj, upd);

      let nextRadius = upd.radius ?? shape.radius ?? 3;
      if (upd.text !== undefined) {
        if (upd.autoResize && upd.radius === undefined) {
          const naturalR = computeNaturalDiamondRadius(upd.text);
          if (naturalR > nextRadius) nextRadius = naturalR;
        }
        let labelRectObj = shape.labelRectId ? byId.get(shape.labelRectId) : undefined;
        let labelTextObj = shape.modelTextId ? byId.get(shape.modelTextId) : undefined;
        if (!labelRectObj && upd.text.length > 0) {
          const posRefs = asStringArray(shapeObj.position_refs);
          let centerId = posRefs.find((pid) => {
            const p = byId.get(pid);
            return p?.type_id === TYPE_ID.DIAMOND_POSITION && p.dpos === DIAMOND_POSITION_CENTER;
          });
          if (!centerId) {
            centerId = newUuid();
            const centerObj: MonoJsonObject = {
              doc_ref: docId,
              object_id: centerId,
              type_id: TYPE_ID.DIAMOND_POSITION,
              dpos: DIAMOND_POSITION_CENTER,
            };
            doc.object_list.push(centerObj);
            byId.set(centerId, centerObj);
            posRefs.push(centerId);
            shapeObj.position_refs = posRefs;
          }
          const lblId = newUuid();
          const lct = newUuid();
          const lbt = newUuid();
          const lt = newUuid();
          const m = measureTextBlock(upd.text);
          const created: MonoJsonObject[] = [
            { doc_ref: docId, object_id: lct, type_id: TYPE_ID.TIXELS, tixels: {} },
            { doc_ref: docId, object_id: lbt, type_id: TYPE_ID.TIXELS, tixels: {} },
            {
              doc_ref: docId,
              object_id: lt,
              type_id: TYPE_ID.TEXT,
              enabled: true,
              text: upd.text,
              alignment: 1,
              position: 1,
            },
            {
              doc_ref: docId,
              object_id: lblId,
              type_id: TYPE_ID.RECT,
              shape_type: SHAPE_TYPE.TEXT_FIELD,
              name: `${upd.name ?? shape.name} Label`,
              origin: "0,0",
              frame_anchor_ref: centerId,
              frame_corner: RECT_POSITION_CENTER,
              frame_offset: "0,0",
              frame_size: formatPoint(Math.max(1, m.maxWidth), Math.max(1, m.lineCount)),
              content_tixels: lct,
              border_tixels: lbt,
              model_text: lt,
              rectangular_border_enabled: false,
              background_enabled: false,
              position_refs: [],
              subshape_refs: [],
            },
          ];
          for (const o of created) {
            doc.object_list.push(o);
            byId.set(o.object_id, o);
          }
          insertShapeBeforeInParent(shape.objectId, lblId, shape.groupId);
          labelRectObj = created[3]!;
          labelTextObj = created[2]!;
        }
        if (labelTextObj) {
          applyTextStyleUpdates(labelTextObj, upd);
        }
        if (labelRectObj) {
          const m = measureTextBlock(upd.text);
          labelRectObj.frame_size = formatPoint(Math.max(1, m.maxWidth), Math.max(1, m.lineCount));
        }
      } else if (shape.modelTextId) {
        const labelTextObj = byId.get(shape.modelTextId);
        if (labelTextObj) applyTextStyleUpdates(labelTextObj, upd);
      }

      if (nextRadius !== (shape.radius ?? 3)) {
        shapeObj.radius = nextRadius;
      }
      if (upd.x !== undefined || upd.y !== undefined || nextRadius !== (shape.radius ?? 3)) {
        const newX = (upd.x ?? shape.x) - ancOrigin.x;
        const newY = (upd.y ?? shape.y) - ancOrigin.y;
        const centerX = newX + nextRadius;
        const centerY = newY + nextRadius;
        if (shape.anchorPointId) {
          const anchorObj = byId.get(shape.anchorPointId);
          if (anchorObj) {
            anchorObj.point = formatPoint(centerX, centerY);
            shapeObj.origin = "0,0";
          }
        }
      }
      updatedNodeIds.push(shape.objectId);
      continue;
    }

    if (shape.typeId === TYPE_ID.ELLIPSE) {
      if (upd.bordered !== undefined) {
        shapeObj.rectangular_border_enabled = upd.bordered;
      }
      if (upd.borderChar !== undefined) {
        if (upd.borderChar === "") delete shapeObj.border_tixel;
        else shapeObj.border_tixel = upd.borderChar;
      }
      applyCommonPrimitiveUpdates(shapeObj, upd);

      let nextWidth = upd.width ?? shape.width;
      let nextHeight = upd.height ?? shape.height;

      const nativeTextId =
        typeof shapeObj.model_text_ref === "string" ? shapeObj.model_text_ref : undefined;
      const nativeTextObj = nativeTextId ? byId.get(nativeTextId) : undefined;

      if (upd.text !== undefined) {
        if (upd.autoResize && upd.width === undefined && upd.height === undefined) {
          const natural = computeNaturalEllipseSize(upd.text);
          if (natural.width > nextWidth) nextWidth = natural.width;
          if (natural.height > nextHeight) nextHeight = natural.height;
        }
        // Always disable/clear Monodraw-native ellipse text when setting or clearing text
        // so text never duplicates between native model_text_ref and the companion centered label.
        if (nativeTextObj) {
          nativeTextObj.enabled = false;
          nativeTextObj.text = "";
        }

        let labelRectObj = shape.labelRectId ? byId.get(shape.labelRectId) : undefined;
        let labelTextObj =
          shape.labelRectId && shape.modelTextId ? byId.get(shape.modelTextId) : undefined;
        if (!labelRectObj && upd.text.length > 0) {
          const posRefs = asStringArray(shapeObj.position_refs);
          let centerId = posRefs.find((pid) => {
            const p = byId.get(pid);
            return p?.type_id === TYPE_ID.RECT_POSITION && p.rect_position === RECT_POSITION_CENTER;
          });
          if (!centerId) {
            centerId = newUuid();
            const centerObj: MonoJsonObject = {
              doc_ref: docId,
              object_id: centerId,
              type_id: TYPE_ID.RECT_POSITION,
              rect_position: RECT_POSITION_CENTER,
              position_flags: 1,
            };
            doc.object_list.push(centerObj);
            byId.set(centerId, centerObj);
            posRefs.push(centerId);
            shapeObj.position_refs = posRefs;
          }
          const lblId = newUuid();
          const lct = newUuid();
          const lbt = newUuid();
          const lt = newUuid();
          const m = measureTextBlock(upd.text);
          const created: MonoJsonObject[] = [
            { doc_ref: docId, object_id: lct, type_id: TYPE_ID.TIXELS, tixels: {} },
            { doc_ref: docId, object_id: lbt, type_id: TYPE_ID.TIXELS, tixels: {} },
            {
              doc_ref: docId,
              object_id: lt,
              type_id: TYPE_ID.TEXT,
              enabled: true,
              text: upd.text,
              alignment: 1,
              position: 1,
            },
            {
              doc_ref: docId,
              object_id: lblId,
              type_id: TYPE_ID.RECT,
              shape_type: SHAPE_TYPE.TEXT_FIELD,
              name: `${upd.name ?? shape.name} Label`,
              origin: "0,0",
              frame_anchor_ref: centerId,
              frame_corner: RECT_POSITION_CENTER,
              frame_offset: "0,0",
              frame_size: formatPoint(Math.max(1, m.maxWidth), Math.max(1, m.lineCount)),
              content_tixels: lct,
              border_tixels: lbt,
              model_text: lt,
              rectangular_border_enabled: false,
              background_enabled: false,
              position_refs: [],
              subshape_refs: [],
            },
          ];
          for (const o of created) {
            doc.object_list.push(o);
            byId.set(o.object_id, o);
          }
          insertShapeBeforeInParent(shape.objectId, lblId, shape.groupId);
          labelRectObj = created[3]!;
          labelTextObj = created[2]!;
        }
        if (labelTextObj) {
          applyTextStyleUpdates(labelTextObj, upd);
        }
        if (labelRectObj) {
          const m = measureTextBlock(upd.text);
          labelRectObj.frame_size = formatPoint(Math.max(1, m.maxWidth), Math.max(1, m.lineCount));
        }
      } else if (shape.modelTextId) {
        const textObj = byId.get(shape.modelTextId);
        if (textObj) applyTextStyleUpdates(textObj, upd);
      }

      if (nextWidth !== shape.width || nextHeight !== shape.height) {
        shapeObj.frame_size = formatPoint(nextWidth, nextHeight);
      }
      if (upd.x !== undefined || upd.y !== undefined) {
        const newX = (upd.x ?? shape.x) - ancOrigin.x;
        const newY = (upd.y ?? shape.y) - ancOrigin.y;
        if (shape.anchorPointId) {
          const anchorObj = byId.get(shape.anchorPointId);
          if (anchorObj) {
            anchorObj.point = formatPoint(newX, newY);
            shapeObj.origin = "0,0";
          }
        }
      }
      updatedNodeIds.push(shape.objectId);
      continue;
    }

    // Rectangular shape (box / container / label / banner)
    const effectiveBordered = upd.bordered ?? shape.bordered;
    if (
      upd.bordered !== undefined ||
      upd.borderStyle !== undefined ||
      upd.dashed !== undefined ||
      upd.borderDash !== undefined
    ) {
      if (upd.bordered === true && upd.borderStyle !== "none") {
        delete shapeObj.rectangular_border_enabled;
      }
      const borderFields = buildRectBorderFields({
        bordered: effectiveBordered,
        borderStyle: upd.borderStyle ?? shape.borderStyle,
        dashed: upd.dashed,
        borderDash: upd.borderDash,
      });
      Object.assign(shapeObj, borderFields);
      if (upd.dashed === false) {
        delete shapeObj.border_dash_enabled;
      }
    }
    if (upd.borderChars !== undefined) {
      for (const [k, v] of Object.entries(buildRectBorderCharFields(upd.borderChars, true))) {
        if (v === "") delete shapeObj[k];
        else shapeObj[k] = v;
      }
    }
    applyCommonPrimitiveUpdates(shapeObj, upd);

    let nextWidth = upd.width ?? shape.width;
    let nextHeight = upd.height ?? shape.height;

    const effectiveFont =
      upd.font !== undefined ? (upd.font === "" ? undefined : upd.font) : shape.font;

    if (shape.modelTextId) {
      const textObj = byId.get(shape.modelTextId);
      if (upd.sections && upd.sections.length > 0 && !effectiveFont) {
        const formatted = formatSectionedBox({
          text: upd.text,
          sections: upd.sections,
          borderStyle: upd.borderStyle ?? shape.borderStyle,
          explicitWidth: upd.width,
          dividerChar: upd.dividerChar,
        });
        if (textObj) {
          applyTextStyleUpdates(textObj, {
            ...upd,
            text: formatted.text,
            textAlignment: upd.textAlignment ?? "left",
          });
        }
        if (upd.autoResize) {
          if (upd.width === undefined) nextWidth = formatted.width;
          if (upd.height === undefined) nextHeight = formatted.height;
        }
      } else {
        if (textObj) {
          applyTextStyleUpdates(textObj, upd);
        }
        if (
          (upd.text !== undefined || upd.font !== undefined) &&
          upd.autoResize &&
          upd.width === undefined &&
          upd.height === undefined
        ) {
          const nextText = upd.text ?? shape.text;
          const natural = effectiveFont
            ? computeNaturalBannerSize(nextText, effectiveFont)
            : computeNaturalRectSize(nextText, effectiveBordered);
          const targetW = effectiveFont && effectiveBordered ? natural.width + 2 : natural.width;
          const targetH = effectiveFont && effectiveBordered ? natural.height + 2 : natural.height;
          if (targetW > nextWidth) nextWidth = targetW;
          if (targetH > nextHeight) nextHeight = targetH;
        }
      }
    }

    if (nextWidth !== shape.width || nextHeight !== shape.height) {
      shapeObj.frame_size = formatPoint(nextWidth, nextHeight);
    }

    if (upd.x !== undefined || upd.y !== undefined) {
      const newX = (upd.x ?? shape.x) - ancOrigin.x;
      const newY = (upd.y ?? shape.y) - ancOrigin.y;
      if (shape.anchorPointId) {
        const anchorUseCount = doc.object_list.filter(
          (o) =>
            o.frame_anchor_ref === shape.anchorPointId ||
            (Array.isArray(o.position_refs) && o.position_refs.includes(shape.anchorPointId))
        ).length;
        if (anchorUseCount > 1) {
          const freshAnchorId = newUuid();
          const freshAnchor: MonoJsonObject = {
            doc_ref: docId,
            object_id: freshAnchorId,
            point: formatPoint(newX, newY),
            type_id: TYPE_ID.POINT,
          };
          doc.object_list.push(freshAnchor);
          byId.set(freshAnchorId, freshAnchor);
          shapeObj.frame_anchor_ref = freshAnchorId;
          const posRefs = asStringArray(shapeObj.position_refs);
          shapeObj.position_refs = posRefs.map((pid) =>
            pid === shape.anchorPointId ? freshAnchorId : pid
          );
          delete shapeObj.origin;
        } else {
          const anchorObj = byId.get(shape.anchorPointId);
          if (anchorObj) {
            anchorObj.point = formatPoint(newX, newY);
            delete shapeObj.origin;
          }
        }
      }
    }

    updatedNodeIds.push(shape.objectId);
  }

  // 2. Remove targets (owned sub-objects, companion labels, group descendants, orphaned lines, and stale T-junction attachments)
  const deletedAnchorIds = new Set<string>();
  const candidateDeletedPoints = new Set<string>();
  const candidateDeletedAttachments = new Set<string>();
  const parsedShapeById = new Map(parsed.rects.map((r) => [r.objectId, r]));

  const markShapeAndOwnedDeleted = (shapeObj: MonoJsonObject): void => {
    if (removedObjectIds.has(shapeObj.object_id)) return;
    removedObjectIds.add(shapeObj.object_id);

    const parsedShape = parsedShapeById.get(shapeObj.object_id);
    if (parsedShape?.labelRectId) {
      const lblObj = byId.get(parsedShape.labelRectId);
      if (lblObj) markShapeAndOwnedDeleted(lblObj);
    }

    if (shapeObj.type_id === TYPE_ID.GROUP) {
      for (const childId of asStringArray(shapeObj.subshape_refs)) {
        const childObj = byId.get(childId);
        if (childObj) markShapeAndOwnedDeleted(childObj);
      }
    }

    // If deleting a line, record any type_id: 24 attachments its endpoints referenced so we clean them off the target line.
    if (shapeObj.type_id === TYPE_ID.LINE) {
      for (const endId of asStringArray(shapeObj.segment_end_refs)) {
        const endObj = byId.get(endId);
        const posRef = typeof endObj?.position_ref === "string" ? endObj.position_ref : undefined;
        if (posRef && byId.get(posRef)?.type_id === TYPE_ID.LINE_ATTACHMENT) {
          candidateDeletedAttachments.add(posRef);
        }
      }
    }

    for (const refKey of [
      "border_tixels",
      "content_tixels",
      "content_tixmap_ref",
      "model_text",
      "model_text_ref",
    ]) {
      const refVal = shapeObj[refKey];
      if (typeof refVal === "string") {
        removedObjectIds.add(refVal);
      }
    }
    for (const ptKey of ["frame_anchor_ref", "anchor_point"]) {
      const refVal = shapeObj[ptKey];
      if (typeof refVal === "string") {
        candidateDeletedPoints.add(refVal);
      }
    }
    for (const arrKey of ["position_refs", "segment_end_refs", "segment_refs"]) {
      for (const id of asStringArray(shapeObj[arrKey])) {
        const subObj = byId.get(id);
        if (subObj?.type_id === TYPE_ID.POINT) {
          candidateDeletedPoints.add(id);
          continue;
        }
        if (
          subObj?.type_id === TYPE_ID.RECT_POSITION ||
          subObj?.type_id === TYPE_ID.DIAMOND_POSITION ||
          subObj?.type_id === TYPE_ID.LINE_ATTACHMENT
        ) {
          deletedAnchorIds.add(id);
        }
        removedObjectIds.add(id);
      }
    }
  };

  for (const target of patch.removeTargets) {
    const allTargets = [
      ...parsed.rects.map((r) => ({ objectId: r.objectId, name: r.name, kind: "rect" as const })),
      ...parsed.lines.map((l) => ({ objectId: l.objectId, name: l.name, kind: "line" as const })),
      ...parsed.groups.map((g) => ({ objectId: g.objectId, name: g.name, kind: "group" as const })),
    ];
    const match = resolveShapeTarget(allTargets, target, "shape/line/group");
    const obj = byId.get(match.objectId);
    if (obj) {
      markShapeAndOwnedDeleted(obj);
      removedTargetNames.push(match.objectId);
    }
  }

  let deletedMore = true;
  while (deletedMore && deletedAnchorIds.size > 0) {
    deletedMore = false;
    for (const line of parsed.lines) {
      if (removedObjectIds.has(line.objectId)) continue;
      const lineObj = byId.get(line.objectId);
      if (!lineObj) continue;
      const endIds = asStringArray(lineObj.segment_end_refs);
      const touchesDeleted = endIds.some((eid) => {
        const endObj = byId.get(eid);
        const posRef = typeof endObj?.position_ref === "string" ? endObj.position_ref : "";
        return deletedAnchorIds.has(posRef);
      });
      if (touchesDeleted) {
        markShapeAndOwnedDeleted(lineObj);
        deletedMore = true;
      }
    }
  }

  // Delete candidate points only if no surviving object still references them (protects shared anchors).
  for (const ptId of candidateDeletedPoints) {
    const stillUsed = doc.object_list.some(
      (o) =>
        !removedObjectIds.has(o.object_id) &&
        (o.frame_anchor_ref === ptId ||
          o.anchor_point === ptId ||
          o.position_ref === ptId ||
          (Array.isArray(o.position_refs) && o.position_refs.includes(ptId)))
    );
    if (!stillUsed) {
      removedObjectIds.add(ptId);
    }
  }

  // Delete orphaned type_id: 24 attachments left behind when a tapper line is removed (M5).
  for (const attId of candidateDeletedAttachments) {
    if (removedObjectIds.has(attId)) continue;
    const stillUsed = doc.object_list.some(
      (o) =>
        !removedObjectIds.has(o.object_id) &&
        o.type_id === TYPE_ID.LINE_END &&
        o.position_ref === attId
    );
    if (!stillUsed) {
      removedObjectIds.add(attId);
      for (const o of doc.object_list) {
        if (
          !removedObjectIds.has(o.object_id) &&
          o.type_id === TYPE_ID.LINE &&
          Array.isArray(o.position_refs) &&
          o.position_refs.includes(attId)
        ) {
          o.position_refs = asStringArray(o.position_refs).filter((pid) => pid !== attId);
        }
      }
    }
  }

  // 3. Update existing edges
  const activeRects = parsed.rects.filter((r) => !removedObjectIds.has(r.objectId));
  for (const upd of patch.updateEdges) {
    const line = resolveShapeTarget(
      parsed.lines.filter((l) => !removedObjectIds.has(l.objectId)),
      upd.target,
      "line"
    );
    const lineObj = byId.get(line.objectId)!;
    if (upd.name !== undefined) {
      lineObj.name = upd.name;
    }

    const endIds = asStringArray(lineObj.segment_end_refs);
    const firstEndObj = endIds[0] ? byId.get(endIds[0]) : undefined;
    const lastEndObj = endIds.length > 0 ? byId.get(endIds[endIds.length - 1]!) : undefined;

    if (firstEndObj) {
      if (upd.startHead !== undefined) {
        const code = HEAD_TYPE_TO_CODE[upd.startHead];
        if (code === 0) delete firstEndObj.head_type;
        else firstEndObj.head_type = code;
      } else if (upd.startArrow !== undefined) {
        if (upd.startArrow) firstEndObj.head_type = HEAD_TYPE.ARROW;
        else delete firstEndObj.head_type;
      }
    }
    if (lastEndObj) {
      if (upd.endHead !== undefined) {
        const code = HEAD_TYPE_TO_CODE[upd.endHead];
        if (code === 0) delete lastEndObj.head_type;
        else lastEndObj.head_type = code;
      } else if (upd.endArrow !== undefined) {
        if (upd.endArrow) lastEndObj.head_type = HEAD_TYPE.ARROW;
        else delete lastEndObj.head_type;
      }
    }

    if (upd.headNotation !== undefined) {
      lineObj.head_notation = HEAD_NOTATION_TO_CODE[upd.headNotation];
    }
    if (upd.lineStyle !== undefined) {
      lineObj.line_style = LINE_STYLE_TO_CODE[upd.lineStyle];
    }
    if (upd.lineType !== undefined) {
      lineObj.line_type = LINE_TYPE_TO_CODE[upd.lineType];
    }
    const impliedDashed =
      upd.lineStyle === "dashed-light" || upd.lineStyle === "dashed-heavy";
    if (upd.dashed === false) {
      lineObj.line_dash_enabled = false;
      delete lineObj.line_dash;
    } else if (upd.dash !== undefined || upd.dashed === true || impliedDashed) {
      const d = upd.dash ?? { painted: 2, unpainted: 1, offset: 0 };
      lineObj.line_dash_enabled = true;
      lineObj.line_dash = { p: d.painted, u: d.unpainted, o: d.offset };
    } else if (upd.lineStyle !== undefined && !impliedDashed) {
      // Switching to a non-dashed lineStyle clears stale dashing unless explicitly re-enabled
      lineObj.line_dash_enabled = false;
      delete lineObj.line_dash;
    }
    if (upd.color !== undefined) {
      lineObj.content_color = parseHexColorToTixelColor(upd.color);
    }
    if (upd.startHeadChar !== undefined) {
      if (upd.startHeadChar === "") {
        delete lineObj.line_head_start_tixel;
      } else {
        lineObj.line_head_start_tixel = upd.startHeadChar;
        if (firstEndObj && (firstEndObj.head_type === undefined || firstEndObj.head_type === 0)) {
          firstEndObj.head_type = HEAD_TYPE.ARROW;
        }
      }
    }
    if (upd.endHeadChar !== undefined) {
      if (upd.endHeadChar === "") {
        delete lineObj.line_head_end_tixel;
      } else {
        lineObj.line_head_end_tixel = upd.endHeadChar;
        if (lastEndObj && (lastEndObj.head_type === undefined || lastEndObj.head_type === 0)) {
          lastEndObj.head_type = HEAD_TYPE.ARROW;
        }
      }
    }

    if (upd.from !== undefined && firstEndObj) {
      const targetRect = resolveShapeTarget(activeRects, upd.from, "shape");
      const side: Side = upd.fromSide ?? "bottom";
      const anchorId = targetRect.sideAnchorIds[side];
      if (!anchorId) {
        throw new Error(`Shape "${targetRect.name}" has no "${side}" attachment anchor.`);
      }
      firstEndObj.position_ref = anchorId;
    }

    if (upd.to !== undefined && lastEndObj) {
      const targetRect = resolveShapeTarget(activeRects, upd.to, "shape");
      const side: Side = upd.toSide ?? "top";
      const anchorId = targetRect.sideAnchorIds[side];
      if (!anchorId) {
        throw new Error(`Shape "${targetRect.name}" has no "${side}" attachment anchor.`);
      }
      lastEndObj.position_ref = anchorId;
    }

    if (upd.label !== undefined) {
      const getPt = (ep: typeof line.start) => {
        if (ep.kind === "point") return { x: ep.x, y: ep.y };
        if (ep.kind === "rect") {
          const r = activeRects.find((x) => x.objectId === ep.rectId);
          if (r) return sideMidpoint(r, ep.side);
        }
        return { x: 10, y: 10 };
      };
      const sp = getPt(line.start);
      const ep = getPt(line.end);
      const natural = computeNaturalRectSize(upd.label, false);
      const pos = findFreePosition(
        activeRects.filter((r) => !r.isContainer),
        natural.width,
        natural.height,
        Math.round((sp.x + ep.x) / 2) + 2,
        Math.round((sp.y + ep.y) / 2)
      );
      const lblBuilt = buildRectObjects(docId, {
        name: upd.label.replace(/\n/g, " "),
        text: upd.label,
        x: pos.x,
        y: pos.y,
        width: natural.width,
        height: natural.height,
        bordered: false,
      });
      doc.object_list.push(...lblBuilt.objects);
      for (const o of lblBuilt.objects) byId.set(o.object_id, o);
      if (line.groupId) {
        const gObj = byId.get(line.groupId);
        if (gObj) {
          const gRefs = asStringArray(gObj.subshape_refs);
          gRefs.unshift(lblBuilt.objectId);
          gObj.subshape_refs = gRefs;
        } else {
          subshapeRefs.unshift(lblBuilt.objectId);
        }
      } else {
        subshapeRefs.unshift(lblBuilt.objectId);
      }
    }

    updatedEdgeIds.push(line.objectId);
  }

  // 4. Prepare group resolution (supports both existing groups and newly added groups in any order — H1 & M2)
  const activeExistingGroups = parsed.groups.filter((g) => !removedObjectIds.has(g.objectId));
  const newGroupIds = new Map<string, string>();
  for (const g of patch.addGroups) {
    if (newGroupIds.has(g.id) || activeExistingGroups.some((eg) => eg.objectId === g.id)) {
      throw new Error(`Duplicate group id "${g.id}" in addGroups.`);
    }
    const gid = newUuid();
    newGroupIds.set(g.id, gid);
    addedGroups[g.id] = gid;
  }

  const resolveGroupRef = (groupRef: string): string => {
    const fromNew = newGroupIds.get(groupRef);
    if (fromNew) return fromNew;
    const match = resolveShapeTarget(activeExistingGroups, groupRef, "group");
    return match.objectId;
  };

  // Validate addGroups parents and detect cycles before creating objects (H1)
  const parentOfNewGroup = new Map<string, string>();
  for (const g of patch.addGroups) {
    if (g.parent) {
      const parentObjId = resolveGroupRef(g.parent);
      parentOfNewGroup.set(newGroupIds.get(g.id)!, parentObjId);
    }
  }
  const existingParentMap = new Map(
    activeExistingGroups
      .filter((g) => g.parentGroupId !== undefined)
      .map((g) => [g.objectId, g.parentGroupId!])
  );
  for (const [gid] of parentOfNewGroup) {
    const seen = new Set<string>([gid]);
    let cur: string | undefined = parentOfNewGroup.get(gid);
    while (cur) {
      if (seen.has(cur)) {
        throw new Error(`Cycle detected in addGroups hierarchy involving "${cur}".`);
      }
      seen.add(cur);
      cur = parentOfNewGroup.get(cur) ?? existingParentMap.get(cur);
    }
  }

  // Pass 1 of addGroups: instantiate all new group objects up front so any order of child/parent works (H1).
  for (const g of patch.addGroups) {
    const gid = newGroupIds.get(g.id)!;
    const built = buildGroupObjects(docId, {
      objectId: gid,
      name: g.name ?? g.id,
      allowSubshapeSelection: g.allowSubshapeSelection,
      subshapeRefs: [],
    });
    doc.object_list.push(...built.objects);
    for (const o of built.objects) byId.set(o.object_id, o);
  }
  // Attach each new group to its parent group (existing or new) or canvas root.
  for (const g of patch.addGroups) {
    const gid = newGroupIds.get(g.id)!;
    const parentObjId = parentOfNewGroup.get(gid);
    if (parentObjId) {
      const parentObj = byId.get(parentObjId)!;
      const pRefs = asStringArray(parentObj.subshape_refs);
      pRefs.unshift(gid);
      parentObj.subshape_refs = pRefs;
    } else {
      subshapeRefs.unshift(gid);
    }
  }

  const computeTargetGroupOrigin = (groupObjId: string | undefined): GridPoint => {
    let cur: string | undefined = groupObjId;
    let ox = 0;
    let oy = 0;
    while (cur) {
      const gObj = byId.get(cur);
      if (gObj && typeof gObj.origin === "string") {
        const pt = parsePoint(gObj.origin);
        ox += pt.x;
        oy += pt.y;
      }
      cur = parentOfNewGroup.get(cur) ?? existingParentMap.get(cur);
    }
    return { x: ox, y: oy };
  };

  const placeNewShapeIds = (
    ids: readonly string[],
    groupRef: string | undefined,
    appendToEnd: boolean
  ): void => {
    if (groupRef) {
      const targetGroupId = resolveGroupRef(groupRef);
      const gObj = byId.get(targetGroupId)!;
      const gRefs = asStringArray(gObj.subshape_refs);
      if (appendToEnd) gRefs.push(...ids);
      else gRefs.unshift(...ids);
      gObj.subshape_refs = gRefs;
      return;
    }
    if (appendToEnd) subshapeRefs.push(...ids);
    else subshapeRefs.unshift(...ids);
  };

  // 5. Add new containers, nodes, and edges conservatively into free space
  const existingBoxes: BoxBounds[] = activeRects
    .filter((r) => !r.isContainer)
    .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));

  const shapeLookup = new Map<string, ShapeAnchorLookup>();
  const keyOwners = new Map<string, Set<string>>();
  const ambiguousNames = new Set<string>();
  const nonAttachableNames = new Set<string>();
  const registerNamedKey = (key: string, ownerId: string, entry: ShapeAnchorLookup): void => {
    const owners = keyOwners.get(key) ?? new Set<string>();
    owners.add(ownerId);
    keyOwners.set(key, owners);
    if (owners.size > 1) {
      ambiguousNames.add(key);
      shapeLookup.delete(key);
    } else {
      shapeLookup.set(key, entry);
    }
  };

  for (const r of activeRects) {
    if (
      r.sideAnchorIds.top &&
      r.sideAnchorIds.left &&
      r.sideAnchorIds.right &&
      r.sideAnchorIds.bottom
    ) {
      const entry: ShapeAnchorLookup = {
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        sideAnchorIds: {
          top: r.sideAnchorIds.top,
          left: r.sideAnchorIds.left,
          right: r.sideAnchorIds.right,
          bottom: r.sideAnchorIds.bottom,
        },
      };
      shapeLookup.set(r.objectId, entry);
      registerNamedKey(r.name, r.objectId, entry);
    } else if (r.kind === "triangle") {
      nonAttachableNames.add(r.objectId);
      nonAttachableNames.add(r.name);
    }
  }

  const newItemObjectIdsBySemantic = new Map<string, string[]>();

  for (const c of patch.addContainers) {
    const width = c.width ?? Math.max(displayWidth(c.label) + 6, 20);
    const height = c.height ?? 10;
    const pos =
      c.x !== undefined && c.y !== undefined
        ? { x: c.x, y: c.y }
        : findFreePosition(
            activeRects.map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })),
            width,
            height,
            2,
            2
          );
    const targetGroupOrigin = c.group
      ? computeTargetGroupOrigin(resolveGroupRef(c.group))
      : { x: 0, y: 0 };
    const built = buildRectObjects(docId, {
      name: c.name ?? c.label,
      text: c.label,
      x: pos.x - targetGroupOrigin.x,
      y: pos.y - targetGroupOrigin.y,
      width,
      height,
      bordered: true,
      topAligned: true,
      borderStyle: c.borderStyle,
      borderChars: c.borderChars,
      dashed: c.dashed,
      borderDash: c.borderDash,
      background: c.background,
      backgroundChar: c.backgroundChar,
      color: c.color,
      borderColor: c.borderColor,
      backgroundColor: c.backgroundColor,
      textColor: c.textColor,
      shadow: c.shadow,
      font: c.font,
    });
    doc.object_list.push(...built.objects);
    for (const o of built.objects) byId.set(o.object_id, o);
    placeNewShapeIds([built.objectId], c.group, true);
    addedContainers[c.id] = built.objectId;
    newItemObjectIdsBySemantic.set(c.id, [built.objectId]);
    const entry: ShapeAnchorLookup = {
      rect: { x: pos.x, y: pos.y, width, height },
      sideAnchorIds: built.sideAnchorIds,
    };
    shapeLookup.set(built.objectId, entry);
    registerNamedKey(c.id, built.objectId, entry);
    registerNamedKey(c.name ?? c.label, built.objectId, entry);
  }

  for (const n of patch.addNodes) {
    const sz = computeNodeMetrics(n);
    const width = sz.width;
    const height = sz.height;

    let prefX = 2;
    let prefY = 2;
    if (n.container && shapeLookup.has(n.container)) {
      const cBox = shapeLookup.get(n.container)!.rect;
      prefX = cBox.x + 2;
      prefY = cBox.y + 3;
    } else if (n.near && shapeLookup.has(n.near)) {
      const tBox = shapeLookup.get(n.near)!.rect;
      prefX = tBox.x + tBox.width + 2;
      prefY = tBox.y;
    }

    const pos =
      n.x !== undefined && n.y !== undefined
        ? { x: n.x, y: n.y }
        : findFreePosition(existingBoxes, width, height, prefX, prefY);

    const targetGroupOrigin = n.group
      ? computeTargetGroupOrigin(resolveGroupRef(n.group))
      : { x: 0, y: 0 };
    const localX = pos.x - targetGroupOrigin.x;
    const localY = pos.y - targetGroupOrigin.y;

    let mainId: string;
    let placedIds: string[];
    let sideAnchorIds: Record<Side, string> | undefined;

    if (n.kind === "diamond") {
      const built = buildDiamondObjects(docId, {
        name: n.name ?? n.id,
        text: sz.text,
        x: localX,
        y: localY,
        radius: sz.radius ?? 3,
        bordered: sz.bordered,
        borderChars: n.borderChars,
        background: n.background,
        backgroundChar: n.backgroundChar,
        color: n.color,
        borderColor: n.borderColor,
        backgroundColor: n.backgroundColor,
        textColor: n.textColor,
        shadow: n.shadow,
        font: sz.font,
        textAlignment: n.textAlignment,
      });
      doc.object_list.push(...built.objects);
      for (const o of built.objects) byId.set(o.object_id, o);
      mainId = built.objectId;
      placedIds = [...(built.overlayShapeIds ?? []), built.objectId];
      sideAnchorIds = built.sideAnchorIds;
    } else if (n.kind === "ellipse") {
      const built = buildEllipseObjects(docId, {
        name: n.name ?? n.id,
        text: sz.text,
        x: localX,
        y: localY,
        width,
        height,
        bordered: sz.bordered,
        borderChar: n.borderChar,
        background: n.background,
        backgroundChar: n.backgroundChar,
        color: n.color,
        borderColor: n.borderColor,
        backgroundColor: n.backgroundColor,
        textColor: n.textColor,
        shadow: n.shadow,
        font: sz.font,
        textAlignment: n.textAlignment,
      });
      doc.object_list.push(...built.objects);
      for (const o of built.objects) byId.set(o.object_id, o);
      mainId = built.objectId;
      placedIds = [...(built.overlayShapeIds ?? []), built.objectId];
      sideAnchorIds = built.sideAnchorIds;
    } else if (n.kind === "triangle") {
      const built = buildTriangleObjects(docId, {
        name: n.name ?? n.id,
        x: localX,
        y: localY,
        orientation: sz.orientation ?? "up",
        length: sz.length ?? 6,
        color: n.color,
        shadow: n.shadow,
      });
      doc.object_list.push(...built.objects);
      for (const o of built.objects) byId.set(o.object_id, o);
      mainId = built.objectId;
      placedIds = [built.objectId];
      nonAttachableNames.add(n.id);
      if (n.name) nonAttachableNames.add(n.name);
    } else {
      const built = buildRectObjects(docId, {
        name: n.name ?? n.id,
        text: sz.text,
        x: localX,
        y: localY,
        width,
        height,
        bordered: sz.bordered,
        borderStyle: n.borderStyle,
        borderChars: n.borderChars,
        dashed: n.dashed,
        borderDash: n.borderDash,
        background: n.background,
        backgroundChar: n.backgroundChar,
        color: n.color,
        borderColor: n.borderColor,
        backgroundColor: n.backgroundColor,
        textColor: n.textColor,
        shadow: n.shadow,
        font: sz.font,
        textAlignment: sz.textAlignment,
        textPosition: n.textPosition,
      });
      doc.object_list.push(...built.objects);
      for (const o of built.objects) byId.set(o.object_id, o);
      mainId = built.objectId;
      placedIds = [built.objectId];
      sideAnchorIds = built.sideAnchorIds;
    }

    placeNewShapeIds(placedIds, n.group, false);
    existingBoxes.push({ x: pos.x, y: pos.y, width, height });
    addedNodes[n.id] = mainId;
    newItemObjectIdsBySemantic.set(n.id, placedIds);
    if (sideAnchorIds) {
      const entry: ShapeAnchorLookup = {
        rect: { x: pos.x, y: pos.y, width, height },
        sideAnchorIds,
      };
      shapeLookup.set(mainId, entry);
      registerNamedKey(n.id, mainId, entry);
      if (n.name) registerNamedKey(n.name, mainId, entry);
    }
  }

  if (patch.addEdges.length > 0) {
    const existingLines = new Map<string, ExistingLineLookup>();
    const existingLineNameOwners = new Map<string, Set<string>>();
    const ambiguousLineNames = new Set<string>();
    const epCoords = (ep: ParsedDocument["lines"][number]["start"]): GridPoint | undefined => {
      if (ep.kind === "point") return { x: ep.x, y: ep.y };
      if (ep.kind === "rect") {
        const r = activeRects.find((x) => x.objectId === ep.rectId);
        if (r) return sideMidpoint(r, ep.side);
      }
      return undefined;
    };
    for (const l of parsed.lines) {
      if (removedObjectIds.has(l.objectId)) continue;
      const sp = epCoords(l.start);
      const ep = epCoords(l.end);
      const pts: GridPoint[] = [...(sp ? [sp] : []), ...l.waypoints, ...(ep ? [ep] : [])];
      const entry: ExistingLineLookup = {
        objectId: l.objectId,
        points: pts.length > 0 ? pts : [{ x: 0, y: 0 }],
      };
      existingLines.set(l.objectId, entry);
      const owners = existingLineNameOwners.get(l.name) ?? new Set<string>();
      owners.add(l.objectId);
      existingLineNameOwners.set(l.name, owners);
      if (owners.size > 1) {
        ambiguousLineNames.add(l.name);
        existingLines.delete(l.name);
      } else {
        existingLines.set(l.name, entry);
      }
    }

    const routed = routeEdges({
      edges: patch.addEdges,
      shapes: shapeLookup,
      ambiguousNames,
      nonAttachableNames,
      existingLines,
      ambiguousLineNames,
      asciiHeads: patch.asciiHeads,
      nonContainerBoxes: activeRects
        .filter((r) => !r.isContainer)
        .map((r) => ({
          semanticId: r.objectId,
          name: r.name,
          text: r.text,
          kind: r.kind,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          bordered: r.bordered,
          topAligned: r.topAligned,
          isContainer: false,
        })),
      containers: activeRects
        .filter((r) => r.isContainer)
        .map((r) => ({
          semanticId: r.objectId,
          name: r.name,
          text: r.text,
          kind: r.kind,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          bordered: r.bordered,
          topAligned: r.topAligned,
          isContainer: true,
        })),
    });

    const materialized = materializeRoutedLines({
      docId,
      routedLines: routed.lines,
      existingLinesById: byId,
    });
    doc.object_list.push(...materialized.objects);
    for (const o of materialized.objects) byId.set(o.object_id, o);
    materialized.lineIds.forEach((lid, idx) => {
      const targetGroupRef = routed.lineGroups[idx];
      placeNewShapeIds([lid], targetGroupRef, false);
      addedEdges.push(lid);
      const semEdgeId = routed.lineEdgeIds[idx];
      if (semEdgeId) {
        const list = newItemObjectIdsBySemantic.get(semEdgeId) ?? [];
        list.push(lid);
        newItemObjectIdsBySemantic.set(semEdgeId, list);
      }
    });
    routed.edgeLabels.forEach((lblInput, idx) => {
      const built = buildRectObjects(docId, lblInput);
      doc.object_list.push(...built.objects);
      for (const o of built.objects) byId.set(o.object_id, o);
      placeNewShapeIds([built.objectId], routed.edgeLabelGroups[idx], false);
    });
  }

  // Pass 2 of addGroups: move explicitly listed `members` into each new group,
  // compensating coordinates if an existing member came from a group with a non-zero origin (M1).
  if (patch.addGroups.length > 0) {
    const parsedLineById = new Map(parsed.lines.map((l) => [l.objectId, l]));
    const parsedGroupById = new Map(activeExistingGroups.map((g) => [g.objectId, g]));
    const companionLabelIds = new Set<string>(
      parsed.rects.flatMap((r) => (r.labelRectId ? [r.labelRectId] : []))
    );
    const newlyAddedShapeIds = new Set<string>([
      ...Object.values(addedContainers),
      ...Object.values(addedNodes),
      ...addedEdges,
    ]);
    // Also mark companion labels of newly added diamonds/ellipses
    for (const ids of newItemObjectIdsBySemantic.values()) {
      for (const id of ids) {
        if (!newlyAddedShapeIds.has(id)) companionLabelIds.add(id);
      }
    }

    const compensateReparentedOrigin = (objId: string, destGroupObjId: string): void => {
      if (companionLabelIds.has(objId)) return;
      let oldGroupId: string | undefined;
      const sh = parsedShapeById.get(objId);
      if (sh) oldGroupId = sh.groupId;
      else if (parsedLineById.has(objId)) oldGroupId = parsedLineById.get(objId)!.groupId;
      else if (parsedGroupById.has(objId)) oldGroupId = parsedGroupById.get(objId)!.parentGroupId;
      else if (!newlyAddedShapeIds.has(objId)) return;

      const oldOrigin = computeAccumulatedGroupOrigin(oldGroupId, parsed, byId);
      const destOrigin = computeTargetGroupOrigin(destGroupObjId);
      const delta = { x: oldOrigin.x - destOrigin.x, y: oldOrigin.y - destOrigin.y };
      if (delta.x === 0 && delta.y === 0) return;

      const obj = byId.get(objId);
      if (!obj) return;
      if (obj.type_id === TYPE_ID.TRIANGLE) {
        const tri = obj.triangle as Record<string, unknown> | undefined;
        if (tri && typeof tri.origin_x === "number" && typeof tri.origin_y === "number") {
          tri.origin_x += delta.x;
          tri.origin_y += delta.y;
        }
      } else {
        const curOrigin = parsePoint(typeof obj.origin === "string" ? obj.origin : undefined);
        obj.origin = formatPoint(curOrigin.x + delta.x, curOrigin.y + delta.y);
      }
    };

    const resolveGroupMemberIds = (memberKey: string): string[] => {
      const fromNew = newItemObjectIdsBySemantic.get(memberKey);
      if (fromNew) return fromNew;
      const fromNewGroup = newGroupIds.get(memberKey);
      if (fromNewGroup) return [fromNewGroup];
      const allExisting = [
        ...activeRects.map((r) => ({ objectId: r.objectId, name: r.name })),
        ...parsed.lines
          .filter((l) => !removedObjectIds.has(l.objectId))
          .map((l) => ({ objectId: l.objectId, name: l.name })),
        ...activeExistingGroups.map((g) => ({ objectId: g.objectId, name: g.name })),
      ];
      const match = resolveShapeTarget(allExisting, memberKey, "group member");
      const shape = parsedShapeById.get(match.objectId);
      return shape?.labelRectId ? [shape.labelRectId, match.objectId] : [match.objectId];
    };

    const removeFromAllParents = (ids: ReadonlySet<string>, exceptGroupId: string): void => {
      for (let i = subshapeRefs.length - 1; i >= 0; i--) {
        if (ids.has(subshapeRefs[i]!)) subshapeRefs.splice(i, 1);
      }
      for (const o of doc.object_list) {
        if (o.type_id === TYPE_ID.GROUP && o.object_id !== exceptGroupId) {
          o.subshape_refs = asStringArray(o.subshape_refs).filter((id) => !ids.has(id));
        }
      }
    };

    for (const g of patch.addGroups) {
      if (!g.members || g.members.length === 0) continue;
      const gid = newGroupIds.get(g.id)!;
      const gObj = byId.get(gid)!;
      const memberIds: string[] = [];
      for (const m of g.members) {
        const resolvedIds = resolveGroupMemberIds(m);
        for (const mid of resolvedIds) {
          if (mid === gid) {
            throw new Error(`Group "${g.id}" cannot list itself as a member.`);
          }
          // Only compensate non-companion-label items (companion labels follow their owner's center anchor).
          if (!parsedShapeById.has(mid) || parsedShapeById.get(mid)!.objectId === mid) {
            compensateReparentedOrigin(mid, gid);
          }
        }
        memberIds.push(...resolvedIds);
      }
      const uniqueMembers = [...new Set(memberIds)];
      removeFromAllParents(new Set(uniqueMembers), gid);
      const currentRefs = asStringArray(gObj.subshape_refs);
      const existingSet = new Set(currentRefs);
      for (const mid of uniqueMembers) {
        if (!existingSet.has(mid)) {
          currentRefs.push(mid);
          existingSet.add(mid);
        }
      }
      gObj.subshape_refs = currentRefs;
    }
  }

  // Finalize object_list, canvas subshape_refs, and every group's subshape_refs
  doc.object_list = doc.object_list.filter((o) => !removedObjectIds.has(o.object_id));
  canvasObj.subshape_refs = subshapeRefs.filter((id) => !removedObjectIds.has(id));
  for (const o of doc.object_list) {
    if (o.type_id === TYPE_ID.GROUP) {
      o.subshape_refs = asStringArray(o.subshape_refs).filter((id) => !removedObjectIds.has(id));
    }
  }

  // Optional full re-layout: re-extract full v2 semantic spec (preserving nested containers,
  // diamonds, ellipses, triangles, banners, styles, groups, parallel pairs, live T-junctions,
  // unlifted free lines with remapped anchors/attachments, and unmodeled/unknown objects) and remap returned IDs.
  if (patch.relayout) {
    const reparsed = parseDocument(doc);
    const preRelayoutById = new Map<string, MonoJsonObject>(
      doc.object_list.map((o) => [o.object_id, o])
    );

    const smallestEnclosingContainer = (item: ParsedShape): string | undefined => {
      const parents = reparsed.rects.filter(
        (c) =>
          c.isContainer &&
          c.objectId !== item.objectId &&
          item.x >= c.x &&
          item.y >= c.y &&
          item.x + item.width <= c.x + c.width &&
          item.y + item.height <= c.y + c.height
      );
      parents.sort((a, b) => a.width * a.height - b.width * b.height);
      return parents[0]?.objectId;
    };

    const groups: GroupSpec[] = reparsed.groups.map((g) => ({
      id: g.objectId,
      name: g.name,
      ...(g.parentGroupId ? { parent: g.parentGroupId } : {}),
      allowSubshapeSelection: g.allowSubshapeSelection,
    }));

    const containers: ContainerSpec[] = reparsed.rects
      .filter((r) => r.isContainer)
      .map((c) => {
        const parent = smallestEnclosingContainer(c);
        return {
          id: c.objectId,
          label: c.text || c.name,
          name: c.name,
          ...(parent ? { parent } : {}),
          ...(c.groupId ? { group: c.groupId } : {}),
          paddingX: 2,
          paddingY: 1,
          ...(c.borderStyle ? { borderStyle: c.borderStyle } : {}),
          ...(c.borderChars ? { borderChars: c.borderChars } : {}),
          ...(c.dashed ? { dashed: true } : {}),
          ...(c.borderDash ? { borderDash: c.borderDash } : {}),
          ...(c.background ? { background: c.background } : {}),
          ...(c.backgroundChar !== undefined ? { backgroundChar: c.backgroundChar } : {}),
          ...(c.color ? { color: c.color } : {}),
          ...(c.borderColor ? { borderColor: c.borderColor } : {}),
          ...(c.backgroundColor ? { backgroundColor: c.backgroundColor } : {}),
          ...(c.textColor ? { textColor: c.textColor } : {}),
          ...(c.shadow ? { shadow: c.shadow } : {}),
          ...(c.font ? { font: c.font } : {}),
        };
      });

    const nodes: NodeSpec[] = reparsed.rects
      .filter((r) => !r.isContainer)
      .map((n) => {
        const parent = smallestEnclosingContainer(n);
        return {
          id: n.objectId,
          text: n.text,
          name: n.name,
          kind: n.kind,
          bordered: n.bordered,
          ...(parent ? { container: parent } : {}),
          ...(n.groupId ? { group: n.groupId } : {}),
          ...(n.borderStyle ? { borderStyle: n.borderStyle } : {}),
          ...(n.borderChars ? { borderChars: n.borderChars } : {}),
          ...(n.borderChar ? { borderChar: n.borderChar } : {}),
          ...(n.dashed ? { dashed: true } : {}),
          ...(n.borderDash ? { borderDash: n.borderDash } : {}),
          ...(n.background ? { background: n.background } : {}),
          ...(n.backgroundChar !== undefined ? { backgroundChar: n.backgroundChar } : {}),
          ...(n.color ? { color: n.color } : {}),
          ...(n.borderColor ? { borderColor: n.borderColor } : {}),
          ...(n.backgroundColor ? { backgroundColor: n.backgroundColor } : {}),
          ...(n.textColor ? { textColor: n.textColor } : {}),
          ...(n.shadow ? { shadow: n.shadow } : {}),
          ...(n.font ? { font: n.font } : {}),
          ...(n.textAlignment ? { textAlignment: n.textAlignment } : {}),
          ...(n.textPosition ? { textPosition: n.textPosition } : {}),
          ...(n.radius !== undefined ? { radius: n.radius } : {}),
          ...(n.orientation ? { orientation: n.orientation } : {}),
          ...(n.length !== undefined ? { length: n.length } : {}),
        };
      });

    const nonContainerRects = reparsed.rects.filter((r) => !r.isContainer);
    const matchPointToRect = (pt: { x: number; y: number }): string | undefined => {
      let bestId: string | undefined;
      let bestDist = Infinity;
      for (const r of nonContainerRects) {
        if (!r.sideAnchorIds.top) continue;
        const dx =
          pt.x < r.x ? r.x - pt.x : pt.x >= r.x + r.width ? pt.x - (r.x + r.width - 1) : 0;
        const dy =
          pt.y < r.y ? r.y - pt.y : pt.y >= r.y + r.height ? pt.y - (r.y + r.height - 1) : 0;
        const dist = dx + dy;
        if (dist <= 2 && dist < bestDist) {
          bestDist = dist;
          bestId = r.objectId;
        }
      }
      return bestId;
    };

    const edges: EdgeSpec[] = [];
    const consumedLineIds = new Set<string>();
    const emittedEdgeIds = new Set<string>();
    const parallelRevToFwd = new Map<string, string>();
    const linePolylineById = new Map<string, readonly GridPoint[]>();

    const endpointCoords = (
      ep: (typeof reparsed.lines)[number]["start"]
    ): GridPoint | undefined => {
      if (ep.kind === "point") return { x: ep.x, y: ep.y };
      if (ep.kind === "rect") {
        const r = reparsed.rects.find((x) => x.objectId === ep.rectId);
        if (r) return sideMidpoint(r, ep.side);
      }
      return undefined;
    };

    for (const l of reparsed.lines) {
      const sp = endpointCoords(l.start);
      const ep = endpointCoords(l.end);
      if (sp && ep) {
        linePolylineById.set(l.objectId, [sp, ...l.waypoints, ep]);
      }
    }

    const extractLineStyleProps = (l: (typeof reparsed.lines)[number]) => ({
      ...(l.groupId ? { group: l.groupId } : {}),
      ...(l.startHead !== "none" ? { startHead: l.startHead } : {}),
      ...(l.endHead !== "none" ? { endHead: l.endHead } : {}),
      ...(l.startHeadChar ? { startHeadChar: l.startHeadChar } : {}),
      ...(l.endHeadChar ? { endHeadChar: l.endHeadChar } : {}),
      ...(l.headNotation ? { headNotation: l.headNotation } : {}),
      ...(l.lineStyle ? { lineStyle: l.lineStyle } : {}),
      ...(l.lineType ? { lineType: l.lineType } : {}),
      ...(l.dashed ? { dashed: true } : {}),
      ...(l.dash ? { dash: l.dash } : {}),
      ...(l.color ? { color: l.color } : {}),
    });

    // Pass 1: detect parallel (fwd)/(rev) pairs
    for (const l of reparsed.lines) {
      if (consumedLineIds.has(l.objectId)) continue;
      if (l.name.endsWith(" (fwd)")) {
        const base = l.name.slice(0, -" (fwd)".length);
        const rev = reparsed.lines.find(
          (other) => !consumedLineIds.has(other.objectId) && other.name === `${base} (rev)`
        );
        if (rev) {
          const fromId =
            l.start.kind === "rect"
              ? l.start.rectId
              : l.start.kind === "point"
                ? matchPointToRect(l.start)
                : undefined;
          const toId =
            l.end.kind === "rect"
              ? l.end.rectId
              : l.end.kind === "point"
                ? matchPointToRect(l.end)
                : undefined;
          if (fromId && toId && fromId !== toId) {
            edges.push({
              id: l.objectId,
              name: base,
              from: fromId,
              to: toId,
              fromSide: "auto",
              toSide: "auto",
              startArrow: false,
              endArrow: true,
              bidirectional: "parallel",
              ...extractLineStyleProps(l),
            });
            consumedLineIds.add(l.objectId);
            consumedLineIds.add(rev.objectId);
            emittedEdgeIds.add(l.objectId);
            parallelRevToFwd.set(rev.objectId, l.objectId);
            continue;
          }
        }
      }
    }

    // Pass 2: shape-to-shape edges
    for (const l of reparsed.lines) {
      if (consumedLineIds.has(l.objectId)) continue;
      if (l.start.kind === "rect" && l.end.kind === "rect") {
        edges.push({
          id: l.objectId,
          name: l.name,
          from: l.start.rectId,
          to: l.end.rectId,
          fromSide: "auto",
          toSide: "auto",
          startArrow: l.startArrow,
          endArrow: l.endArrow,
          bidirectional:
            l.startHead === "arrow" && l.endHead === "arrow" ? "double-arrow" : "none",
          ...extractLineStyleProps(l),
        });
        consumedLineIds.add(l.objectId);
        emittedEdgeIds.add(l.objectId);
      }
    }

    // Pass 3: live type_id: 24 T-junction taps (supports chained taps) and exact polyline-proximity taps (M3)
    const findTappedLine = (pt: GridPoint): { line: string; at: number } | undefined => {
      let best: { line: string; at: number; dist: number } | undefined;
      for (const e of edges) {
        if (!e.id) continue;
        const poly = linePolylineById.get(e.id);
        if (!poly) continue;
        const { distance, rel } = distanceToExpandedPolyline(pt, poly);
        if (distance <= 1 && (!best || distance < best.dist)) {
          best = { line: e.id, at: rel, dist: distance };
        }
      }
      return best ? { line: best.line, at: best.at } : undefined;
    };

    const resolveLiftedLineTapId = (oldLineId: string): string | undefined => {
      if (emittedEdgeIds.has(oldLineId)) return oldLineId;
      const fwd = parallelRevToFwd.get(oldLineId);
      if (fwd && emittedEdgeIds.has(fwd)) return fwd;
      return undefined;
    };

    let progress = true;
    while (progress) {
      progress = false;
      for (const l of reparsed.lines) {
        if (consumedLineIds.has(l.objectId)) continue;
        const startTapLineId =
          l.start.kind === "line" ? resolveLiftedLineTapId(l.start.lineId) : undefined;
        const endTapLineId =
          l.end.kind === "line" ? resolveLiftedLineTapId(l.end.lineId) : undefined;
        const fromEp =
          l.start.kind === "rect"
            ? l.start.rectId
            : l.start.kind === "line" && startTapLineId
              ? { line: startTapLineId, at: l.start.rel }
              : l.start.kind === "point"
                ? (matchPointToRect(l.start) ?? findTappedLine(l.start))
                : undefined;
        const toEp =
          l.end.kind === "rect"
            ? l.end.rectId
            : l.end.kind === "line" && endTapLineId
              ? { line: endTapLineId, at: l.end.rel }
              : l.end.kind === "point"
                ? (matchPointToRect(l.end) ?? findTappedLine(l.end))
                : undefined;

        if (fromEp && toEp) {
          edges.push({
            id: l.objectId,
            name: l.name,
            from: fromEp,
            to: toEp,
            fromSide: "auto",
            toSide: "auto",
            startArrow: l.startArrow,
            endArrow: l.endArrow,
            bidirectional:
              l.startHead === "arrow" && l.endHead === "arrow" ? "double-arrow" : "none",
            ...extractLineStyleProps(l),
          });
          consumedLineIds.add(l.objectId);
          emittedEdgeIds.add(l.objectId);
          progress = true;
        }
      }
    }

    const unliftedLines = reparsed.lines.filter((l) => !consumedLineIds.has(l.objectId));

    const rebuilt = createMonoJsonFromSpec({
      canvasName: reparsed.canvasName,
      direction: patch.direction ?? "TB",
      ...(patch.spacingX !== undefined ? { spacingX: patch.spacingX } : {}),
      ...(patch.spacingY !== undefined ? { spacingY: patch.spacingY } : {}),
      ...(patch.align !== undefined ? { align: patch.align } : {}),
      ...(patch.asciiHeads !== undefined ? { asciiHeads: patch.asciiHeads } : {}),
      groups,
      containers,
      nodes,
      edges,
    });

    const rebuiltById = new Map<string, MonoJsonObject>(
      rebuilt.doc.object_list.map((o) => [o.object_id, o])
    );
    const canvasRebuilt = rebuilt.doc.object_list.find((o) => o.type_id === TYPE_ID.CANVAS);
    const docRebuilt = rebuilt.doc.object_list.find((o) => o.type_id === TYPE_ID.DOCUMENT);
    const newDocId = docRebuilt?.object_id ?? rebuilt.doc.object_list[0]!.object_id;

    // Preserve extra top-level metadata keys on Document & Canvas across relayout
    const origDocObj = preRelayoutById.get(reparsed.docId);
    if (origDocObj && docRebuilt) {
      for (const [k, v] of Object.entries(origDocObj)) {
        if (!(k in docRebuilt)) {
          docRebuilt[k] = structuredClone(v);
        }
      }
    }
    const origCanvasObj = preRelayoutById.get(reparsed.canvasId);
    if (origCanvasObj && canvasRebuilt) {
      for (const [k, v] of Object.entries(origCanvasObj)) {
        if (!(k in canvasRebuilt)) {
          canvasRebuilt[k] = structuredClone(v);
        }
      }
    }

    // Build oldLineId -> newLineId mapping (including both fwd & rev halves of parallel pairs) for H2
    const rebuiltLineByOldLineId = new Map<string, string>();
    for (const [oldFwdId, newIds] of Object.entries(rebuilt.lineIdsByEdgeId)) {
      if (newIds[0]) rebuiltLineByOldLineId.set(oldFwdId, newIds[0]);
    }
    for (const [oldRevId, oldFwdId] of parallelRevToFwd.entries()) {
      const pairIds = rebuilt.lineIdsByEdgeId[oldFwdId];
      if (pairIds && pairIds[1]) rebuiltLineByOldLineId.set(oldRevId, pairIds[1]);
      else if (pairIds && pairIds[0]) rebuiltLineByOldLineId.set(oldRevId, pairIds[0]);
    }

    // Build old type_id: 24 attachment -> owner line & rel/idx for H2 remapping
    const oldAttachMeta = new Map<
      string,
      { readonly oldLineId: string; readonly rel: number; readonly pointIndex?: number }
    >();
    for (const origLine of doc.object_list) {
      if (origLine.type_id !== TYPE_ID.LINE) continue;
      for (const pid of asStringArray(origLine.position_refs)) {
        const pObj = preRelayoutById.get(pid);
        if (pObj?.type_id === TYPE_ID.LINE_ATTACHMENT) {
          const rel = typeof pObj.line_pt_rel === "number" ? pObj.line_pt_rel : 0.5;
          const ptIdx = typeof pObj.line_pt_idx === "number" ? pObj.line_pt_idx : undefined;
          oldAttachMeta.set(pid, {
            oldLineId: origLine.object_id,
            rel,
            ...(ptIdx !== undefined ? { pointIndex: ptIdx } : {}),
          });
        }
      }
    }

    const insertIntoRebuiltParent = (objId: string, oldGroupId: string | undefined): void => {
      if (oldGroupId) {
        const newGid = rebuilt.groupIds[oldGroupId];
        const newGObj = newGid ? rebuiltById.get(newGid) : undefined;
        if (newGObj) {
          const refs = asStringArray(newGObj.subshape_refs);
          refs.unshift(objId);
          newGObj.subshape_refs = refs;
          return;
        }
      }
      if (canvasRebuilt) {
        const refs = asStringArray(canvasRebuilt.subshape_refs);
        refs.unshift(objId);
        canvasRebuilt.subshape_refs = refs;
      }
    };

    // Preserve unlifted freeform lines verbatim while remapping BOTH rect/diamond/ellipse anchors
    // AND type_id: 24 attachments on lifted target lines so no LINE_END ever dangles (H2).
    if (unliftedLines.length > 0) {
      const oldAnchorToNewAnchor = new Map<string, string>();
      for (const r of reparsed.rects) {
        const rebuiltAnchors = rebuilt.sideAnchorsByNodeId[r.objectId];
        if (!rebuiltAnchors) continue;
        for (const side of ["top", "left", "right", "bottom"] as const) {
          const oldAnchorId = r.sideAnchorIds[side];
          if (oldAnchorId) {
            oldAnchorToNewAnchor.set(oldAnchorId, rebuiltAnchors[side]);
          }
        }
      }

      const copiedIds = new Set<string>();
      for (const ul of unliftedLines) {
        const origLine = preRelayoutById.get(ul.objectId);
        if (!origLine) continue;
        const collectIds = [
          origLine.object_id,
          ...(typeof origLine.content_tixmap_ref === "string"
            ? [origLine.content_tixmap_ref]
            : []),
          ...asStringArray(origLine.position_refs),
          ...asStringArray(origLine.segment_end_refs),
          ...asStringArray(origLine.segment_refs),
        ];
        for (const oid of collectIds) {
          if (copiedIds.has(oid)) continue;
          const o = preRelayoutById.get(oid);
          if (!o) continue;
          const clone: MonoJsonObject = { ...structuredClone(o), doc_ref: newDocId };
          if (clone.type_id === TYPE_ID.LINE_END && typeof clone.position_ref === "string") {
            const remappedAnchor = oldAnchorToNewAnchor.get(clone.position_ref);
            if (remappedAnchor) {
              clone.position_ref = remappedAnchor;
            } else {
              const attMeta = oldAttachMeta.get(clone.position_ref);
              if (attMeta) {
                const newTargetLineId = rebuiltLineByOldLineId.get(attMeta.oldLineId);
                const newTargetLineObj = newTargetLineId
                  ? rebuiltById.get(newTargetLineId)
                  : undefined;
                if (newTargetLineObj) {
                  const freshAtt = buildLineAttachmentObject({
                    docId: newDocId,
                    rel: attMeta.rel,
                    pointIndex: attMeta.pointIndex,
                  });
                  rebuilt.doc.object_list.push(freshAtt.object);
                  rebuiltById.set(freshAtt.attachmentId, freshAtt.object);
                  const tPosRefs = asStringArray(newTargetLineObj.position_refs);
                  tPosRefs.push(freshAtt.attachmentId);
                  newTargetLineObj.position_refs = tPosRefs;
                  clone.position_ref = freshAtt.attachmentId;
                }
              }
            }
          }
          rebuilt.doc.object_list.push(clone);
          rebuiltById.set(clone.object_id, clone);
          copiedIds.add(oid);
        }
        insertIntoRebuiltParent(origLine.object_id, ul.groupId);
      }
    }

    // Preserve unmodeled Monodraw objects (IMAGE=25, TABLE=26, TABLE_CELL=29, PASTEBOARD=13, etc.)
    // and truly unknown future type_ids with remapped doc_ref and parent subshape_refs (H3).
    const unmodeledRoots = doc.object_list.filter((o) => !MODELED_TYPE_IDS.has(o.type_id));
    if (unmodeledRoots.length > 0) {
      // Map each unmodeled object to its old parent group (if any) and whether it was a visible shape ref
      const oldSubshapeParent = new Map<string, string | undefined>();
      const registerVisibleRefs = (refs: readonly string[], parentGid: string | undefined): void => {
        for (const rid of refs) {
          if (!oldSubshapeParent.has(rid)) oldSubshapeParent.set(rid, parentGid);
        }
      };
      registerVisibleRefs(reparsed.subshapeRefs, undefined);
      for (const g of reparsed.groups) {
        registerVisibleRefs(g.memberIds, g.objectId);
      }

      const copiedUnmodeled = new Set<string>();
      const copyWithDeps = (objId: string): void => {
        if (copiedUnmodeled.has(objId) || rebuiltById.has(objId)) return;
        const orig = preRelayoutById.get(objId);
        if (!orig) return;
        copiedUnmodeled.add(objId);
        const clone: MonoJsonObject = { ...structuredClone(orig), doc_ref: newDocId };
        rebuilt.doc.object_list.push(clone);
        rebuiltById.set(objId, clone);

        // Follow transitive object refs on unmodeled shapes (e.g. TABLE frame_anchor_ref/cells, TABLE_CELL text_ref)
        for (const key of ["frame_anchor_ref", "text_ref", "model_text", "model_text_ref"]) {
          const val = orig[key];
          if (typeof val === "string") copyWithDeps(val);
        }
        for (const arrKey of ["position_refs", "subshape_refs", "shapes"]) {
          for (const cid of asStringArray(orig[arrKey])) {
            copyWithDeps(cid);
          }
        }
        if (orig.cells && typeof orig.cells === "object" && !Array.isArray(orig.cells)) {
          for (const cellId of Object.values(orig.cells as Record<string, unknown>)) {
            if (typeof cellId === "string") copyWithDeps(cellId);
          }
        }
      };

      for (const u of unmodeledRoots) {
        copyWithDeps(u.object_id);
        if (oldSubshapeParent.has(u.object_id)) {
          insertIntoRebuiltParent(u.object_id, oldSubshapeParent.get(u.object_id));
        }
      }
    }

    const remapNodeId = (oldId: string): string => rebuilt.nodeIds[oldId] ?? oldId;
    const remapGroupId = (oldId: string): string => rebuilt.groupIds[oldId] ?? oldId;
    const remapLineIds = (oldIds: readonly string[]): string[] =>
      oldIds.flatMap((oldId) => rebuilt.lineIdsByEdgeId[oldId] ?? [oldId]);

    const remappedAddedGroups: Record<string, string> = {};
    for (const [k, v] of Object.entries(addedGroups)) {
      remappedAddedGroups[k] = remapGroupId(v);
    }
    const remappedAddedContainers: Record<string, string> = {};
    for (const [k, v] of Object.entries(addedContainers)) {
      remappedAddedContainers[k] = remapNodeId(v);
    }
    const remappedAddedNodes: Record<string, string> = {};
    for (const [k, v] of Object.entries(addedNodes)) {
      remappedAddedNodes[k] = remapNodeId(v);
    }

    return {
      doc: rebuilt.doc,
      summary: {
        updatedNodes: updatedNodeIds.map(remapNodeId),
        updatedEdges: remapLineIds(updatedEdgeIds),
        ...(Object.keys(remappedAddedGroups).length > 0
          ? { addedGroups: remappedAddedGroups }
          : {}),
        addedContainers: remappedAddedContainers,
        addedNodes: remappedAddedNodes,
        addedEdges: remapLineIds(addedEdges),
        removedTargets: removedTargetNames,
        relayoutApplied: true,
      },
    };
  }

  return {
    doc,
    summary: {
      updatedNodes: updatedNodeIds,
      updatedEdges: updatedEdgeIds,
      ...(Object.keys(addedGroups).length > 0 ? { addedGroups } : {}),
      addedContainers,
      addedNodes,
      addedEdges,
      removedTargets: removedTargetNames,
      relayoutApplied: false,
    },
  };
}
