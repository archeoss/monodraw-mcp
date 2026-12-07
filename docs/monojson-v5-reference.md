# Monodraw `.monojson` v5 Format Reference

Extracted directly from `MonodrawCore.framework` (Monodraw 1.7.1, build 118) and empirically verified against `/usr/local/bin/monodraw`.

Machine-readable JSON Schema (Draft 2020-12): [`docs/monojson-v5.schema.json`](./monojson-v5.schema.json).

## Container Formats

- **`.monojson`**: Plain UTF-8 JSON `{ "header": { "v": 5 }, "object_list": [ ... ] }`.
- **`.monopic`**: 9-byte binary header `\xffMONOPIC\x01` followed by a standard gzip-compressed `.monojson` payload.
- **`.monosnippet`**: Bundle directory with `snippet-metadata.json` and `snippet-content.json` (compressed object-map form with `"objects": { "obj-1": ... }` and `"canvas_origin": true`).

## Complete `type_id` Table (24 Valid IDs in `0..29`)

Derived from `-[HTModelObjectDecoder classForPersistentValue:]` (bitmask `0x3fff3eab`):

| `type_id` | Class | Inheritance | Purpose |
| ---: | :--- | :--- | :--- |
| `0` | `HTModelDocument` | `PersistentObject` | Root document (`canvas_refs`, `alphabet`, `shape_seq_numbers`) |
| `1` | `HTModelCanvasShape` | `Shape` | Canvas container (`shape_type: 6`) |
| `3` | `HTModelGroupShape` | `Shape` | Native shape group (`shape_type: 8`, `subshape_selection`) |
| `5` | `HTModelLineShape` | `Shape` | Connector / polyline (`shape_type: 2`) |
| `7` | `HTModelTriangleShape` | `Shape` | Triangle (`shape_type: 3`, `triangle`) |
| `9` | `HTModelLineSegment` | `PersistentObject` | Line segment bend direction (`direction`: `1` H-V / `2` V-H) |
| `10` | `HTModelLineSegmentEnd` | `LineBasePosition` | Line endpoint (`position_ref`, `head_type`) |
| `11` | `HTModelStaticPosition` | `BasePosition` | Static grid point (`point: "x,y"`) |
| `12` | `HTModelRectPosition` | `BasePosition` | Discrete rect anchor (`rect_position: 1..25`, `position_flags`) |
| `13` | `HTPasteboardShapeList` | `PersistentObject` | Clipboard/pasteboard container (`shapes`) |
| `16` | `HTModelLineSegmentPosition` | `LineBasePosition` | Attachment point on a line segment (`line_seg_pos_type`, `line_seg_pos_shape_ref`) |
| `17` | `HTModelRectangularContentPosition` | `BasePosition` | Local point on/inside a rect (`content_point`, `on_border`) |
| `18` | `HTModelTixmap` | `PersistentObject` | Sparse text/tixel layer (`tixels: { text_content, text_points }`) |
| `19` | `HTModelLineDiagramPosition` | `LineBasePosition` | Attachment on a `line_type: 3` diagram line (`line_dia_pos`, `line_dia_seg`) |
| `20` | `HTModelRectangularShape` | `RectPositionedShape` | Rectangle / text box (`shape_type: 1` or `4`) |
| `21` | `HTModelDiamondShape` | `PrimitiveShape` | Diamond (`shape_type: 9`, `anchor_point`, `anchor_pos`, `radius`) |
| `22` | `HTModelDiamondStandardPosition` | `DiamondBasePosition` | Standard diamond anchor (`dpos: 1..9`) |
| `23` | `HTModelDiamondContentPosition` | `DiamondBasePosition` | Custom diamond anchor (`dcpos_point`) |
| `24` | `HTModelLinePointIndexPosition` | `LineBasePosition` | Live T-junction attachment along a line (`line_pt_idx`, `line_pt_rel`) |
| `25` | `HTModelImageShape` | `Shape` | Reference image overlay (`shape_type: 10`, `img_data`, `img_bounds`, `img_opacity`) |
| `26` | `HTModelTableShape` | `RectPositionedShape` | Experimental/unfinished table (`shape_type: 11`, `rows`, `cols`, `cells`) |
| `27` | `HTModelText` | `PersistentObject` | Text & FIGlet banner model (`text`, alignment/position/sweep/movement, insets, font) |
| `28` | `HTModelEllipseShape` | `RectPositionedShape` | Ellipse (`shape_type: 12`, `model_text_ref`, `text_container_control`, `border_tixel`) |
| `29` | `HTModelTableCell` | `PersistentObject` | Table cell (`cell_index`, `text_ref`) |

Unused `type_id`s: `2, 4, 6, 8, 14, 15`.

## Required Graph & Ownership Invariants

Empirically verified against `/usr/local/bin/monodraw` (violating these causes silent empty output or decode failure):

1. **Position ownership (`position_refs`)**: Every `HTModelBasePosition` (`type_id` `11`, `12`, `16`, `17`, `19`, `22`, `23`, `24`) MUST be listed in its owning shape's `position_refs` array:
   - Static positions (`11`) used by canvas/group children go in the parent canvas or group's `position_refs`.
   - Rect anchors (`12`, `17`) go in that rect/ellipse's `position_refs`.
   - Diamond anchors (`22`, `23`) go in that diamond's `position_refs`.
   - Line T-junction positions (`24`) go in the target line's `position_refs`.
2. **Required tixmaps**:
   - `HTModelRectangularShape` (`20`) requires both `content_tixels` and `border_tixels` referencing `type_id: 18` objects (can be empty `{ "tixels": {} }`).
   - `HTModelDiamondShape` (`21`) requires `content_tixels` referencing a `type_id: 18` object.
3. **Line segment counts**: `segment_refs.length === segment_end_refs.length - 1` (at least 2 endpoints and 1 segment).

## Verified Quirks & Implementation Details

- **Swapped rect dash keys (`HTModelRectangularShape`)**:
  - `border_dash` is a **boolean** (enables dashing).
  - `border_dash_enabled` is the **`LineDash` object** `{ "p": uint, "u": uint, "o": int }` (painted, unpainted, phase offset).
  - On `HTModelLineShape`, the names are normal: `line_dash_enabled` is boolean and `line_dash` is `{ "p", "u", "o" }`.
- **Relative T-junctions (`HTModelLinePointIndexPosition`, `type_id: 24`)**:
  - If `line_pt_idx >= 0` (and `< 0x7fffffffffffffff`), Monodraw uses `min(line_pt_idx, pointCount - 1)`.
  - Set `line_pt_idx: -1` (or `9223372036854775807`) to activate `line_pt_rel` (`0.0..1.0`), so the T-junction dynamically tracks relative position along the line.
- **Colors (`HTTixelColor`)**:
  - `4294967296` (`0x100000000`) = Default/theme color.
  - `0` = Transparent.
  - Otherwise packed sRGB 8-bit ABGR: `(A << 24) | (B << 16) | (G << 8) | R` (e.g. opaque black = `4278190080`, opaque red `#FF0000` = `4278190335`).
- **FIGlet banners (`HTModelText`)**:
  - Set `letter_font_id` to an ID from `/Applications/Monodraw.app/Contents/Resources/figlet-fonts*/fonts.mflist` (e.g. `"com.helftone.monodraw.figlet-font.standard"`, `letter_font_name: "Standard"`).
- **Unfinished features in Monodraw 1.7.1**:
  - `HTModelTableShape` (`26`) / `HTModelTableCell` (`29`): cell keys use `str((row << 32) | col)`, but CLI rendering logs `TODO FIXME` and prints `row: 0, col: 0`.
  - `background_type` `5..10` (Stripes / Crosshatch): defined in the enum, but `-[HTPrimitiveShape currentBackgroundTixel]` only renders `1`–`4` (`None`, `Opaque`, `Character`, `Block`).

## Quick Enum Reference

- **`alphabet`**: `1` Unicode, `2` ASCII.
- **`shape_type`**: `1` Rectangle, `2` Line, `3` Triangle, `4` Text Field, `5` Surface, `6` Canvas, `8` Group, `9` Diamond, `10` Image, `11` Table, `12` Ellipse.
- **`rectangular_border`**: `1` None, `2` Transparent, `3` Opaque, `4` Single (Light), `5` Single (Heavy), `6` Double, `7` Dashed (Light), `8` Dashed (Heavy).
- **`background_type`**: `1` None, `2` Opaque (space), `3` Character (`background_tixel`), `4` Block (`█`/`@`), `5..10` Stripes/Crosshatch (unimplemented in renderer).
- **`shadow_intensity`**: `1` Low (`░`), `2` Medium (`▒`), `3` High (`▓`), `4` Full (`█`).
- **`line_type`**: `1` Step, `2` Automatic (L-bend), `3` Diagram (Z-bend/auto), `4` Manual, `5` Staggered (45° bevels).
- **`line_style`**: `1` Opaque (`╳`/`X`), `2` Transparent, `3` Single (Light), `4` Single (Heavy), `5` Double, `6` Dashed (Light), `7` Dashed (Heavy).
- **`head_notation`** (for ER `head_type` `14..19`): `1` Crow's Foot (Orthogonal), `2` Crow's Foot (Diagonal), `3` Crow's Foot (Hat).
- **`head_type`**:
  - `0` None, `1` Smart Filled Arrow (`▶◀▼▲`), `2` Smart Hollow Arrow (`▷◁▽△`)
  - `3` `■`, `4` `□`, `5` `▣`, `6` `◆`, `7` `◇`, `8` `◈`
  - `9` `●`, `10` `○`, `11` `◌`, `12` `◎`, `13` `◍`
  - `14` ER One, `15` ER Many, `16` ER One Only, `17` ER Zero or One, `18` ER One or Many, `19` ER Zero or Many
  - `20` `▲`, `21` `▼`, `22` `◀`, `23` `▶`, `24` `△`, `25` `▽`, `26` `◁`, `27` `▷`
- **`direction` (`HTModelLineSegment`)**: `1` Horizontal-Vertical, `2` Vertical-Horizontal.
- **`dirset`**: bitmask `1`=Up, `2`=Down, `4`=Left, `8`=Right.
- **`frame_corner`**: `1..9` (3×3 on-frame grid: `1`=TL, `2`=TC, `3`=TR, `4`=ML, `5`=Center, `6`=MR, `7`=BL, `8`=BC, `9`=BR).
- **`rect_position`**: `1..9` on-frame (same as `frame_corner`); `10..25` outside perimeter (key mid-sides: `12`=Top-Center outside, `15`=Left-Middle outside, `16`=Right-Middle outside, `19`=Bottom-Center outside).
- **`anchor_pos` / `dpos` (Diamond)**: `1` Center, `2` Top, `3` Top (Outside), `4` Bottom, `5` Bottom (Outside), `6` Left, `7` Left (Outside), `8` Right, `9` Right (Outside).
- **`triangle.type`**: `0` Up, `1` Down, `2` Left, `3` Right.
- **`HTModelText`**: `sweep` (`0` Horizontal, `1` Vertical); `movement` (`0` Down/Right, `1` Up/Left); `alignment` (`0` Left/Top, `1` Center, `2` Right/Bottom); `position` (`0` Top/Left, `1` Center, `2` Bottom/Right).
