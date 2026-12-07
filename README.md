# monodraw-mcp

Author, inspect, patch, verify, render, and open native Monodraw `.monojson` and `.monopic` (v5) diagrams via a standalone CLI and stdio MCP server.

## Requirements

- macOS with `Monodraw.app` and its CLI at `/usr/local/bin/monodraw` (override with `MONODRAW_CLI_PATH`).
- Bun (`>=1.2`) or Node.js (`>=20.3`).

## Build & Test

```sh
bun install
bun run build
bun test
```

## MCP Server (stdio)

Run directly with Bun or Node:

```sh
bun /path/to/monodraw-mcp/dist/mcp.js
```

Exposed tools (compact wire schemas `<920 B`/tool; full JSON Schemas served via MCP resources `monodraw://schema/spec` and `monodraw://schema/patch`):
- `monodraw_create_diagram` — create a `.monojson` or `.monopic` from a semantic spec (nested containers that auto-wrap explicit or auto-laid-out children, configurable `spacingX`/`spacingY`/`align`, multi-pass crossing reduction, skip-edge detour routing, opt-in 7-bit `asciiHeads`, sectioned ER/UML entity boxes, boxes, diamonds, ellipses, triangles, FIGlet banners, floating labels, native groups, border/line styles & dashes, custom border/head glyphs, hex colors, drop shadows, backgrounds, rich arrowheads & ER crow's-foot notation, parallel bidirectional pairs, and live `type_id: 24` T-junctions), CLI-verified atomically with layout & preview lint warnings (`overlap`, `clipped_text`, `header_overlap`, `out_of_bounds`, `text_obscured`, `non_ascii`) and inline ASCII/Unicode preview.
- `monodraw_inspect_diagram` — semantically parse `.monojson` and v5 `.monopic` into groups, containers, shapes (`object_id`, `name`, `kind`, `text`, styles, colors, custom glyphs, bounds), edges, unknown preserved object count, and layout lint warnings.
- `monodraw_update_diagram` — conservative patch on `.monojson` or `.monopic` (`relayout=false` default preserves manual coordinates and unknown Monodraw objects verbatim) supporting v2/v2.2 shapes, entity sections, styles, colors, custom glyphs, groups, and live T-junctions, with atomic CLI validation and layout lint warnings.
- `monodraw_render_diagram` — render `.monojson` / `.monopic` via `/usr/local/bin/monodraw`.
- `monodraw_open_diagram` — open `.monojson` / `.monopic` in `Monodraw.app`.
- `monodraw_list_diagrams` — discover `.monojson` / `.monopic` files in a workspace.

## Agent Skill & Format Documentation

- [`skills/monodraw/SKILL.md`](./skills/monodraw/SKILL.md) — Agent skill with idiomatic workflow, layout, styling, and patching conventions for `monodraw-mcp`.
- [`docs/architecture.monojson`](./docs/architecture.monojson) — Native Monodraw v5 architecture diagram of `monodraw-mcp` (pure auto-layout).
- [`docs/monojson-v5.schema.json`](./docs/monojson-v5.schema.json) — JSON Schema (Draft 2020-12) extracted from `MonodrawCore.framework`.
- [`docs/monojson-v5-reference.md`](./docs/monojson-v5-reference.md) — Complete `.monojson` v5 `type_id`, enum, and invariant reference.

## CLI

```sh
bun dist/cli.js create diagram.monojson --spec spec.json --unicode
bun dist/cli.js create diagram.monopic --spec spec.json --unicode
bun dist/cli.js inspect diagram.monopic --preview
bun dist/cli.js update diagram.monopic --patch patch.json
bun dist/cli.js render diagram.monojson --unicode
bun dist/cli.js open diagram.monojson
bun dist/cli.js list .
```
