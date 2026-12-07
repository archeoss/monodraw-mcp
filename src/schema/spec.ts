import path from "node:path";
import * as z from "zod/v4";
import {
  BACKGROUND_TYPE_NAMES,
  BORDER_STYLE_NAMES,
  HEAD_NOTATION_NAMES,
  HEAD_TYPE_NAMES,
  HEX_COLOR_REGEX,
  LINE_STYLE_NAMES,
  LINE_TYPE_NAMES,
  SHADOW_INTENSITY_NAMES,
  TEXT_ALIGNMENT_NAMES,
  TEXT_POSITION_NAMES,
  TRIANGLE_ORIENTATION_NAMES,
} from "./monojson.js";

export const SideSchema = z.enum(["top", "bottom", "left", "right"]);
export const SideOrAutoSchema = z.enum(["top", "bottom", "left", "right", "auto"]);
export const DirectionSchema = z.enum(["TB", "LR"]);
export const LayoutAlignSchema = z.enum(["start", "center", "end"]);
export type LayoutAlign = z.infer<typeof LayoutAlignSchema>;
export const BidirectionalModeSchema = z.enum(["none", "double-arrow", "parallel"]);

export const NodeSectionsSchema = z
  .array(z.array(z.string()).min(1))
  .min(1)
  .describe(
    "Structured horizontal sections separated by divider rules (great for ER tables and UML classes, e.g. [[\"Users\"], [\"PK id: uuid\", \"   email: text\"]])"
  );

export const BorderStyleSchema = z.enum(BORDER_STYLE_NAMES);
export const BackgroundTypeSchema = z.enum(BACKGROUND_TYPE_NAMES);
export const ShadowIntensitySchema = z.enum(SHADOW_INTENSITY_NAMES);
export const LineStyleSchema = z.enum(LINE_STYLE_NAMES);
export const LineTypeSchema = z.enum(LINE_TYPE_NAMES);
export const HeadTypeSchema = z.enum(HEAD_TYPE_NAMES);
export const HeadNotationSchema = z.enum(HEAD_NOTATION_NAMES);
export const TriangleOrientationSchema = z.enum(TRIANGLE_ORIENTATION_NAMES);
export const TextAlignmentSchema = z.enum(TEXT_ALIGNMENT_NAMES);
export const TextPositionSchema = z.enum(TEXT_POSITION_NAMES);

export const NodeKindSchema = z.enum(["box", "label", "diamond", "ellipse", "triangle", "banner"]);
export type NodeKind = z.infer<typeof NodeKindSchema>;

export const DashPatternSchema = z.strictObject({
  painted: z.number().int().min(1).default(2).describe("Painted dash run length in cells"),
  unpainted: z.number().int().min(1).default(1).describe("Unpainted gap length in cells"),
  offset: z.number().int().default(0).describe("Dash phase offset in cells"),
});

export type DashPattern = z.infer<typeof DashPatternSchema>;

export const HexColorSchema = z
  .string()
  .regex(HEX_COLOR_REGEX, "Expected #RGB, #RGBA, #RRGGBB, #RRGGBBAA, 'default', or 'transparent'")
  .describe("Hex color (#RRGGBB or #RRGGBBAA), 'default', or 'transparent'");

export const BorderCharsSchema = z
  .strictObject({
    tl: z.string().max(2).optional().describe("Top-left corner glyph (rectangles)"),
    tr: z.string().max(2).optional().describe("Top-right corner glyph (rectangles)"),
    bl: z.string().max(2).optional().describe("Bottom-left corner glyph (rectangles)"),
    br: z.string().max(2).optional().describe("Bottom-right corner glyph (rectangles)"),
    top: z.string().max(2).optional().describe("Top side / top point glyph"),
    bottom: z.string().max(2).optional().describe("Bottom side / bottom point glyph"),
    left: z.string().max(2).optional().describe("Left side / left point glyph"),
    right: z.string().max(2).optional().describe("Right side / right point glyph"),
    ul: z.string().max(2).optional().describe("Upper-left diagonal glyph (diamonds)"),
    ur: z.string().max(2).optional().describe("Upper-right diagonal glyph (diamonds)"),
    ll: z.string().max(2).optional().describe("Lower-left diagonal glyph (diamonds)"),
    lr: z.string().max(2).optional().describe("Lower-right diagonal glyph (diamonds)"),
  })
  .describe("Custom border character overrides (use '' to clear back to default)");

export type BorderCharsSpec = z.infer<typeof BorderCharsSchema>;

export const ShadowSpecSchema = z.strictObject({
  enabled: z.boolean().default(true).describe("Enable or disable drop shadow"),
  intensity: ShadowIntensitySchema.default("low").describe(
    "Shadow shade density: 'low' (░), 'medium' (▒), 'high' (▓), or 'full' (█)"
  ),
  offsetX: z.number().int().default(1).describe("Horizontal shadow offset in columns"),
  offsetY: z.number().int().default(1).describe("Vertical shadow offset in rows"),
  char: z
    .string()
    .max(2)
    .optional()
    .describe("Optional single-character shadow glyph override (overrides intensity shade)"),
  color: HexColorSchema.optional().describe("Optional drop shadow color"),
});

export type ShadowSpec = z.infer<typeof ShadowSpecSchema>;

export const WaypointSchema = z.strictObject({
  x: z.number().int().describe("Grid column coordinate"),
  y: z.number().int().describe("Grid row coordinate"),
});

export const LineTapEndpointSchema = z.strictObject({
  line: z.string().min(1).describe("Target edge id or name to tap onto (creates live type_id: 24 T-junction)"),
  at: z
    .number()
    .min(0)
    .max(1)
    .default(0.5)
    .describe("Relative position along the target line (0.0 to 1.0)"),
});

export const EdgeEndpointSchema = z.union([
  z.string().min(1).describe("Node, diamond, ellipse, or container id/name"),
  LineTapEndpointSchema,
]);

export const GroupSpecSchema = z.strictObject({
  id: z.string().min(1).describe("Stable semantic identifier for the native Monodraw group"),
  name: z.string().min(1).optional().describe("Optional Monodraw layer name (defaults to id)"),
  parent: z.string().min(1).optional().describe("Optional parent group id for nested groups"),
  allowSubshapeSelection: z
    .boolean()
    .default(true)
    .describe("Allow selecting individual child shapes inside this group in Monodraw.app"),
  members: z
    .array(z.string().min(1))
    .optional()
    .describe("Optional list of container, node, or edge ids/names to place inside this group"),
});

export type GroupSpec = z.infer<typeof GroupSpecSchema>;

export const ContainerSpecSchema = z.strictObject({
  id: z.string().min(1).describe("Stable semantic identifier for the container"),
  label: z.string().min(1).describe("Header text shown at the top of the container"),
  name: z.string().min(1).optional().describe("Optional Monodraw layer name (defaults to label)"),
  parent: z
    .string()
    .min(1)
    .optional()
    .describe("Optional parent container id for nested containers"),
  group: z.string().min(1).optional().describe("Optional native Monodraw group id"),
  x: z.number().int().optional().describe("Optional explicit top-left column"),
  y: z.number().int().optional().describe("Optional explicit top-left row"),
  width: z.number().int().min(5).optional().describe("Optional explicit width in columns"),
  height: z.number().int().min(4).optional().describe("Optional explicit height in rows"),
  paddingX: z.number().int().min(1).max(12).default(2).describe("Horizontal inner padding"),
  paddingY: z.number().int().min(1).max(8).default(1).describe("Vertical inner padding"),
  borderStyle: BorderStyleSchema.optional().describe(
    "Border style: 'single-light', 'single-heavy', 'double', 'dashed-light', 'dashed-heavy', 'none', 'transparent', 'opaque'"
  ),
  borderChars: BorderCharsSchema.optional().describe("Custom border glyph overrides"),
  dashed: z.boolean().optional().describe("Enable dashed border with default 2:1 pattern"),
  borderDash: DashPatternSchema.optional().describe("Custom dashed border pattern (implies dashed=true)"),
  background: BackgroundTypeSchema.optional().describe("Background fill: 'none', 'opaque', 'char', 'block'"),
  backgroundChar: z
    .string()
    .max(2)
    .optional()
    .describe("Fill character when background='char'"),
  color: HexColorSchema.optional().describe("Shape content/foreground color"),
  borderColor: HexColorSchema.optional().describe("Border stroke color"),
  backgroundColor: HexColorSchema.optional().describe("Background fill color"),
  textColor: HexColorSchema.optional().describe("Header text color"),
  shadow: ShadowSpecSchema.optional().describe("Drop shadow settings"),
  font: z.string().min(1).optional().describe("Optional FIGlet banner font name or Monodraw font id"),
});

export const NodeSpecSchema = z.strictObject({
  id: z.string().min(1).describe("Stable semantic identifier for the node"),
  text: z
    .string()
    .default("")
    .describe("Node text (supports \\n for multiline and Unicode/Cyrillic; optional for triangles or when sections is set)"),
  label: z
    .string()
    .optional()
    .describe("Fallback alias for text (used if text is omitted or empty)"),
  sections: NodeSectionsSchema.optional(),
  dividerChar: z
    .string()
    .max(2)
    .optional()
    .describe("Optional divider glyph between sections (defaults to '─', '━' for heavy, or '═' for double border)"),
  name: z
    .string()
    .min(1)
    .optional()
    .describe("Optional Monodraw layer name (defaults to id)"),
  container: z
    .string()
    .min(1)
    .optional()
    .describe("Optional enclosing container id"),
  group: z.string().min(1).optional().describe("Optional native Monodraw group id"),
  kind: NodeKindSchema.default("box").describe(
    "'box' (rectangle), 'label' (borderless text), 'diamond' (native decision shape), 'ellipse' (native oval), 'triangle', or 'banner' (FIGlet text)"
  ),
  bordered: z
    .boolean()
    .optional()
    .describe("Explicit border toggle (overrides kind default)"),
  borderStyle: BorderStyleSchema.optional().describe(
    "Border style for boxes: 'single-light', 'single-heavy', 'double', 'dashed-light', 'dashed-heavy', 'none', 'transparent', 'opaque'"
  ),
  borderChars: BorderCharsSchema.optional().describe(
    "Custom border glyph overrides for boxes (tl/tr/bl/br/top/bottom/left/right) or diamonds (top/bottom/left/right/ul/ur/ll/lr)"
  ),
  borderChar: z
    .string()
    .max(2)
    .optional()
    .describe("Custom border glyph override for ellipses (border_tixel)"),
  dashed: z.boolean().optional().describe("Enable dashed border on boxes (2:1 pattern)"),
  borderDash: DashPatternSchema.optional().describe("Custom dashed border pattern on boxes"),
  background: BackgroundTypeSchema.optional().describe("Background fill: 'none', 'opaque', 'char', 'block'"),
  backgroundChar: z.string().max(2).optional().describe("Fill character when background='char'"),
  color: HexColorSchema.optional().describe("Shape content/foreground color"),
  borderColor: HexColorSchema.optional().describe("Border stroke color"),
  backgroundColor: HexColorSchema.optional().describe("Background fill color"),
  textColor: HexColorSchema.optional().describe("Text color"),
  shadow: ShadowSpecSchema.optional().describe("Drop shadow settings"),
  font: z
    .string()
    .min(1)
    .optional()
    .describe("FIGlet banner font preset (e.g. 'standard', 'small', 'slant', 'digital', 'block') or full Monodraw font id"),
  textAlignment: TextAlignmentSchema.optional().describe("Horizontal text alignment: 'left', 'center', 'right'"),
  textPosition: TextPositionSchema.optional().describe("Vertical text alignment: 'top', 'center', 'bottom'"),
  radius: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Diamond radius in rows (only for kind='diamond'; auto-sized from text if omitted)"),
  orientation: TriangleOrientationSchema.optional().describe(
    "Triangle orientation: 'up', 'down', 'left', 'right' (only for kind='triangle', default 'up')"
  ),
  length: z
    .number()
    .int()
    .min(2)
    .optional()
    .describe("Triangle base length in cells (only for kind='triangle', default 6)"),
  x: z.number().int().optional().describe("Optional explicit top-left column"),
  y: z.number().int().optional().describe("Optional explicit top-left row"),
  width: z.number().int().min(3).optional().describe("Optional explicit width in columns"),
  height: z.number().int().min(1).optional().describe("Optional explicit height in rows"),
  near: z
    .string()
    .min(1)
    .optional()
    .describe("Optional node id to place a floating label beside"),
  nearSide: SideSchema.optional().describe("Side of 'near' node to place this label"),
});

export const EdgeSpecSchema = z.strictObject({
  id: z.string().min(1).optional().describe("Optional semantic id for the edge"),
  name: z.string().min(1).optional().describe("Optional Monodraw layer name"),
  group: z.string().min(1).optional().describe("Optional native Monodraw group id"),
  from: EdgeEndpointSchema.describe("Source shape id/name or line T-junction tap"),
  to: EdgeEndpointSchema.describe("Target shape id/name or line T-junction tap"),
  fromSide: SideOrAutoSchema.default("auto").describe("Attachment side on source shape"),
  toSide: SideOrAutoSchema.default("auto").describe("Attachment side on target shape"),
  startArrow: z.boolean().default(false).describe("Draw default arrowhead at the start of the line"),
  endArrow: z.boolean().default(true).describe("Draw default arrowhead at the end of the line"),
  startHead: HeadTypeSchema.optional().describe(
    "Rich head glyph at start (overrides startArrow): 'none', 'arrow', 'hollow-arrow', 'diamond', 'hollow-diamond', 'circle', 'hollow-circle', 'square', 'er-one', 'er-many', 'er-one-only', 'er-zero-or-one', 'er-one-or-many', 'er-zero-or-many', etc."
  ),
  endHead: HeadTypeSchema.optional().describe(
    "Rich head glyph at end (overrides endArrow): 'none', 'arrow', 'hollow-arrow', 'diamond', 'hollow-diamond', 'circle', 'hollow-circle', 'square', 'er-one', 'er-many', 'er-one-only', 'er-zero-or-one', 'er-one-or-many', 'er-zero-or-many', etc."
  ),
  startHeadChar: z
    .string()
    .max(2)
    .optional()
    .describe("Custom single-character glyph override for the start head"),
  endHeadChar: z
    .string()
    .max(2)
    .optional()
    .describe("Custom single-character glyph override for the end head"),
  headNotation: HeadNotationSchema.optional().describe(
    "ER crow's-foot notation style for er-* heads: 'orthogonal', 'diagonal', or 'hat'"
  ),
  color: HexColorSchema.optional().describe("Line stroke color"),
  lineStyle: LineStyleSchema.optional().describe(
    "Line stroke style: 'single-light', 'single-heavy', 'double', 'dashed-light', 'dashed-heavy', 'opaque', 'transparent'"
  ),
  lineType: LineTypeSchema.optional().describe(
    "Line routing geometry: 'step', 'auto', 'diagram', 'manual', or 'staggered'"
  ),
  dashed: z.boolean().optional().describe("Enable dashed line stroke with default 2:1 pattern"),
  dash: DashPatternSchema.optional().describe("Custom dashed line pattern (implies dashed=true)"),
  bidirectional: BidirectionalModeSchema.default("none").describe(
    "'none', 'double-arrow' (single line with both arrowheads), or 'parallel' (two offset opposite lines)"
  ),
  label: z.string().min(1).optional().describe("Optional floating text label placed beside the line"),
  waypoints: z
    .array(WaypointSchema)
    .optional()
    .describe("Optional explicit intermediate grid waypoints"),
});

export const DiagramSpecSchema = z.strictObject({
  canvasName: z.string().min(1).default("Canvas 1").describe("Monodraw canvas name"),
  direction: DirectionSchema.default("TB").describe(
    "Primary flow direction: 'TB' (top-to-bottom) or 'LR' (left-to-right)"
  ),
  spacingX: z
    .number()
    .int()
    .min(1)
    .max(40)
    .optional()
    .describe("Horizontal gutter between laid-out shapes in columns (default 6)"),
  spacingY: z
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe("Vertical gutter between laid-out shapes in rows (default 4)"),
  align: LayoutAlignSchema.optional().describe(
    "Cross-axis alignment within auto-layout layers: 'start', 'center' (default), or 'end'"
  ),
  asciiHeads: z
    .boolean()
    .optional()
    .describe("Auto-assign directional 7-bit ASCII arrowheads (v/^/>/<) on edges without custom head chars"),
  groups: z
    .array(GroupSpecSchema)
    .default([])
    .describe("Optional native Monodraw shape groups (type_id: 3)"),
  containers: z.array(ContainerSpecSchema).default([]).describe("Container frames (supports nesting)"),
  nodes: z.array(NodeSpecSchema).default([]).describe("Boxes, diamonds, ellipses, triangles, banners, and labels"),
  edges: z.array(EdgeSpecSchema).default([]).describe("Connectors and arrows between shapes"),
});

export type ContainerSpec = z.infer<typeof ContainerSpecSchema>;
export type NodeSpec = z.infer<typeof NodeSpecSchema>;
export type EdgeSpec = z.infer<typeof EdgeSpecSchema>;
export type EdgeEndpoint = z.infer<typeof EdgeEndpointSchema>;
export type DiagramSpec = z.infer<typeof DiagramSpecSchema>;
export type DiagramSpecInput = z.input<typeof DiagramSpecSchema>;
export type Waypoint = z.infer<typeof WaypointSchema>;
export type Direction = z.infer<typeof DirectionSchema>;

export const UpdateNodePatchSchema = z.strictObject({
  target: z.string().min(1).describe("Target shape object_id (UUID) or unique exact name"),
  text: z.string().optional().describe("Replacement text content"),
  label: z.string().optional().describe("Fallback alias for text"),
  sections: NodeSectionsSchema.optional(),
  dividerChar: z
    .string()
    .max(2)
    .optional()
    .describe("Optional divider glyph between sections when updating sections"),
  name: z.string().min(1).optional().describe("Replacement Monodraw layer name"),
  x: z.number().int().optional().describe("Explicit new top-left column"),
  y: z.number().int().optional().describe("Explicit new top-left row"),
  width: z.number().int().min(3).optional().describe("Explicit new width"),
  height: z.number().int().min(1).optional().describe("Explicit new height"),
  bordered: z.boolean().optional().describe("Toggle shape border"),
  borderStyle: BorderStyleSchema.optional().describe("Replacement border style for rectangular shapes"),
  borderChars: BorderCharsSchema.optional().describe("Custom border glyph overrides"),
  borderChar: z.string().max(2).optional().describe("Custom border glyph override for ellipses"),
  dashed: z.boolean().optional().describe("Toggle dashed border on rectangular shapes"),
  borderDash: DashPatternSchema.optional().describe("Custom dashed border pattern (implies dashed=true)"),
  background: BackgroundTypeSchema.optional().describe("Replacement background fill type"),
  backgroundChar: z.string().max(2).optional().describe("Replacement fill character for background='char'"),
  color: HexColorSchema.optional().describe("Shape content/foreground color"),
  borderColor: HexColorSchema.optional().describe("Border stroke color"),
  backgroundColor: HexColorSchema.optional().describe("Background fill color"),
  textColor: HexColorSchema.optional().describe("Text color"),
  shadow: ShadowSpecSchema.optional().describe("Update or disable drop shadow"),
  font: z
    .string()
    .optional()
    .describe("Set FIGlet banner font preset/id, or empty string \"\" to clear font back to plain text"),
  textAlignment: TextAlignmentSchema.optional().describe("Horizontal text alignment"),
  textPosition: TextPositionSchema.optional().describe("Vertical text alignment"),
  radius: z.number().int().min(1).optional().describe("New radius for diamond shapes"),
  orientation: TriangleOrientationSchema.optional().describe("New orientation for triangle shapes"),
  length: z.number().int().min(2).optional().describe("New base length for triangle shapes"),
  autoResize: z
    .boolean()
    .default(true)
    .describe("When text grows past current size, expand shape automatically"),
});

export const UpdateEdgePatchSchema = z.strictObject({
  target: z.string().min(1).describe("Target line object_id (UUID) or unique exact name"),
  name: z.string().min(1).optional().describe("Replacement line name"),
  startArrow: z.boolean().optional().describe("Toggle default arrowhead at start"),
  endArrow: z.boolean().optional().describe("Toggle default arrowhead at end"),
  startHead: HeadTypeSchema.optional().describe("Set rich head glyph at start"),
  endHead: HeadTypeSchema.optional().describe("Set rich head glyph at end"),
  startHeadChar: z.string().max(2).optional().describe("Custom start head glyph override ('' to clear)"),
  endHeadChar: z.string().max(2).optional().describe("Custom end head glyph override ('' to clear)"),
  headNotation: HeadNotationSchema.optional().describe("Set ER crow's-foot notation style"),
  color: HexColorSchema.optional().describe("Line stroke color"),
  lineStyle: LineStyleSchema.optional().describe("Set line stroke style"),
  lineType: LineTypeSchema.optional().describe("Set line routing geometry"),
  dashed: z.boolean().optional().describe("Toggle dashed line stroke"),
  dash: DashPatternSchema.optional().describe("Set custom dash pattern (implies dashed=true)"),
  from: z.string().min(1).optional().describe("Re-attach start to another shape object_id/name"),
  to: z.string().min(1).optional().describe("Re-attach end to another shape object_id/name"),
  fromSide: SideSchema.optional().describe("Attachment side when re-attaching start"),
  toSide: SideSchema.optional().describe("Attachment side when re-attaching end"),
  label: z.string().min(1).optional().describe("Add a new floating label beside this line"),
});

export const DiagramPatchSchema = z.strictObject({
  relayout: z
    .boolean()
    .default(false)
    .describe("When false (default), preserve untouched coordinates. Set true to re-run full grid layout."),
  direction: DirectionSchema.optional().describe("Layout direction used only when relayout=true"),
  spacingX: z.number().int().min(1).max(40).optional().describe("Horizontal gutter used when relayout=true"),
  spacingY: z.number().int().min(1).max(30).optional().describe("Vertical gutter used when relayout=true"),
  align: LayoutAlignSchema.optional().describe("Cross-axis alignment used when relayout=true"),
  asciiHeads: z
    .boolean()
    .optional()
    .describe("Auto-assign directional 7-bit ASCII arrowheads (v/^/>/<) on added or relaid-out edges"),
  updateNodes: z.array(UpdateNodePatchSchema).default([]).describe("Modify existing shapes/containers/labels"),
  updateEdges: z.array(UpdateEdgePatchSchema).default([]).describe("Modify existing lines"),
  addGroups: z.array(GroupSpecSchema).default([]).describe("Add new native Monodraw groups"),
  addContainers: z.array(ContainerSpecSchema).default([]).describe("Add new container frames"),
  addNodes: z.array(NodeSpecSchema).default([]).describe("Add new shapes (boxes, diamonds, ellipses, triangles, banners, labels)"),
  addEdges: z.array(EdgeSpecSchema).default([]).describe("Add new connectors"),
  removeTargets: z
    .array(z.string().min(1))
    .default([])
    .describe("Remove shapes, groups, or lines by object_id or unique exact name (also cleans up orphaned edges)"),
});

export type UpdateNodePatch = z.infer<typeof UpdateNodePatchSchema>;
export type UpdateEdgePatch = z.infer<typeof UpdateEdgePatchSchema>;
export type DiagramPatch = z.infer<typeof DiagramPatchSchema>;
export type DiagramPatchInput = z.input<typeof DiagramPatchSchema>;

export function resolveAndValidatePath(
  filePath: string,
  allowedExtensions: readonly (".monojson" | ".monopic")[]
): string {
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!allowedExtensions.includes(ext as ".monojson" | ".monopic")) {
    throw new Error(
      `Refused path "${filePath}": extension "${ext || "(none)"}" is not allowed here. Expected ${allowedExtensions.join(" or ")}.`
    );
  }
  return resolved;
}
