---
name: monodraw
description: Create, inspect, edit, verify, and render native Monodraw v5 (.monojson and .monopic) ASCII/Unicode diagrams using monodraw-mcp tools or monodraw-cli. Use whenever asked to draw, update, or export architecture diagrams, flowcharts, ER diagrams, sequence/topology diagrams, or FIGlet banners in Monodraw format.
---

# Authoring & Editing Monodraw Diagrams (`monodraw-mcp`)

Use `monodraw-mcp` to create and maintain **native Monodraw v5** diagrams (`.monojson` or compressed `.monopic`). Every write is validated atomically through `/usr/local/bin/monodraw` and returns the rendered text preview inline.

## Choosing `.monojson` vs `.monopic`

- **`.monojson` (recommended for repos & git diffs):** pretty-printed JSON, diffable in code review, directly editable in `Monodraw.app`.
- **`.monopic`:** Monodraw's default binary format (`\xffMONOPIC\x01` + gzipped `.monojson`). Supported natively by all `monodraw_*` tools (`create`, `inspect`, `update`, `render`, `open`, `list`).

## When to Use Inline Code-Comment Diagrams

- Keep diagrams out of routine code edits to avoid comment rot and noisy diffs; prefer saving persistent architecture/ER diagrams under `docs/` as `.monojson`.
- When **documenting or explaining** non-obvious **state machines, wire/binary protocols, or lock/pipeline flows** in module doc comments—or when asked for an inline diagram—render with `monodraw_create_diagram` (`dryRun: true`, `unicode: false` + `spec.asciiHeads: true` for strict 7-bit ASCII, or `unicode: true` when box-drawing is acceptable) and paste the verified output rather than hand-drawing ASCII boxes.

## Core Workflow

1. **Create new diagrams** with `monodraw_create_diagram`:
   - The tool exposes compact wire schemas; the full strict JSON Schemas are MCP resources `monodraw://schema/spec` and `monodraw://schema/patch`. Read them when you need advanced options. Prefer `text` on nodes (`label` is also accepted as a fallback alias on nodes; `label` is canonical on containers and edges). Minimal valid spec:
     ```json
     {"nodes": [{"id": "a", "text": "Client"}, {"id": "b", "text": "API", "kind": "box"}],
      "edges": [{"from": "a", "to": "b", "label": "HTTP"}]}
     ```
   - Start with `dryRun: true, unicode: true` for complex layouts to inspect the ASCII/Unicode render before writing to disk.
   - Pass `open: true` only when the user wants to view/polish the diagram in `Monodraw.app`.
   - Use `overwrite: true` only when intentionally replacing an existing file.
2. **Edit existing diagrams** safely:
   - First call `monodraw_inspect_diagram` to get `objectId`s, `name`s, bounds, containers, groups, and styles.
   - Call `monodraw_update_diagram` with `relayout: false` (default) for targeted edits—this preserves manual coordinates and any unmodeled Monodraw objects (images, tables, freehand strokes) verbatim.
   - Use `relayout: true` only when restructuring topology or switching flow direction (`TB` ↔ `LR`).
   - Prefer `objectId` over `name` when multiple shapes share a name.
3. **Render / Export** with `monodraw_render_diagram`:
   - `unicode: true, trimWhitespace: true` for crisp box-drawing Markdown blocks.
   - `unicode: false` gives ASCII borders and lines, but Monodraw's default arrowhead glyph (`▼`, `▶`) is still Unicode. For **strict 7-bit ASCII** output, set `asciiHeads: true` in `spec` (auto-assigns directional `v`, `^`, `>`, `<` arrowheads and enables the `non_ascii` lint check) or set `endHeadChar` / `endArrow: false` per edge.
   - `format: "json"` for Monodraw CLI's JSON output.

## Designing Clean Diagrams

### Layout & Hierarchy
- Set `direction: "TB"` (top-to-bottom) for layered architectures and flowcharts, or `"LR"` (left-to-right) for pipelines and ER schemas.
- Tune layout spacing and alignment with `spacingX` (default `6`), `spacingY` (default `4`), and `align` (`"start" | "center" | "end"`, default `"center"`).
- Auto-layout handles chains, trees, and skip/back edges (automatically detouring edges that would cross intermediate nodes). For dense multi-column state machines with many cross-links, giving nodes explicit `x`/`y` (plus uniform `width`) and pinning `fromSide`/`toSide` produces the cleanest layout.
- Group related services in **`containers`** (supports nesting via `parent`). Containers auto-size around both auto-laid-out and explicitly-positioned children, and keep header labels clear of incoming vertical edges.
- Use **`groups`** (`type_id: 3`) for logical selection groups in `Monodraw.app` (supports nesting via `parent` or `members`). Note: deleting a group removes its member shapes and their orphaned edges.
- Keep labels concise (`\n` for 2–3 short lines). Avoid packing long prose inside boxes; attach floating `kind: "label"` nodes with `near` + `nearSide` for annotations.

### Shapes (`nodes[].kind`)
| `kind` | Purpose | Key options |
| --- | --- | --- |
| `box` (default) | Services, ER tables, UML classes, steps | `sections` (horizontal divider rows), `dividerChar`, `borderStyle`, `dashed`, `borderDash`, `borderChars`, `background`, `shadow` |
| `diamond` | Decisions / branches | `radius` (auto-sized from text), `borderChars` (`top/bottom/left/right/ul/ur/ll/lr`) |
| `ellipse` | Start/end states, actors, boundaries | `width`, `height`, `borderChar` |
| `triangle` | Directional badges / accents (non-attachable) | `orientation` (`up`/`down`/`left`/`right`), `length` |
| `banner` | FIGlet section titles | `font` (`standard`, `small`, `slant`, `smslant`, `shadow`, `smshadow`, `big`, `block`, `bubble`, `banner`, `digital`, `lean`, `script`, `smscript`, `ivrit`) |
| `label` | Borderless floating notes | `near`, `nearSide`, `textAlignment`, `textPosition` |

### Connectors & Edges (`edges[]`)
- **Attachment sides:** leave `fromSide: "auto", toSide: "auto"` for automatic routing, or pin sides explicitly (`top`/`bottom`/`left`/`right`) for crisp ER diagrams and decision branches. Edges pinned to the same side of a node all attach to that side's midpoint and share a trunk—give sibling edges distinct sides or explicit `waypoints` when their paths/labels need separation.
- **Line styles & types:** `lineStyle` (`single-light`, `single-heavy`, `double`, `dashed-light`, `dashed-heavy`), `dashed` / `dash: { painted, unpainted, offset }`, `lineType` (`step`, `auto`, `diagram`, `manual`, `staggered`).
- **Bidirectional:** `bidirectional: "double-arrow"` (single line with both heads) or `"parallel"` (two offset opposite lines).
- **Rich arrowheads & ER crow's-foot:** `startHead` / `endHead` support `arrow`, `hollow-arrow`, `diamond`, `hollow-diamond`, `circle`, `hollow-circle`, `square`, `hollow-square`, `bullseye-*`, `dotted-circle`, `shaded-circle`, and `er-one`, `er-many`, `er-one-only`, `er-zero-or-one`, `er-one-or-many`, `er-zero-or-many` (with `headNotation: "orthogonal" | "diagonal" | "hat"`).
- **Live T-junctions (`type_id: 24`):** tap an edge mid-span with `from: { line: "<edgeId|edgeName|objectId>", at: 0.5 }` (or on `to`). The junction stays attached even when moved in `Monodraw.app`.

### Styling: Hex Colors & Custom Glyphs (v2.1+)
- **Hex colors** (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, `"default"`, `"transparent"`):
  - Shapes/containers: `borderColor`, `backgroundColor`, `textColor`, `color` (content/triangle fill), `shadow.color`.
  - Edges: `color`.
  - Note: CLI plain-text render omits color codes, while `Monodraw.app` and SVG/PNG exports preserve exact colors.
- **Custom glyph overrides:**
  - Boxes/containers: `borderChars: { tl, tr, bl, br, top, bottom, left, right }`.
  - Diamonds: `borderChars: { top, bottom, left, right, ul, ur, ll, lr }`.
  - Ellipses: `borderChar: "*"`.
  - Edges: `startHeadChar` / `endHeadChar` (auto-enables an arrow head if none was specified; pass `""` in `updateEdges` to reset).

## Verification Checklist
- Always read the returned preview **and any `warnings`** (`overlap`, `clipped_text`, `header_overlap`, `out_of_bounds`, `text_obscured`, `non_ascii`) from `monodraw_create_diagram` / `monodraw_update_diagram` / `monodraw_inspect_diagram`.
- The preview is the final truth: visually scan every node's text and every edge's path/label for ambiguity or awkward crossings; adjust `direction`, `spacingX`/`spacingY`, `align`, `fromSide`/`toSide`, `nearSide`, or explicit `waypoints` if needed.
- On `updateNodes`, set `autoResize: true` (default) when growing text or updating `sections` so boxes, diamonds, and ellipses expand automatically.
