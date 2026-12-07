import {
  computeNaturalBannerSize,
  computeNaturalDiamondRadius,
  computeNaturalEllipseSize,
  computeNaturalRectSize,
  computeTriangleSize,
  displayWidth,
  formatSectionedBox,
} from "./display-width.js";
import type {
  BorderCharsSpec,
  ContainerSpec,
  DashPattern,
  DiagramSpec,
  Direction,
  LayoutAlign,
  NodeKind,
  NodeSpec,
  ShadowSpec,
} from "../schema/spec.js";
import type {
  BackgroundTypeName,
  BorderStyleName,
  Side,
  TextAlignmentName,
  TextPositionName,
  TriangleOrientationName,
} from "../schema/monojson.js";

export interface BoxBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PositionedRect extends BoxBounds {
  readonly semanticId: string;
  readonly name: string;
  readonly text: string;
  readonly kind: NodeKind;
  readonly bordered: boolean;
  readonly topAligned: boolean;
  readonly isContainer: boolean;
  readonly parentContainer?: string;
  readonly group?: string;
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

export interface LayoutResult {
  /** Containers outermost-first, then normal nodes, then floating labels */
  readonly rects: readonly PositionedRect[];
  readonly byId: ReadonlyMap<string, PositionedRect>;
}

const H_GUTTER = 6;
const V_GUTTER = 4;
const CONTAINER_HEADER_ROWS = 2;

export function boxesOverlap(a: BoxBounds, b: BoxBounds, margin = 0): boolean {
  return !(
    a.x + a.width + margin <= b.x ||
    b.x + b.width + margin <= a.x ||
    a.y + a.height + margin <= b.y ||
    b.y + b.height + margin <= a.y
  );
}

/**
 * Find a non-overlapping top-left position for a box of (width, height),
 * preferring spots near preferredX/preferredY.
 */
export function findFreePosition(
  existing: readonly BoxBounds[],
  width: number,
  height: number,
  preferredX = 2,
  preferredY = 2
): { readonly x: number; readonly y: number } {
  const candidates: Array<{ x: number; y: number }> = [
    { x: Math.max(0, preferredX), y: Math.max(0, preferredY) },
  ];

  for (let step = 1; step <= 25; step++) {
    const dx = step * 4;
    const dy = step * 3;
    candidates.push(
      { x: Math.max(0, preferredX + dx), y: Math.max(0, preferredY) },
      { x: Math.max(0, preferredX), y: Math.max(0, preferredY + dy) },
      { x: Math.max(0, preferredX - dx), y: Math.max(0, preferredY) },
      { x: Math.max(0, preferredX), y: Math.max(0, preferredY - dy) },
      { x: Math.max(0, preferredX + dx), y: Math.max(0, preferredY + dy) }
    );
  }

  for (const cand of candidates) {
    const box: BoxBounds = { x: cand.x, y: cand.y, width, height };
    if (!existing.some((e) => boxesOverlap(box, e, 1))) {
      return cand;
    }
  }

  let maxY = 0;
  for (const e of existing) {
    if (e.y + e.height > maxY) maxY = e.y + e.height;
  }
  return { x: Math.max(0, preferredX), y: maxY + V_GUTTER };
}

interface InternalItem {
  readonly id: string;
  readonly kind: "container" | "node";
  readonly width: number;
  readonly height: number;
  readonly explicitX?: number;
  readonly explicitY?: number;
}

function assignLayers(
  items: readonly InternalItem[],
  edges: readonly { from: string; to: string }[]
): InternalItem[][] {
  if (items.length === 0) return [];
  const itemIds = new Set(items.map((i) => i.id));
  const indexById = new Map<string, number>();
  items.forEach((item, idx) => indexById.set(item.id, idx));

  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const item of items) {
    adj.set(item.id, []);
    inDegree.set(item.id, 0);
  }

  const rawEdges = edges.filter(
    (e) => e.from !== e.to && itemIds.has(e.from) && itemIds.has(e.to)
  );
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const acyclicEdges: Array<{ from: string; to: string }> = [];

  const tempAdj = new Map<string, string[]>();
  for (const item of items) tempAdj.set(item.id, []);
  for (const e of rawEdges) tempAdj.get(e.from)!.push(e.to);

  const dfs = (u: string): void => {
    visited.add(u);
    inStack.add(u);
    for (const v of tempAdj.get(u) ?? []) {
      if (inStack.has(v)) continue;
      acyclicEdges.push({ from: u, to: v });
      if (!visited.has(v)) dfs(v);
    }
    inStack.delete(u);
  };
  for (const item of items) {
    if (!visited.has(item.id)) dfs(item.id);
  }

  for (const e of acyclicEdges) {
    adj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const item of items) {
    if ((inDegree.get(item.id) ?? 0) === 0) {
      queue.push(item.id);
      rank.set(item.id, 0);
    }
  }

  while (queue.length > 0) {
    const u = queue.shift()!;
    const r = rank.get(u) ?? 0;
    for (const v of adj.get(u) ?? []) {
      const nextR = Math.max(rank.get(v) ?? 0, r + 1);
      rank.set(v, nextR);
      const deg = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, deg);
      if (deg === 0) queue.push(v);
    }
  }

  const maxRank = Math.max(0, ...items.map((i) => rank.get(i.id) ?? 0));
  const layers: InternalItem[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const item of items) {
    layers[rank.get(item.id) ?? 0]!.push(item);
  }

  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const item of items) {
    preds.set(item.id, []);
    succs.set(item.id, []);
  }
  for (const e of acyclicEdges) {
    preds.get(e.to)!.push(e.from);
    succs.get(e.from)!.push(e.to);
  }

  const posInLayer = new Map<string, number>();
  const refreshPositions = (): void => {
    for (const layer of layers) {
      layer.forEach((item, idx) => posInLayer.set(item.id, idx));
    }
  };
  refreshPositions();

  const sortByBarycenter = (
    layer: InternalItem[],
    neighbors: ReadonlyMap<string, string[]>
  ): void => {
    layer.sort((a, b) => {
      const na = neighbors.get(a.id) ?? [];
      const nb = neighbors.get(b.id) ?? [];
      const avgA =
        na.length > 0
          ? na.reduce((sum, p) => sum + (posInLayer.get(p) ?? 0), 0) / na.length
          : (posInLayer.get(a.id) ?? indexById.get(a.id) ?? 0);
      const avgB =
        nb.length > 0
          ? nb.reduce((sum, p) => sum + (posInLayer.get(p) ?? 0), 0) / nb.length
          : (posInLayer.get(b.id) ?? indexById.get(b.id) ?? 0);
      if (avgA !== avgB) return avgA - avgB;
      return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
    });
    layer.forEach((item, idx) => posInLayer.set(item.id, idx));
  };

  // Multi-pass Sugiyama barycenter sweeps (down -> up -> down) to reduce edge crossings
  for (let pass = 0; pass < 2; pass++) {
    for (let l = 1; l < layers.length; l++) {
      sortByBarycenter(layers[l]!, preds);
    }
    for (let l = layers.length - 2; l >= 0; l--) {
      sortByBarycenter(layers[l]!, succs);
    }
  }
  for (let l = 1; l < layers.length; l++) {
    sortByBarycenter(layers[l]!, preds);
  }

  return layers.filter((layer) => layer.length > 0);
}

function alignOffset(avail: number, itemSize: number, align: LayoutAlign): number {
  const diff = avail - itemSize;
  if (diff <= 0 || align === "start") return 0;
  if (align === "end") return diff;
  return Math.floor(diff / 2);
}

function packLayers(
  layers: readonly (readonly InternalItem[])[],
  direction: Direction,
  options: { readonly spacingX: number; readonly spacingY: number; readonly align: LayoutAlign }
): {
  readonly positions: Map<string, { x: number; y: number }>;
  readonly totalWidth: number;
  readonly totalHeight: number;
} {
  const { spacingX, spacingY, align } = options;
  const positions = new Map<string, { x: number; y: number }>();
  if (layers.length === 0) {
    return { positions, totalWidth: 0, totalHeight: 0 };
  }

  if (direction === "TB") {
    const autoLayers = layers.map((layer) => layer.filter((i) => i.explicitX === undefined));
    const layerWidths = autoLayers.map(
      (layer) =>
        layer.reduce((sum, item) => sum + item.width, 0) +
        Math.max(0, layer.length - 1) * spacingX
    );
    const maxLayerWidth = Math.max(...layerWidths, 0);
    let cursorY = 0;

    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li]!;
      const autoInLayer = autoLayers[li]!;
      const layerH =
        autoInLayer.length > 0
          ? Math.max(...autoInLayer.map((i) => i.height))
          : Math.max(...layer.map((i) => i.height));
      const lw = layerWidths[li]!;
      let cursorX = alignOffset(maxLayerWidth, lw, align);

      for (const item of layer) {
        const yOffset = alignOffset(layerH, item.height, align);
        if (item.explicitX !== undefined) {
          positions.set(item.id, {
            x: item.explicitX,
            y: item.explicitY ?? cursorY + yOffset,
          });
        } else {
          positions.set(item.id, {
            x: cursorX,
            y: item.explicitY ?? cursorY + yOffset,
          });
          cursorX += item.width + spacingX;
        }
      }
      if (autoInLayer.length > 0) {
        cursorY += layerH + spacingY;
      }
    }

    let maxRight = 0;
    let maxBottom = 0;
    for (const layer of layers) {
      for (const item of layer) {
        const pos = positions.get(item.id)!;
        maxRight = Math.max(maxRight, pos.x + item.width);
        maxBottom = Math.max(maxBottom, pos.y + item.height);
      }
    }
    return { positions, totalWidth: maxRight, totalHeight: maxBottom };
  } else {
    const autoLayers = layers.map((layer) => layer.filter((i) => i.explicitX === undefined));
    const layerHeights = autoLayers.map(
      (layer) =>
        layer.reduce((sum, item) => sum + item.height, 0) +
        Math.max(0, layer.length - 1) * spacingY
    );
    const maxLayerHeight = Math.max(...layerHeights, 0);
    let cursorX = 0;

    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li]!;
      const autoInLayer = autoLayers[li]!;
      const layerW =
        autoInLayer.length > 0
          ? Math.max(...autoInLayer.map((i) => i.width))
          : Math.max(...layer.map((i) => i.width));
      const lh = layerHeights[li]!;
      let cursorY = alignOffset(maxLayerHeight, lh, align);

      for (const item of layer) {
        const xOffset = alignOffset(layerW, item.width, align);
        if (item.explicitX !== undefined) {
          positions.set(item.id, {
            x: item.explicitX,
            y: item.explicitY ?? cursorY,
          });
        } else {
          positions.set(item.id, {
            x: cursorX + xOffset,
            y: item.explicitY ?? cursorY,
          });
          cursorY += item.height + spacingY;
        }
      }
      if (autoInLayer.length > 0) {
        cursorX += layerW + spacingX;
      }
    }

    let maxRight = 0;
    let maxBottom = 0;
    for (const layer of layers) {
      for (const item of layer) {
        const pos = positions.get(item.id)!;
        maxRight = Math.max(maxRight, pos.x + item.width);
        maxBottom = Math.max(maxBottom, pos.y + item.height);
      }
    }
    return { positions, totalWidth: maxRight, totalHeight: maxBottom };
  }
}

export interface ComputedNodeMetrics {
  readonly width: number;
  readonly height: number;
  readonly bordered: boolean;
  readonly text: string;
  readonly textAlignment?: TextAlignmentName;
  readonly font?: string;
  readonly radius?: number;
  readonly orientation?: TriangleOrientationName;
  readonly length?: number;
}

export function computeNodeMetrics(n: NodeSpec): ComputedNodeMetrics {
  const effectiveText = n.text.length > 0 ? n.text : (n.label ?? "");
  switch (n.kind) {
    case "diamond": {
      const radius = n.radius ?? computeNaturalDiamondRadius(effectiveText);
      const size = radius * 2 + 1;
      return {
        width: size,
        height: size,
        bordered: n.bordered ?? true,
        text: effectiveText,
        ...(n.textAlignment ? { textAlignment: n.textAlignment } : {}),
        radius,
        ...(n.font ? { font: n.font } : {}),
      };
    }
    case "ellipse": {
      const natural = computeNaturalEllipseSize(effectiveText);
      return {
        width: n.width ?? natural.width,
        height: n.height ?? natural.height,
        bordered: n.bordered ?? true,
        text: effectiveText,
        ...(n.textAlignment ? { textAlignment: n.textAlignment } : {}),
        ...(n.font ? { font: n.font } : {}),
      };
    }
    case "triangle": {
      const orientation = n.orientation ?? "up";
      const length = n.length ?? 6;
      const sz = computeTriangleSize(orientation, length);
      return {
        width: sz.width,
        height: sz.height,
        bordered: true,
        text: "",
        orientation,
        length: sz.effectiveLength,
      };
    }
    case "banner": {
      const font = n.font ?? "standard";
      const bordered = n.bordered ?? false;
      const natural = computeNaturalBannerSize(effectiveText, font);
      return {
        width: n.width ?? (bordered ? natural.width + 2 : natural.width),
        height: n.height ?? (bordered ? natural.height + 2 : natural.height),
        bordered,
        text: effectiveText,
        ...(n.textAlignment ? { textAlignment: n.textAlignment } : {}),
        font,
      };
    }
    case "box":
    case "label": {
      const bordered = n.bordered ?? n.kind !== "label";
      if (n.sections && n.sections.length > 0 && !n.font) {
        const formatted = formatSectionedBox({
          text: effectiveText,
          sections: n.sections,
          borderStyle: n.borderStyle,
          explicitWidth: n.width,
          dividerChar: n.dividerChar,
        });
        return {
          width: n.width ?? formatted.width,
          height: n.height ?? formatted.height,
          bordered,
          text: formatted.text,
          textAlignment: n.textAlignment ?? "left",
        };
      }
      const natural = n.font
        ? computeNaturalBannerSize(effectiveText, n.font)
        : computeNaturalRectSize(effectiveText, bordered);
      return {
        width: n.width ?? (n.font && bordered ? natural.width + 2 : natural.width),
        height: n.height ?? (n.font && bordered ? natural.height + 2 : natural.height),
        bordered,
        text: effectiveText,
        ...(n.textAlignment ? { textAlignment: n.textAlignment } : {}),
        ...(n.font ? { font: n.font } : {}),
      };
    }
    default: {
      const _exhaustive: never = n.kind;
      throw new Error(`Unsupported node kind: ${String(_exhaustive)}`);
    }
  }
}

function validateSpecReferences(spec: DiagramSpec): void {
  const seenIds = new Set<string>();
  const containerIds = new Set<string>();
  const groupIds = new Set<string>();

  for (const g of spec.groups) {
    if (seenIds.has(g.id)) {
      throw new Error(`Duplicate group/container/node id "${g.id}".`);
    }
    seenIds.add(g.id);
    groupIds.add(g.id);
  }
  const groupById = new Map(spec.groups.map((g) => [g.id, g]));
  const effectiveGroupParent = new Map<string, string>();
  for (const g of spec.groups) {
    if (g.parent) {
      if (!groupIds.has(g.parent)) {
        throw new Error(`Group "${g.id}" references unknown parent group "${g.parent}".`);
      }
      effectiveGroupParent.set(g.id, g.parent);
    }
  }
  for (const c of spec.containers) {
    if (seenIds.has(c.id)) {
      throw new Error(`Duplicate container/node id "${c.id}".`);
    }
    seenIds.add(c.id);
    containerIds.add(c.id);
    if (c.group && !groupIds.has(c.group)) {
      throw new Error(`Container "${c.id}" references unknown group "${c.group}".`);
    }
  }
  const nodeIds = new Set<string>();
  for (const n of spec.nodes) {
    if (seenIds.has(n.id)) {
      throw new Error(`Duplicate node/container id "${n.id}".`);
    }
    seenIds.add(n.id);
    nodeIds.add(n.id);
    if (n.group && !groupIds.has(n.group)) {
      throw new Error(`Node "${n.id}" references unknown group "${n.group}".`);
    }
  }
  const edgeKeys = new Set<string>();
  for (const e of spec.edges) {
    if (e.group && !groupIds.has(e.group)) {
      throw new Error(`Edge "${e.id ?? e.name ?? "(unnamed)"}" references unknown group "${e.group}".`);
    }
    if (e.id) edgeKeys.add(e.id);
    if (e.name) edgeKeys.add(e.name);
  }
  for (const g of spec.groups) {
    for (const member of g.members ?? []) {
      if (groupIds.has(member)) {
        const existingParent = effectiveGroupParent.get(member);
        if (existingParent && existingParent !== g.id) {
          throw new Error(
            `Group "${member}" is assigned to multiple parent groups ("${existingParent}" and "${g.id}").`
          );
        }
        effectiveGroupParent.set(member, g.id);
      } else if (!containerIds.has(member) && !nodeIds.has(member) && !edgeKeys.has(member)) {
        throw new Error(
          `Group "${g.id}" lists unknown member "${member}". Members must reference a container, node, edge, or group id.`
        );
      }
    }
  }
  for (const g of spec.groups) {
    const chain = new Set<string>([g.id]);
    let cur = effectiveGroupParent.get(g.id);
    while (cur) {
      if (chain.has(cur)) {
        throw new Error(`Cycle detected in group hierarchy involving "${cur}".`);
      }
      chain.add(cur);
      cur = effectiveGroupParent.get(cur);
    }
  }
  for (const c of spec.containers) {
    if (c.parent && !containerIds.has(c.parent)) {
      throw new Error(`Container "${c.id}" references unknown parent container "${c.parent}".`);
    }
  }
  const containerById = new Map(spec.containers.map((c) => [c.id, c]));
  for (const c of spec.containers) {
    const chain = new Set<string>([c.id]);
    let cur = c.parent;
    while (cur) {
      if (chain.has(cur)) {
        throw new Error(`Cycle detected in container hierarchy involving "${cur}".`);
      }
      chain.add(cur);
      cur = containerById.get(cur)?.parent;
    }
  }
  for (const n of spec.nodes) {
    if (n.container && !containerIds.has(n.container)) {
      throw new Error(`Node "${n.id}" references unknown container "${n.container}".`);
    }
  }
}

export function layoutDiagram(spec: DiagramSpec): LayoutResult {
  validateSpecReferences(spec);

  const containerById = new Map<string, ContainerSpec>(spec.containers.map((c) => [c.id, c]));
  const nodeById = new Map<string, NodeSpec>(spec.nodes.map((n) => [n.id, n]));

  const nearLabels = spec.nodes.filter((n) => n.near !== undefined);
  const primaryNodes = spec.nodes.filter((n) => n.near === undefined);

  const ancestorChain = (id: string): string[] => {
    const chain: string[] = [id];
    const node = nodeById.get(id);
    let parent = node ? node.container : containerById.get(id)?.parent;
    while (parent) {
      chain.push(parent);
      parent = containerById.get(parent)?.parent;
    }
    return chain;
  };

  const nodeMetrics = new Map<string, ComputedNodeMetrics>();
  for (const n of primaryNodes) {
    nodeMetrics.set(n.id, computeNodeMetrics(n));
  }

  const edgesByScope = new Map<string | undefined, Array<{ from: string; to: string }>>();
  const addScopeEdge = (scope: string | undefined, from: string, to: string): void => {
    const list = edgesByScope.get(scope) ?? [];
    list.push({ from, to });
    edgesByScope.set(scope, list);
  };

  for (const edge of spec.edges) {
    if (typeof edge.from !== "string" || typeof edge.to !== "string") continue;
    if (!nodeById.has(edge.from) && !containerById.has(edge.from)) continue;
    if (!nodeById.has(edge.to) && !containerById.has(edge.to)) continue;
    const fromChain = ancestorChain(edge.from).reverse();
    const toChain = ancestorChain(edge.to).reverse();
    let commonLen = 0;
    while (
      commonLen < fromChain.length &&
      commonLen < toChain.length &&
      fromChain[commonLen] === toChain[commonLen]
    ) {
      commonLen++;
    }
    const fromSibling = fromChain[commonLen];
    const toSibling = toChain[commonLen];
    const scope = commonLen > 0 ? fromChain[commonLen - 1] : undefined;
    if (fromSibling && toSibling && fromSibling !== toSibling) {
      addScopeEdge(scope, fromSibling, toSibling);
    }
  }

  interface ComputedScope {
    readonly width: number;
    readonly height: number;
    readonly childRelPositions: Map<string, { x: number; y: number }>;
  }

  const packOpts = {
    spacingX: spec.spacingX ?? H_GUTTER,
    spacingY: spec.spacingY ?? V_GUTTER,
    align: spec.align ?? "center",
  } as const;

  const computedScopes = new Map<string | undefined, ComputedScope>();

  const computeScope = (containerId: string | undefined): ComputedScope => {
    const cached = computedScopes.get(containerId);
    if (cached) return cached;

    const childContainers = spec.containers.filter((c) => c.parent === containerId);
    const childNodes = primaryNodes.filter((n) => n.container === containerId);

    const items: InternalItem[] = [];
    for (const c of childContainers) {
      const sub = computeScope(c.id);
      const minHeaderW = displayWidth(c.label) + 4;
      const naturalW = Math.max(minHeaderW, sub.width + c.paddingX * 2 + 2);
      const naturalH = Math.max(5, sub.height + CONTAINER_HEADER_ROWS + c.paddingY * 2 + 2);
      items.push({
        id: c.id,
        kind: "container",
        width: c.width ?? naturalW,
        height: c.height ?? naturalH,
        explicitX: c.x,
        explicitY: c.y,
      });
    }
    for (const n of childNodes) {
      const sz = nodeMetrics.get(n.id)!;
      items.push({
        id: n.id,
        kind: "node",
        width: sz.width,
        height: sz.height,
        explicitX: n.x,
        explicitY: n.y,
      });
    }

    const layers = assignLayers(items, edgesByScope.get(containerId) ?? []);
    const packed = packLayers(layers, spec.direction, packOpts);

    const result: ComputedScope = {
      width: packed.totalWidth,
      height: packed.totalHeight,
      childRelPositions: packed.positions,
    };
    computedScopes.set(containerId, result);
    return result;
  };

  computeScope(undefined);

  const containerRects: PositionedRect[] = [];
  const nodeRects: PositionedRect[] = [];
  const byId = new Map<string, PositionedRect>();

  const materialize = (containerId: string | undefined, offsetX: number, offsetY: number): void => {
    const scope = computedScopes.get(containerId)!;
    const childContainers = spec.containers.filter((c) => c.parent === containerId);
    const childNodes = primaryNodes.filter((n) => n.container === containerId);

    for (const c of childContainers) {
      const rel = scope.childRelPositions.get(c.id) ?? { x: 0, y: 0 };
      const sub = computedScopes.get(c.id)!;
      const minHeaderW = displayWidth(c.label) + 4;
      const width = c.width ?? Math.max(minHeaderW, sub.width + c.paddingX * 2 + 2);
      const height =
        c.height ?? Math.max(5, sub.height + CONTAINER_HEADER_ROWS + c.paddingY * 2 + 2);
      const absX = c.x !== undefined ? c.x : offsetX + rel.x;
      const absY = c.y !== undefined ? c.y : offsetY + rel.y;

      const rect: PositionedRect = {
        semanticId: c.id,
        name: c.name ?? c.label,
        text: c.label,
        kind: "box",
        x: absX,
        y: absY,
        width,
        height,
        bordered: true,
        topAligned: true,
        isContainer: true,
        ...(c.parent ? { parentContainer: c.parent } : {}),
        ...(c.group ? { group: c.group } : {}),
        ...(c.borderStyle ? { borderStyle: c.borderStyle } : {}),
        ...(c.borderChars ? { borderChars: c.borderChars } : {}),
        ...(c.dashed !== undefined ? { dashed: c.dashed } : {}),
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
      containerRects.push(rect);
      byId.set(c.id, rect);

      const innerX = absX + 1 + c.paddingX;
      const innerY = absY + 1 + CONTAINER_HEADER_ROWS + c.paddingY;
      materialize(c.id, innerX, innerY);
    }

    for (const n of childNodes) {
      const rel = scope.childRelPositions.get(n.id) ?? { x: 0, y: 0 };
      const sz = nodeMetrics.get(n.id)!;
      const absX = n.x !== undefined ? n.x : offsetX + rel.x;
      const absY = n.y !== undefined ? n.y : offsetY + rel.y;

      const rect: PositionedRect = {
        semanticId: n.id,
        name: n.name ?? n.id,
        text: sz.text,
        kind: n.kind,
        x: absX,
        y: absY,
        width: sz.width,
        height: sz.height,
        bordered: sz.bordered,
        topAligned: false,
        isContainer: false,
        ...(n.container ? { parentContainer: n.container } : {}),
        ...(n.group ? { group: n.group } : {}),
        ...(n.borderStyle ? { borderStyle: n.borderStyle } : {}),
        ...(n.borderChars ? { borderChars: n.borderChars } : {}),
        ...(n.borderChar !== undefined ? { borderChar: n.borderChar } : {}),
        ...(n.dashed !== undefined ? { dashed: n.dashed } : {}),
        ...(n.borderDash ? { borderDash: n.borderDash } : {}),
        ...(n.background ? { background: n.background } : {}),
        ...(n.backgroundChar !== undefined ? { backgroundChar: n.backgroundChar } : {}),
        ...(n.color ? { color: n.color } : {}),
        ...(n.borderColor ? { borderColor: n.borderColor } : {}),
        ...(n.backgroundColor ? { backgroundColor: n.backgroundColor } : {}),
        ...(n.textColor ? { textColor: n.textColor } : {}),
        ...(n.shadow ? { shadow: n.shadow } : {}),
        ...(sz.font ? { font: sz.font } : {}),
        ...(sz.textAlignment ? { textAlignment: sz.textAlignment } : {}),
        ...(n.textPosition ? { textPosition: n.textPosition } : {}),
        ...(sz.radius !== undefined ? { radius: sz.radius } : {}),
        ...(sz.orientation ? { orientation: sz.orientation } : {}),
        ...(sz.length !== undefined ? { length: sz.length } : {}),
      };
      nodeRects.push(rect);
      byId.set(n.id, rect);
    }
  };

  materialize(undefined, 2, 1);

  // Post-materialize container wrap pass (innermost-to-outermost):
  // If any child inside a container used explicit coordinates (or was pushed outward),
  // expand/snap unpinned container dimensions so the container cleanly encloses all its children.
  for (let i = containerRects.length - 1; i >= 0; i--) {
    const cur = containerRects[i]!;
    const cSpec = containerById.get(cur.semanticId);
    if (!cSpec) continue;

    const directChildren: PositionedRect[] = [
      ...containerRects.filter((r) => r.parentContainer === cur.semanticId),
      ...nodeRects.filter((r) => r.parentContainer === cur.semanticId),
    ];
    if (directChildren.length === 0) continue;

    const hasExplicitChild = directChildren.some((ch) => {
      const nSpec = nodeById.get(ch.semanticId);
      const subCSpec = containerById.get(ch.semanticId);
      return (
        (nSpec !== undefined && (nSpec.x !== undefined || nSpec.y !== undefined)) ||
        (subCSpec !== undefined && (subCSpec.x !== undefined || subCSpec.y !== undefined))
      );
    });
    const allChildrenExplicit = directChildren.every((ch) => {
      const nSpec = nodeById.get(ch.semanticId);
      const subCSpec = containerById.get(ch.semanticId);
      return (
        (nSpec !== undefined && nSpec.x !== undefined && nSpec.y !== undefined) ||
        (subCSpec !== undefined && subCSpec.x !== undefined && subCSpec.y !== undefined)
      );
    });
    if (!hasExplicitChild) continue;

    const minX = Math.min(...directChildren.map((ch) => ch.x));
    const minY = Math.min(...directChildren.map((ch) => ch.y));
    const maxRight = Math.max(...directChildren.map((ch) => ch.x + ch.width));
    const maxBottom = Math.max(...directChildren.map((ch) => ch.y + ch.height));

    const padX = cSpec.paddingX;
    const padY = cSpec.paddingY;
    const reqX = Math.max(0, minX - 1 - padX);
    const reqY = Math.max(0, minY - 1 - CONTAINER_HEADER_ROWS - padY);
    const reqRight = maxRight + 1 + padX;
    const reqBottom = maxBottom + 1 + padY;
    const minHeaderW = displayWidth(cSpec.label) + 4;

    const nextX =
      cSpec.x !== undefined ? cur.x : allChildrenExplicit ? reqX : Math.min(cur.x, reqX);
    const nextY =
      cSpec.y !== undefined ? cur.y : allChildrenExplicit ? reqY : Math.min(cur.y, reqY);
    const nextWidth =
      cSpec.width !== undefined
        ? cur.width
        : Math.max(
            minHeaderW,
            allChildrenExplicit ? reqRight - nextX : Math.max(cur.x + cur.width, reqRight) - nextX
          );
    const nextHeight =
      cSpec.height !== undefined
        ? cur.height
        : Math.max(
            5,
            allChildrenExplicit ? reqBottom - nextY : Math.max(cur.y + cur.height, reqBottom) - nextY
          );

    if (
      nextX !== cur.x ||
      nextY !== cur.y ||
      nextWidth !== cur.width ||
      nextHeight !== cur.height
    ) {
      const updated: PositionedRect = {
        ...cur,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
      };
      containerRects[i] = updated;
      byId.set(cur.semanticId, updated);
    }
  }

  const labelRects: PositionedRect[] = [];
  const occupiedNonContainer = (): BoxBounds[] => [...nodeRects, ...labelRects];

  for (const lbl of nearLabels) {
    const sz = computeNodeMetrics(lbl);
    const width = sz.width;
    const height = sz.height;
    const anchorTarget = lbl.near ? byId.get(lbl.near) : undefined;

    let x = lbl.x;
    let y = lbl.y;
    if (x === undefined || y === undefined) {
      if (anchorTarget) {
        const side: Side = lbl.nearSide ?? "right";
        const pref =
          side === "right"
            ? {
                x: anchorTarget.x + anchorTarget.width + 1,
                y: anchorTarget.y + Math.floor((anchorTarget.height - height) / 2),
              }
            : side === "left"
              ? {
                  x: Math.max(0, anchorTarget.x - width - 1),
                  y: anchorTarget.y + Math.floor((anchorTarget.height - height) / 2),
                }
              : side === "top"
                ? {
                    x: anchorTarget.x + Math.floor((anchorTarget.width - width) / 2),
                    y: Math.max(0, anchorTarget.y - height - 1),
                  }
                : {
                    x: anchorTarget.x + Math.floor((anchorTarget.width - width) / 2),
                    y: anchorTarget.y + anchorTarget.height + 1,
                  };
        const free = findFreePosition(occupiedNonContainer(), width, height, pref.x, pref.y);
        x = x ?? free.x;
        y = y ?? free.y;
      } else {
        const free = findFreePosition(occupiedNonContainer(), width, height, 2, 2);
        x = x ?? free.x;
        y = y ?? free.y;
      }
    }

    const rect: PositionedRect = {
      semanticId: lbl.id,
      name: lbl.name ?? lbl.id,
      text: sz.text,
      kind: lbl.kind,
      x,
      y,
      width,
      height,
      bordered: sz.bordered,
      topAligned: false,
      isContainer: false,
      ...(lbl.container ? { parentContainer: lbl.container } : {}),
      ...(lbl.group ? { group: lbl.group } : {}),
      ...(lbl.borderStyle ? { borderStyle: lbl.borderStyle } : {}),
      ...(lbl.borderChars ? { borderChars: lbl.borderChars } : {}),
      ...(lbl.borderChar !== undefined ? { borderChar: lbl.borderChar } : {}),
      ...(lbl.dashed !== undefined ? { dashed: lbl.dashed } : {}),
      ...(lbl.borderDash ? { borderDash: lbl.borderDash } : {}),
      ...(lbl.background ? { background: lbl.background } : {}),
      ...(lbl.backgroundChar !== undefined ? { backgroundChar: lbl.backgroundChar } : {}),
      ...(lbl.color ? { color: lbl.color } : {}),
      ...(lbl.borderColor ? { borderColor: lbl.borderColor } : {}),
      ...(lbl.backgroundColor ? { backgroundColor: lbl.backgroundColor } : {}),
      ...(lbl.textColor ? { textColor: lbl.textColor } : {}),
      ...(lbl.shadow ? { shadow: lbl.shadow } : {}),
      ...(sz.font ? { font: sz.font } : {}),
      ...(sz.textAlignment ? { textAlignment: sz.textAlignment } : {}),
      ...(lbl.textPosition ? { textPosition: lbl.textPosition } : {}),
      ...(sz.radius !== undefined ? { radius: sz.radius } : {}),
      ...(sz.orientation ? { orientation: sz.orientation } : {}),
      ...(sz.length !== undefined ? { length: sz.length } : {}),
    };
    labelRects.push(rect);
    byId.set(lbl.id, rect);
  }

  return {
    rects: [...containerRects, ...nodeRects, ...labelRects],
    byId,
  };
}
