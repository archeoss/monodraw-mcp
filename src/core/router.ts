import { computeNaturalRectSize } from "./display-width.js";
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

function placeEdgeLabel(
  label: string,
  startPt: GridPoint,
  endPt: GridPoint,
  obstacles: readonly BoxBounds[]
): BuiltRectInput {
  const size = computeNaturalRectSize(label, false);
  const mid = interpolatePolyline([startPt, endPt], 0.5);
  const mostlyVertical = Math.abs(endPt.y - startPt.y) >= Math.abs(endPt.x - startPt.x);

  const candidates: GridPoint[] = mostlyVertical
    ? [
        { x: mid.x + 2, y: Math.max(0, mid.y - Math.floor(size.height / 2)) },
        {
          x: Math.max(0, mid.x - size.width - 1),
          y: Math.max(0, mid.y - Math.floor(size.height / 2)),
        },
        { x: mid.x + 4, y: Math.max(0, mid.y - Math.floor(size.height / 2) - 1) },
        {
          x: Math.max(0, mid.x - size.width - 3),
          y: Math.max(0, mid.y - Math.floor(size.height / 2) + 1),
        },
      ]
    : [
        { x: Math.max(0, mid.x - Math.floor(size.width / 2)), y: Math.max(0, mid.y - size.height) },
        { x: Math.max(0, mid.x - Math.floor(size.width / 2)), y: mid.y + 1 },
        {
          x: Math.max(0, mid.x - Math.floor(size.width / 2)),
          y: Math.max(0, mid.y - size.height - 1),
        },
        { x: Math.max(0, mid.x - Math.floor(size.width / 2)), y: mid.y + 2 },
      ];

  for (const cand of candidates) {
    const box: BoxBounds = { x: cand.x, y: cand.y, width: size.width, height: size.height };
    if (!obstacles.some((o) => boxesOverlap(box, o, 0))) {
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

  const fallback = candidates[0]!;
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

/**
 * Route all semantic edges into Monodraw v5 line inputs + non-overlapping edge labels.
 * Supports:
 *  - Dynamic box/diamond/ellipse side anchors (glued when edited in Monodraw.app)
 *  - Bidirectional double-arrow and parallel opposite-direction pairs
 *  - Live type_id: 24 T-junction taps onto previously defined or existing lines ({ line, at })
 *  - Rich line styles, line types, dash patterns, arrowheads, and ER crow's-foot notations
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
}): RoutedEdgeResult {
  const { edges, shapes, nonContainerBoxes, containers = [], existingLines } = params;
  const lines: BuiltLineInput[] = [];
  const lineEdgeIds: (string | undefined)[] = [];
  const lineGroups: (string | undefined)[] = [];
  const edgeLabels: BuiltRectInput[] = [];
  const edgeLabelGroups: (string | undefined)[] = [];
  const labelObstacles: BoxBounds[] = [
    ...nonContainerBoxes.map((b) => ({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
    })),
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

  const resolveEndpointGeom = (
    ep: EdgeEndpoint,
    otherEp: EdgeEndpoint,
    preferredSide: Side | "auto"
  ): {
    built: BuiltLineEndpoint;
    point: GridPoint;
    side?: Side;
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
    };
  };

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    const baseName = edge.name ?? edge.id ?? `Line ${i + 1}`;

    const startRes = resolveEndpointGeom(edge.from, edge.to, edge.fromSide);
    const endRes = resolveEndpointGeom(edge.to, edge.from, edge.toSide);

    const styleFields = {
      ...(edge.lineStyle ? { lineStyle: edge.lineStyle } : {}),
      ...(edge.lineType ? { lineType: edge.lineType } : {}),
      ...(edge.dashed !== undefined ? { dashed: edge.dashed } : {}),
      ...(edge.dash ? { dash: edge.dash } : {}),
      ...(edge.headNotation ? { headNotation: edge.headNotation } : {}),
      ...(edge.color ? { color: edge.color } : {}),
      ...(edge.startHeadChar !== undefined ? { startHeadChar: edge.startHeadChar } : {}),
      ...(edge.endHeadChar !== undefined ? { endHeadChar: edge.endHeadChar } : {}),
    };

    if (edge.bidirectional === "parallel") {
      const mostlyVertical =
        Math.abs(endRes.point.y - startRes.point.y) >= Math.abs(endRes.point.x - startRes.point.x);
      const dx = mostlyVertical ? 1 : 0;
      const dy = mostlyVertical ? 0 : 1;

      const s1: GridPoint = { x: startRes.point.x, y: startRes.point.y };
      const e1: GridPoint = { x: endRes.point.x, y: endRes.point.y };
      const s2: GridPoint = { x: endRes.point.x + dx, y: endRes.point.y + dy };
      const e2: GridPoint = { x: startRes.point.x + dx, y: startRes.point.y + dy };

      const nudgeOutside = (pt: GridPoint, side: Side | undefined): GridPoint => {
        if (!side) return pt;
        if (side === "bottom") return { x: pt.x, y: pt.y + 1 };
        if (side === "top") return { x: pt.x, y: Math.max(0, pt.y - 1) };
        if (side === "right") return { x: pt.x + 1, y: pt.y };
        return { x: Math.max(0, pt.x - 1), y: pt.y };
      };

      const fwdStart = nudgeOutside(s1, startRes.side);
      const fwdEnd = nudgeOutside(e1, endRes.side);
      const revStart = nudgeOutside(s2, endRes.side);
      const revEnd = nudgeOutside(e2, startRes.side);

      const fwdIdx = lines.length;
      lines.push(
        {
          name: `${baseName} (fwd)`,
          start: { kind: "point", x: fwdStart.x, y: fwdStart.y },
          end: { kind: "point", x: fwdEnd.x, y: fwdEnd.y },
          waypoints: edge.waypoints,
          startArrow: false,
          endArrow: true,
          ...(edge.endHead ? { endHead: edge.endHead } : {}),
          ...styleFields,
        },
        {
          name: `${baseName} (rev)`,
          start: { kind: "point", x: revStart.x, y: revStart.y },
          end: { kind: "point", x: revEnd.x, y: revEnd.y },
          waypoints: edge.waypoints,
          startArrow: false,
          endArrow: true,
          ...(edge.startHead
            ? { endHead: edge.startHead }
            : edge.endHead
              ? { endHead: edge.endHead }
              : {}),
          ...styleFields,
        }
      );
      lineEdgeIds.push(edge.id, edge.id);
      lineGroups.push(edge.group, edge.group);

      const fwdPts: GridPoint[] = [fwdStart, ...(edge.waypoints ?? []), fwdEnd];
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

      const lineIdx = lines.length;
      lines.push({
        name: baseName,
        start: startRes.built,
        end: endRes.built,
        waypoints: edge.waypoints,
        startArrow,
        endArrow,
        ...(startHead ? { startHead } : {}),
        ...(endHead ? { endHead } : {}),
        ...styleFields,
      });
      lineEdgeIds.push(edge.id);
      lineGroups.push(edge.group);

      const linePts: GridPoint[] = [startRes.point, ...(edge.waypoints ?? []), endRes.point];
      if (edge.id) {
        edgeGeometry.set(edge.id, linePts);
        edgeLineIndex.set(edge.id, lineIdx);
      }
      edgeGeometry.set(baseName, linePts);
      edgeLineIndex.set(baseName, lineIdx);
    }

    if (edge.label) {
      const lblRect = placeEdgeLabel(edge.label, startRes.point, endRes.point, labelObstacles);
      edgeLabels.push(lblRect);
      edgeLabelGroups.push(edge.group);
      labelObstacles.push({
        x: lblRect.x,
        y: lblRect.y,
        width: lblRect.width,
        height: lblRect.height,
      });
    }
  }

  return { lines, lineEdgeIds, lineGroups, edgeLabels, edgeLabelGroups };
}
