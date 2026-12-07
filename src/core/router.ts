import { measureTextBlock } from "./display-width.js";
import { boxesOverlap, type BoxBounds, type PositionedRect } from "./layout.js";
import type { BuiltLineEndpoint, BuiltLineInput, BuiltRectInput } from "./serializer.js";
import type { EdgeEndpoint, EdgeSpec } from "../schema/spec.js";
import type { GridPoint, Side } from "../schema/monojson.js";

export interface RoutedEdgeResult {
  readonly lines: readonly BuiltLineInput[];
  readonly lineEdgeIds: readonly (string | undefined)[];
  readonly lineGroups: readonly (string | undefined)[];
  readonly edgeLabels: readonly BuiltRectInput[];
  readonly edgeLabelGroups: readonly (string | undefined)[];
}

export interface ShapeAnchorLookup {
  readonly rect: BoxBounds;
  readonly sideAnchorIds: Readonly<Record<Side, string>>;
}

export interface ExistingLineLookup {
  readonly objectId: string;
  readonly points: readonly GridPoint[];
}

export function sideMidpoint(box: BoxBounds, side: Side): GridPoint {
  switch (side) {
    case "top":
      return { x: box.x + Math.floor(box.width / 2), y: box.y };
    case "bottom":
      return { x: box.x + Math.floor(box.width / 2), y: box.y + box.height - 1 };
    case "left":
      return { x: box.x, y: box.y + Math.floor(box.height / 2) };
    case "right":
      return { x: box.x + box.width - 1, y: box.y + Math.floor(box.height / 2) };
  }
}

export function chooseAutoSides(
  from: BoxBounds,
  to: BoxBounds
): { readonly fromSide: Side; readonly toSide: Side } {
  const fromCx = from.x + from.width / 2;
  const fromCy = from.y + from.height / 2;
  const toCx = to.x + to.width / 2;
  const toCy = to.y + to.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;

  if (Math.abs(dy) * 1.8 >= Math.abs(dx)) {
    if (dy >= 0) {
      return { fromSide: "bottom", toSide: "top" };
    }
    return { fromSide: "top", toSide: "bottom" };
  }
  if (dx >= 0) {
    return { fromSide: "right", toSide: "left" };
  }
  return { fromSide: "left", toSide: "right" };
}

export function expandOrthogonalPolyline(points: readonly GridPoint[]): GridPoint[] {
  if (points.length <= 1) return [...points];
  const out: GridPoint[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    if (prev.x !== curr.x && prev.y !== curr.y) {
      const midX = Math.round((prev.x + curr.x) / 2);
      out.push({ x: midX, y: prev.y }, { x: midX, y: curr.y });
    }
    out.push(curr);
  }
  return out;
}

export function interpolatePolyline(rawPoints: readonly GridPoint[], t: number): GridPoint {
  const pts = expandOrthogonalPolyline(rawPoints);
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0]!;
  const clamped = Math.max(0, Math.min(1, t));

  const segLens: number[] = [];
  let totalLen = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen === 0) return pts[0]!;

  let targetDist = clamped * totalLen;
  for (let i = 0; i < segLens.length; i++) {
    const segLen = segLens[i]!;
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (targetDist <= segLen || i === segLens.length - 1) {
      const ratio = segLen === 0 ? 0 : targetDist / segLen;
      return {
        x: Math.round(a.x + (b.x - a.x) * ratio),
        y: Math.round(a.y + (b.y - a.y) * ratio),
      };
    }
    targetDist -= segLen;
  }
  return pts[pts.length - 1]!;
}

function sameBox(a: BoxBounds, b: BoxBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function axisSegmentHitsBox(a: GridPoint, b: GridPoint, box: BoxBounds): boolean {
  if (a.x === b.x) {
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return (
      a.x >= box.x &&
      a.x <= box.x + box.width - 1 &&
      Math.max(minY, box.y) <= Math.min(maxY, box.y + box.height - 1)
    );
  }
  if (a.y === b.y) {
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    return (
      a.y >= box.y &&
      a.y <= box.y + box.height - 1 &&
      Math.max(minX, box.x) <= Math.min(maxX, box.x + box.width - 1)
    );
  }
  return boxesOverlap(
    {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(b.x - a.x) + 1,
      height: Math.abs(b.y - a.y) + 1,
    },
    box,
    0
  );
}

/**
 * Build the side-normal-respecting direct orthogonal path(s) between start and end.
 * Only emits paths whose first segment leaves along fromSide's normal and whose last segment
 * enters along toSide's normal, preventing spurious detours caused by implausible bends.
 */
function candidateDirectPaths(
  start: GridPoint,
  end: GridPoint,
  fromSide: Side | undefined,
  toSide: Side | undefined
): GridPoint[][] {
  if (start.x === end.x || start.y === end.y) {
    return [[start, end]];
  }
  const midX = Math.round((start.x + end.x) / 2);
  const midY = Math.round((start.y + end.y) / 2);
  const startHoriz = fromSide === "left" || fromSide === "right";
  const endHoriz = toSide === "left" || toSide === "right";

  if (fromSide && toSide) {
    if (startHoriz && !endHoriz) {
      // Leave horizontally, bend once, enter vertically (e.g. right -> bottom)
      return [[start, { x: end.x, y: start.y }, end]];
    }
    if (!startHoriz && endHoriz) {
      // Leave vertically, bend once, enter horizontally (e.g. bottom -> left)
      return [[start, { x: start.x, y: end.y }, end]];
    }
    if (startHoriz && endHoriz) {
      return [[start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]];
    }
    return [[start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]];
  }

  // Fallback when an endpoint is a free point or line tap without a fixed side
  if (startHoriz || endHoriz) {
    return [[start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]];
  }
  return [[start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]];
}

function pathHitsAnyBox(pts: readonly GridPoint[], obstacles: readonly BoxBounds[]): BoxBounds[] {
  const hits: BoxBounds[] = [];
  for (const box of obstacles) {
    for (let i = 1; i < pts.length; i++) {
      if (axisSegmentHitsBox(pts[i - 1]!, pts[i]!, box)) {
        hits.push(box);
        break;
      }
    }
  }
  return hits;
}

/**
 * Treat an edge as blocked only when EVERY plausible side-normal candidate path hits an obstacle.
 */
function polylineBlockingBoxes(
  paths: readonly (readonly GridPoint[])[],
  obstacles: readonly BoxBounds[]
): BoxBounds[] {
  if (paths.length === 0) return [];
  const allHits: BoxBounds[] = [];
  for (const pts of paths) {
    const hits = pathHitsAnyBox(pts, obstacles);
    if (hits.length === 0) {
      return [];
    }
    allHits.push(...hits);
  }
  return allHits;
}

function asciiArrowEnteringSide(side: Side): string {
  switch (side) {
    case "top":
      return "v";
    case "bottom":
      return "^";
    case "left":
      return ">";
    case "right":
      return "<";
  }
}

function asciiArrowForSegment(from: GridPoint, to: GridPoint): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? ">" : "<";
  }
  return dy >= 0 ? "v" : "^";
}

function nudgeOutside(pt: GridPoint, side: Side | undefined): GridPoint {
  if (!side) return pt;
  if (side === "bottom") return { x: pt.x, y: pt.y + 1 };
  if (side === "top") return { x: pt.x, y: Math.max(0, pt.y - 1) };
  if (side === "right") return { x: pt.x + 1, y: pt.y };
  return { x: Math.max(0, pt.x - 1), y: pt.y };
}

function polylineToSegmentBounds(points: readonly GridPoint[]): BoxBounds[] {
  const expanded = expandOrthogonalPolyline(points);
  const segs: BoxBounds[] = [];
  for (let i = 1; i < expanded.length; i++) {
    const a = expanded[i - 1]!;
    const b = expanded[i]!;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    segs.push({
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    });
  }
  return segs;
}

/**
 * Place an edge label beside the longest axis-aligned segment of the actual routed polyline,
 * avoiding shape boxes, container headers, previously placed labels, routed line segments,
 * and arrowhead cells.
 */
function placeEdgeLabel(
  label: string,
  routedPoints: readonly GridPoint[],
  boxObstacles: readonly BoxBounds[],
  lineObstacles: readonly BoxBounds[],
  arrowheadObstacles: readonly BoxBounds[]
): BuiltRectInput {
  const block = measureTextBlock(label);
  const size = {
    width: Math.max(1, block.maxWidth),
    height: Math.max(1, block.lineCount),
  };
  const expanded = expandOrthogonalPolyline(routedPoints);

  let segA: GridPoint = expanded[0] ?? { x: 0, y: 0 };
  let segB: GridPoint = expanded[expanded.length - 1] ?? segA;
  let bestLen = -1;
  for (let i = 1; i < expanded.length; i++) {
    const a = expanded[i - 1]!;
    const b = expanded[i]!;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      segA = a;
      segB = b;
    }
  }

  const mid: GridPoint = {
    x: Math.round((segA.x + segB.x) / 2),
    y: Math.round((segA.y + segB.y) / 2),
  };
  const mostlyVertical = Math.abs(segB.y - segA.y) >= Math.abs(segB.x - segA.x);

  const candidates: GridPoint[] = [];
  const seen = new Set<string>();
  const addCand = (x: number, y: number): void => {
    if (x < 0 || y < 0) return;
    const key = `${x},${y}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ x, y });
    }
  };

  if (mostlyVertical) {
    const segX = segA.x;
    const minY = Math.min(segA.y, segB.y);
    const maxY = Math.max(segA.y, segB.y);
    const baseY = mid.y - Math.floor(size.height / 2);
    const yOffsets = [0, -1, 1, -2, 2, -3, 3, -4, 4];

    // Prefer a 1-cell gap on the right or left of the vertical segment, then tight 0-cell gap,
    // trying offsets along the segment before stepping outside top/bottom bends.
    for (const dy of yOffsets) {
      const cy = baseY + dy;
      if (cy < Math.max(0, minY - 1) || cy > maxY + 1) continue;
      addCand(segX + 2, cy);
      addCand(segX - size.width - 1, cy);
    }
    for (const dy of yOffsets) {
      const cy = baseY + dy;
      if (cy < Math.max(0, minY - 1) || cy > maxY + 1) continue;
      addCand(segX + 1, cy);
      addCand(segX - size.width, cy);
    }
    addCand(segX, minY - size.height);
    addCand(segX, maxY + 1);
    addCand(segX + 2, minY);
    addCand(segX + 2, maxY);
  } else {
    const segY = segA.y;
    const minX = Math.min(segA.x, segB.x);
    const maxX = Math.max(segA.x, segB.x);
    const baseX = Math.max(0, mid.x - Math.floor(size.width / 2));
    const xOffsets = [0, 3, -3, 6, -6, 10, -10];

    for (const dx of xOffsets) {
      const cx = baseX + dx;
      if (cx < Math.max(0, minX - 2) || cx > maxX + 2) continue;
      addCand(cx, segY - size.height);
      addCand(cx, segY + 1);
    }
    for (const dx of xOffsets) {
      const cx = baseX + dx;
      if (cx < Math.max(0, minX - 2) || cx > maxX + 2) continue;
      addCand(cx, segY - size.height - 1);
      addCand(cx, segY + 2);
    }
  }

  // Pass 1: avoid boxes, labels, all routed line segments, AND keep 1-cell breathing room from arrowheads
  for (const cand of candidates) {
    const box: BoxBounds = { x: cand.x, y: cand.y, width: size.width, height: size.height };
    if (
      !boxObstacles.some((o) => boxesOverlap(box, o, 0)) &&
      !lineObstacles.some((l) => boxesOverlap(box, l, 0)) &&
      !arrowheadObstacles.some((a) => boxesOverlap(box, a, 1))
    ) {
      return {
        name: label.replace(/\n/g, " "),
        text: label,
        x: cand.x,
        y: cand.y,
        width: size.width,
        height: size.height,
        bordered: false,
      };
    }
  }

  // Pass 2: avoid boxes, labels, AND arrowhead cells (never stamp a label over an arrowhead)
  for (const cand of candidates) {
    const box: BoxBounds = { x: cand.x, y: cand.y, width: size.width, height: size.height };
    if (
      !boxObstacles.some((o) => boxesOverlap(box, o, 0)) &&
      !arrowheadObstacles.some((a) => boxesOverlap(box, a, 0))
    ) {
      return {
        name: label.replace(/\n/g, " "),
        text: label,
        x: cand.x,
        y: cand.y,
        width: size.width,
        height: size.height,
        bordered: false,
      };
    }
  }

  // Pass 3: last-resort fallback avoiding boxes and other labels
  for (const cand of candidates) {
    const box: BoxBounds = { x: cand.x, y: cand.y, width: size.width, height: size.height };
    if (!boxObstacles.some((o) => boxesOverlap(box, o, 0))) {
      return {
        name: label.replace(/\n/g, " "),
        text: label,
        x: cand.x,
        y: cand.y,
        width: size.width,
        height: size.height,
        bordered: false,
      };
    }
  }

  const fallback = candidates[0] ?? { x: Math.max(0, mid.x), y: Math.max(0, mid.y) };
  return {
    name: label.replace(/\n/g, " "),
    text: label,
    x: fallback.x,
    y: fallback.y,
    width: size.width,
    height: size.height,
    bordered: false,
  };
}

function isLineTap(ep: EdgeEndpoint): ep is { line: string; at: number } {
  return typeof ep !== "string";
}

interface PendingEdgeLabel {
  readonly label: string;
  readonly routedPoints: readonly GridPoint[];
  readonly group?: string;
}

/**
 * Route all semantic edges into Monodraw v5 line inputs + non-overlapping edge labels.
 * Supports:
 *  - Dynamic box/diamond/ellipse side anchors (glued when edited in Monodraw.app)
 *  - Pin-respecting obstacle-avoiding detour waypoints for skip/back edges
 *  - Bidirectional double-arrow and parallel opposite-direction pairs
 *  - Live type_id: 24 T-junction taps onto previously defined or existing lines ({ line, at })
 *  - Opt-in directional 7-bit ASCII arrowheads (asciiHeads: true)
 *  - Line- and box-avoiding edge label placement along the longest routed segment
 */
export function routeEdges(params: {
  readonly edges: readonly EdgeSpec[];
  readonly shapes: ReadonlyMap<string, ShapeAnchorLookup>;
  readonly nonContainerBoxes: readonly PositionedRect[];
  readonly containers?: readonly PositionedRect[];
  readonly ambiguousNames?: ReadonlySet<string>;
  readonly nonAttachableNames?: ReadonlySet<string>;
  readonly existingLines?: ReadonlyMap<string, ExistingLineLookup>;
  readonly ambiguousLineNames?: ReadonlySet<string>;
  readonly asciiHeads?: boolean;
}): RoutedEdgeResult {
  const { edges, shapes, nonContainerBoxes, containers = [], existingLines, asciiHeads = false } = params;
  const lines: BuiltLineInput[] = [];
  const lineEdgeIds: (string | undefined)[] = [];
  const lineGroups: (string | undefined)[] = [];
  const edgeLabels: BuiltRectInput[] = [];
  const edgeLabelGroups: (string | undefined)[] = [];
  const pendingLabels: PendingEdgeLabel[] = [];
  const allLineSegmentObstacles: BoxBounds[] = [];
  const arrowheadObstacles: BoxBounds[] = [];

  const nonContainerBounds: BoxBounds[] = nonContainerBoxes.map((b) => ({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
  }));

  const labelObstacles: BoxBounds[] = [
    ...nonContainerBounds,
    ...containers.map((c) => ({
      x: c.x,
      y: c.y,
      width: c.width,
      height: 2,
    })),
  ];

  // Track polyline geometry + emitted line index so T-junctions bind live type_id: 24 attachments.
  const edgeGeometry = new Map<string, readonly GridPoint[]>();
  const edgeLineIndex = new Map<string, number>();

  // Stagger multiple auto-detours per channel side so parallel skip/back edges get separate tracks.
  let rightDetourSlot = 0;
  let leftDetourSlot = 0;
  let bottomDetourSlot = 0;
  let topDetourSlot = 0;

  const resolveEndpointGeom = (
    ep: EdgeEndpoint,
    otherEp: EdgeEndpoint,
    preferredSide: Side | "auto"
  ): {
    built: BuiltLineEndpoint;
    point: GridPoint;
    side?: Side;
    shapeLookup?: ShapeAnchorLookup;
  } => {
    if (isLineTap(ep)) {
      const targetIdx = edgeLineIndex.get(ep.line);
      const targetPts = edgeGeometry.get(ep.line);
      if (targetIdx !== undefined && targetPts) {
        const pt = interpolatePolyline(targetPts, ep.at);
        return {
          built: { kind: "lineTap", targetLineIndex: targetIdx, rel: ep.at },
          point: pt,
        };
      }
      if (params.ambiguousLineNames?.has(ep.line)) {
        throw new Error(
          `Ambiguous line target "${ep.line}" in T-junction: matches multiple lines. Specify an object_id instead.`
        );
      }
      const existing = existingLines?.get(ep.line);
      if (existing) {
        const pt = interpolatePolyline(existing.points, ep.at);
        return {
          built: { kind: "existingLineTap", targetLineObjectId: existing.objectId, rel: ep.at },
          point: pt,
        };
      }
      throw new Error(
        `Edge T-junction references unknown or later-defined line "${ep.line}". Define the target edge before any edge that taps onto it.`
      );
    }

    if (params.ambiguousNames?.has(ep)) {
      throw new Error(
        `Ambiguous shape target "${ep}" in edge: matches multiple shapes. Specify an object_id instead.`
      );
    }

    const shape = shapes.get(ep);
    if (!shape) {
      if (params.nonAttachableNames?.has(ep)) {
        throw new Error(
          `Shape "${ep}" (triangle) does not support native edge attachments in Monodraw; connect to a box, diamond, ellipse, container, or line instead.`
        );
      }
      throw new Error(`Edge references unknown shape/container "${ep}".`);
    }

    let side: Side;
    if (preferredSide !== "auto") {
      side = preferredSide;
    } else if (typeof otherEp === "string" && shapes.has(otherEp)) {
      side = chooseAutoSides(shape.rect, shapes.get(otherEp)!.rect).fromSide;
    } else if (isLineTap(otherEp)) {
      const tgtPts = edgeGeometry.get(otherEp.line) ?? existingLines?.get(otherEp.line)?.points;
      if (tgtPts) {
        const tapPt = interpolatePolyline(tgtPts, otherEp.at);
        side = chooseAutoSides(shape.rect, { x: tapPt.x, y: tapPt.y, width: 1, height: 1 }).fromSide;
      } else {
        side = "bottom";
      }
    } else {
      side = "bottom";
    }

    return {
      built: { kind: "anchor", anchorId: shape.sideAnchorIds[side] },
      point: sideMidpoint(shape.rect, side),
      side,
      shapeLookup: shape,
    };
  };

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    const baseName = edge.name ?? edge.id ?? `Line ${i + 1}`;

    let startRes = resolveEndpointGeom(edge.from, edge.to, edge.fromSide);
    let endRes = resolveEndpointGeom(edge.to, edge.from, edge.toSide);
    let effectiveWaypoints: readonly GridPoint[] | undefined = edge.waypoints;

    // Obstacle-avoiding auto-detour when no explicit waypoints were provided and a direct route
    // between two shapes would cut across an intermediate non-endpoint node (e.g. skip-edges or back-edges).
    // Respects pinned fromSide/toSide: left pins detour on the left, top pins on the top, etc.
    if (
      (!effectiveWaypoints || effectiveWaypoints.length === 0) &&
      edge.bidirectional !== "parallel" &&
      startRes.shapeLookup &&
      endRes.shapeLookup &&
      !sameBox(startRes.shapeLookup.rect, endRes.shapeLookup.rect)
    ) {
      const otherBoxes = nonContainerBounds.filter(
        (b) => !sameBox(b, startRes.shapeLookup!.rect) && !sameBox(b, endRes.shapeLookup!.rect)
      );
      const directCandidates = candidateDirectPaths(
        startRes.point,
        endRes.point,
        startRes.side,
        endRes.side
      );
      const blocking = polylineBlockingBoxes(directCandidates, otherBoxes);

      if (blocking.length > 0) {
        const dy = Math.abs(endRes.point.y - startRes.point.y);
        const dx = Math.abs(endRes.point.x - startRes.point.x);
        const verticalSpan = dy >= dx;

        if (verticalSpan) {
          const pinnedLeft = edge.fromSide === "left" || edge.toSide === "left";
          const pinnedRight = edge.fromSide === "right" || edge.toSide === "right";
          // Only detour if pins don't contradict each other horizontally
          if (!(pinnedLeft && pinnedRight)) {
            const useLeft = pinnedLeft;
            const minY = Math.min(startRes.shapeLookup.rect.y, endRes.shapeLookup.rect.y);
            const maxY = Math.max(
              startRes.shapeLookup.rect.y + startRes.shapeLookup.rect.height,
              endRes.shapeLookup.rect.y + endRes.shapeLookup.rect.height
            );
            const bandBoxes = nonContainerBounds.filter(
              (b) => b.y < maxY && b.y + b.height > minY
            );

            if (useLeft) {
              const minLeft = Math.min(
                ...bandBoxes.map((b) => b.x),
                startRes.shapeLookup.rect.x,
                endRes.shapeLookup.rect.x
              );
              if (minLeft >= 2) {
                const channelX = Math.max(0, minLeft - 3 - leftDetourSlot * 3);
                leftDetourSlot += 1;
                if (edge.fromSide === "auto") {
                  startRes = {
                    ...startRes,
                    side: "left",
                    built: { kind: "anchor", anchorId: startRes.shapeLookup.sideAnchorIds.left },
                    point: sideMidpoint(startRes.shapeLookup.rect, "left"),
                  };
                }
                if (edge.toSide === "auto") {
                  endRes = {
                    ...endRes,
                    side: "left",
                    built: { kind: "anchor", anchorId: endRes.shapeLookup.sideAnchorIds.left },
                    point: sideMidpoint(endRes.shapeLookup.rect, "left"),
                  };
                }
                const exitPt =
                  startRes.side === "top" || startRes.side === "bottom"
                    ? nudgeOutside(startRes.point, startRes.side)
                    : startRes.point;
                const entryPt =
                  endRes.side === "top" || endRes.side === "bottom"
                    ? nudgeOutside(endRes.point, endRes.side)
                    : endRes.point;
                const wps: GridPoint[] = [];
                if (exitPt.x !== startRes.point.x || exitPt.y !== startRes.point.y) wps.push(exitPt);
                wps.push({ x: channelX, y: exitPt.y }, { x: channelX, y: entryPt.y });
                if (entryPt.x !== endRes.point.x || entryPt.y !== endRes.point.y) wps.push(entryPt);
                effectiveWaypoints = wps;
              }
            } else {
              const maxRight = Math.max(
                ...bandBoxes.map((b) => b.x + b.width),
                startRes.shapeLookup.rect.x + startRes.shapeLookup.rect.width,
                endRes.shapeLookup.rect.x + endRes.shapeLookup.rect.width
              );
              const channelX = maxRight + 3 + rightDetourSlot * 3;
              rightDetourSlot += 1;
              if (edge.fromSide === "auto") {
                startRes = {
                  ...startRes,
                  side: "right",
                  built: { kind: "anchor", anchorId: startRes.shapeLookup.sideAnchorIds.right },
                  point: sideMidpoint(startRes.shapeLookup.rect, "right"),
                };
              }
              if (edge.toSide === "auto") {
                endRes = {
                  ...endRes,
                  side: "right",
                  built: { kind: "anchor", anchorId: endRes.shapeLookup.sideAnchorIds.right },
                  point: sideMidpoint(endRes.shapeLookup.rect, "right"),
                };
              }
              const exitPt =
                startRes.side === "top" || startRes.side === "bottom"
                  ? nudgeOutside(startRes.point, startRes.side)
                  : startRes.point;
              const entryPt =
                endRes.side === "top" || endRes.side === "bottom"
                  ? nudgeOutside(endRes.point, endRes.side)
                  : endRes.point;
              const wps: GridPoint[] = [];
              if (exitPt.x !== startRes.point.x || exitPt.y !== startRes.point.y) wps.push(exitPt);
              wps.push({ x: channelX, y: exitPt.y }, { x: channelX, y: entryPt.y });
              if (entryPt.x !== endRes.point.x || entryPt.y !== endRes.point.y) wps.push(entryPt);
              effectiveWaypoints = wps;
            }
          }
        } else {
          const pinnedTop = edge.fromSide === "top" || edge.toSide === "top";
          const pinnedBottom = edge.fromSide === "bottom" || edge.toSide === "bottom";
          if (!(pinnedTop && pinnedBottom)) {
            const useTop = pinnedTop;
            const minX = Math.min(startRes.shapeLookup.rect.x, endRes.shapeLookup.rect.x);
            const maxX = Math.max(
              startRes.shapeLookup.rect.x + startRes.shapeLookup.rect.width,
              endRes.shapeLookup.rect.x + endRes.shapeLookup.rect.width
            );
            const bandBoxes = nonContainerBounds.filter(
              (b) => b.x < maxX && b.x + b.width > minX
            );

            if (useTop) {
              const minTop = Math.min(
                ...bandBoxes.map((b) => b.y),
                startRes.shapeLookup.rect.y,
                endRes.shapeLookup.rect.y
              );
              if (minTop >= 2) {
                const channelY = Math.max(0, minTop - 2 - topDetourSlot * 2);
                topDetourSlot += 1;
                if (edge.fromSide === "auto") {
                  startRes = {
                    ...startRes,
                    side: "top",
                    built: { kind: "anchor", anchorId: startRes.shapeLookup.sideAnchorIds.top },
                    point: sideMidpoint(startRes.shapeLookup.rect, "top"),
                  };
                }
                if (edge.toSide === "auto") {
                  endRes = {
                    ...endRes,
                    side: "top",
                    built: { kind: "anchor", anchorId: endRes.shapeLookup.sideAnchorIds.top },
                    point: sideMidpoint(endRes.shapeLookup.rect, "top"),
                  };
                }
                const exitPt =
                  startRes.side === "left" || startRes.side === "right"
                    ? nudgeOutside(startRes.point, startRes.side)
                    : startRes.point;
                const entryPt =
                  endRes.side === "left" || endRes.side === "right"
                    ? nudgeOutside(endRes.point, endRes.side)
                    : endRes.point;
                const wps: GridPoint[] = [];
                if (exitPt.x !== startRes.point.x || exitPt.y !== startRes.point.y) wps.push(exitPt);
                wps.push({ x: exitPt.x, y: channelY }, { x: entryPt.x, y: channelY });
                if (entryPt.x !== endRes.point.x || entryPt.y !== endRes.point.y) wps.push(entryPt);
                effectiveWaypoints = wps;
              }
            } else {
              const maxBottom = Math.max(
                ...bandBoxes.map((b) => b.y + b.height),
                startRes.shapeLookup.rect.y + startRes.shapeLookup.rect.height,
                endRes.shapeLookup.rect.y + endRes.shapeLookup.rect.height
              );
              const channelY = maxBottom + 2 + bottomDetourSlot * 2;
              bottomDetourSlot += 1;
              if (edge.fromSide === "auto") {
                startRes = {
                  ...startRes,
                  side: "bottom",
                  built: { kind: "anchor", anchorId: startRes.shapeLookup.sideAnchorIds.bottom },
                  point: sideMidpoint(startRes.shapeLookup.rect, "bottom"),
                };
              }
              if (edge.toSide === "auto") {
                endRes = {
                  ...endRes,
                  side: "bottom",
                  built: { kind: "anchor", anchorId: endRes.shapeLookup.sideAnchorIds.bottom },
                  point: sideMidpoint(endRes.shapeLookup.rect, "bottom"),
                };
              }
              const exitPt =
                startRes.side === "left" || startRes.side === "right"
                  ? nudgeOutside(startRes.point, startRes.side)
                  : startRes.point;
              const entryPt =
                endRes.side === "left" || endRes.side === "right"
                  ? nudgeOutside(endRes.point, endRes.side)
                  : endRes.point;
              const wps: GridPoint[] = [];
              if (exitPt.x !== startRes.point.x || exitPt.y !== startRes.point.y) wps.push(exitPt);
              wps.push({ x: exitPt.x, y: channelY }, { x: entryPt.x, y: channelY });
              if (entryPt.x !== endRes.point.x || entryPt.y !== endRes.point.y) wps.push(entryPt);
              effectiveWaypoints = wps;
            }
          }
        }
      }
    }

    const baseStyleFields = {
      ...(edge.lineStyle ? { lineStyle: edge.lineStyle } : {}),
      ...(edge.lineType ? { lineType: edge.lineType } : {}),
      ...(edge.dashed !== undefined ? { dashed: edge.dashed } : {}),
      ...(edge.dash ? { dash: edge.dash } : {}),
      ...(edge.headNotation ? { headNotation: edge.headNotation } : {}),
      ...(edge.color ? { color: edge.color } : {}),
    };

    let routedPtsForLabel: readonly GridPoint[];

    if (edge.bidirectional === "parallel") {
      const mostlyVertical =
        Math.abs(endRes.point.y - startRes.point.y) >= Math.abs(endRes.point.x - startRes.point.x);
      const dx = mostlyVertical ? 1 : 0;
      const dy = mostlyVertical ? 0 : 1;

      const s1: GridPoint = { x: startRes.point.x, y: startRes.point.y };
      const e1: GridPoint = { x: endRes.point.x, y: endRes.point.y };
      const s2: GridPoint = { x: endRes.point.x + dx, y: endRes.point.y + dy };
      const e2: GridPoint = { x: startRes.point.x + dx, y: startRes.point.y + dy };

      const fwdStart = nudgeOutside(s1, startRes.side);
      const fwdEnd = nudgeOutside(e1, endRes.side);
      const revStart = nudgeOutside(s2, endRes.side);
      const revEnd = nudgeOutside(e2, startRes.side);

      const fwdPts: GridPoint[] = [fwdStart, ...(effectiveWaypoints ?? []), fwdEnd];
      const revPts: GridPoint[] = [revStart, ...(effectiveWaypoints ?? []), revEnd];

      const fwdExpanded = expandOrthogonalPolyline(fwdPts);
      const revExpanded = expandOrthogonalPolyline(revPts);
      const fwdEndChar =
        edge.endHeadChar ??
        (asciiHeads
          ? endRes.side
            ? asciiArrowEnteringSide(endRes.side)
            : asciiArrowForSegment(
                fwdExpanded[Math.max(0, fwdExpanded.length - 2)]!,
                fwdExpanded[fwdExpanded.length - 1]!
              )
          : undefined);
      const revEndChar =
        edge.startHeadChar ??
        (asciiHeads
          ? startRes.side
            ? asciiArrowEnteringSide(startRes.side)
            : asciiArrowForSegment(
                revExpanded[Math.max(0, revExpanded.length - 2)]!,
                revExpanded[revExpanded.length - 1]!
              )
          : undefined);

      const fwdIdx = lines.length;
      lines.push(
        {
          name: `${baseName} (fwd)`,
          start: { kind: "point", x: fwdStart.x, y: fwdStart.y },
          end: { kind: "point", x: fwdEnd.x, y: fwdEnd.y },
          waypoints: effectiveWaypoints,
          startArrow: false,
          endArrow: true,
          ...(edge.endHead ? { endHead: edge.endHead } : {}),
          ...(fwdEndChar !== undefined ? { endHeadChar: fwdEndChar } : {}),
          ...baseStyleFields,
        },
        {
          name: `${baseName} (rev)`,
          start: { kind: "point", x: revStart.x, y: revStart.y },
          end: { kind: "point", x: revEnd.x, y: revEnd.y },
          waypoints: effectiveWaypoints,
          startArrow: false,
          endArrow: true,
          ...(edge.startHead
            ? { endHead: edge.startHead }
            : edge.endHead
              ? { endHead: edge.endHead }
              : {}),
          ...(revEndChar !== undefined ? { endHeadChar: revEndChar } : {}),
          ...baseStyleFields,
        }
      );
      lineEdgeIds.push(edge.id, edge.id);
      lineGroups.push(edge.group, edge.group);

      routedPtsForLabel = fwdPts;
      allLineSegmentObstacles.push(...polylineToSegmentBounds(fwdPts), ...polylineToSegmentBounds(revPts));
      arrowheadObstacles.push(
        { x: fwdEnd.x, y: fwdEnd.y, width: 1, height: 1 },
        { x: revEnd.x, y: revEnd.y, width: 1, height: 1 }
      );
      if (edge.id) {
        edgeGeometry.set(edge.id, fwdPts);
        edgeLineIndex.set(edge.id, fwdIdx);
      }
      edgeGeometry.set(baseName, fwdPts);
      edgeLineIndex.set(baseName, fwdIdx);
    } else {
      const startArrow = edge.bidirectional === "double-arrow" ? true : edge.startArrow;
      const endArrow = edge.bidirectional === "double-arrow" ? true : edge.endArrow;
      const startHead =
        edge.startHead ??
        (edge.bidirectional === "double-arrow" && edge.endHead ? edge.endHead : undefined);
      const endHead = edge.endHead;

      const linePts: GridPoint[] =
        effectiveWaypoints && effectiveWaypoints.length > 0
          ? [startRes.point, ...effectiveWaypoints, endRes.point]
          : (candidateDirectPaths(startRes.point, endRes.point, startRes.side, endRes.side)[0] ?? [
              startRes.point,
              endRes.point,
            ]);
      const expanded = expandOrthogonalPolyline(linePts);
      const hasActiveStartHead =
        (startHead !== undefined && startHead !== "none") ||
        (startHead === undefined && startArrow);
      const hasActiveEndHead =
        (endHead !== undefined && endHead !== "none") || (endHead === undefined && endArrow);

      if (hasActiveStartHead) {
        const hp = nudgeOutside(startRes.point, startRes.side);
        arrowheadObstacles.push({ x: hp.x, y: hp.y, width: 1, height: 1 });
      }
      if (hasActiveEndHead) {
        const hp = nudgeOutside(endRes.point, endRes.side);
        arrowheadObstacles.push({ x: hp.x, y: hp.y, width: 1, height: 1 });
      }

      const startHeadChar =
        edge.startHeadChar ??
        (asciiHeads && hasActiveStartHead
          ? startRes.side
            ? asciiArrowEnteringSide(startRes.side)
            : asciiArrowForSegment(expanded[Math.min(1, expanded.length - 1)]!, expanded[0]!)
          : undefined);
      const endHeadChar =
        edge.endHeadChar ??
        (asciiHeads && hasActiveEndHead
          ? endRes.side
            ? asciiArrowEnteringSide(endRes.side)
            : asciiArrowForSegment(
                expanded[Math.max(0, expanded.length - 2)]!,
                expanded[expanded.length - 1]!
              )
          : undefined);

      const lineIdx = lines.length;
      lines.push({
        name: baseName,
        start: startRes.built,
        end: endRes.built,
        waypoints: effectiveWaypoints,
        startArrow,
        endArrow,
        ...(startHead ? { startHead } : {}),
        ...(endHead ? { endHead } : {}),
        ...(startHeadChar !== undefined ? { startHeadChar } : {}),
        ...(endHeadChar !== undefined ? { endHeadChar } : {}),
        ...baseStyleFields,
      });
      lineEdgeIds.push(edge.id);
      lineGroups.push(edge.group);

      routedPtsForLabel = linePts;
      allLineSegmentObstacles.push(...polylineToSegmentBounds(linePts));
      if (edge.id) {
        edgeGeometry.set(edge.id, linePts);
        edgeLineIndex.set(edge.id, lineIdx);
      }
      edgeGeometry.set(baseName, linePts);
      edgeLineIndex.set(baseName, lineIdx);
    }

    if (edge.label) {
      pendingLabels.push({
        label: edge.label,
        routedPoints: routedPtsForLabel,
        group: edge.group,
      });
    }
  }

  // Place all edge labels after all routes are known so labels avoid EVERY line segment and arrowhead cell.
  for (const p of pendingLabels) {
    const lblRect = placeEdgeLabel(
      p.label,
      p.routedPoints,
      labelObstacles,
      allLineSegmentObstacles,
      arrowheadObstacles
    );
    edgeLabels.push(lblRect);
    edgeLabelGroups.push(p.group);
    labelObstacles.push({
      x: lblRect.x,
      y: lblRect.y,
      width: lblRect.width,
      height: lblRect.height,
    });
  }

  return { lines, lineEdgeIds, lineGroups, edgeLabels, edgeLabelGroups };
}
