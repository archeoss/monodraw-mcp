import { afterEach, describe, expect, test } from "bun:test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  opCreateDiagram,
  opInspectDiagram,
  opListDiagrams,
  opRenderDiagram,
  opUpdateDiagram,
} from "../src/core/operations.js";
import { parseDocument } from "../src/core/parser.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "monodraw-mcp-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("monodraw-mcp core & CLI oracle", () => {
  test("creates nested-container diagram with Cyrillic, parallel bidirectional arrows, T-junction, and labels", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "arch.monojson");

    const res = await opCreateDiagram({
      filePath: outPath,
      unicode: true,
      spec: {
        canvasName: "Architecture",
        direction: "TB",
        containers: [
          { id: "cluster", label: "K3S CLUSTER", paddingX: 2, paddingY: 1 },
          { id: "ns_app", label: "NAMESPACE: APP", parent: "cluster", paddingX: 2, paddingY: 1 },
        ],
        nodes: [
          { id: "client", text: "Пользователь\n(Browser)", kind: "box" },
          { id: "gw", text: "API Gateway", container: "ns_app", kind: "box" },
          { id: "svc", text: "Сервис\nОбработки", container: "ns_app", kind: "box" },
          { id: "audit", text: "Audit Tap", kind: "box", x: 48, y: 12 },
          { id: "ip_lbl", text: "10.0.0.10", kind: "label", near: "gw", nearSide: "right" },
        ],
        edges: [
          {
            id: "e_client_gw",
            from: "client",
            to: "gw",
            fromSide: "auto",
            toSide: "auto",
            startArrow: false,
            endArrow: true,
            bidirectional: "parallel",
            label: "HTTPS",
          },
          {
            id: "e_gw_svc",
            from: "gw",
            to: "svc",
            fromSide: "auto",
            toSide: "auto",
            startArrow: false,
            endArrow: true,
            bidirectional: "double-arrow",
            label: "gRPC",
          },
          {
            id: "e_tap",
            from: { line: "e_client_gw", at: 0.5 },
            to: "audit",
            fromSide: "auto",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    expect(res.written).toBe(true);
    expect(res.preview).toContain("K3S CLUSTER");
    expect(res.preview).toContain("NAMESPACE: APP");
    expect(res.preview).toContain("Пользователь");
    expect(res.preview).toContain("API Gateway");
    expect(res.preview).toContain("Сервис");
    expect(res.preview).toContain("Audit Tap");
    expect(res.preview).toContain("HTTPS");
    expect(res.preview).toContain("gRPC");
    expect(res.preview).toContain("10.0.0.10");

    // Inspect created file back
    const inspected = await opInspectDiagram({ filePath: outPath, includePreview: false });
    expect(inspected.format).toBe("monojson");
    expect(inspected.summary?.containers.length).toBe(2);
    expect(inspected.summary?.nodes.length).toBeGreaterThanOrEqual(5);
    expect(inspected.summary?.edges.length).toBe(4); // 2 parallel + 1 double-arrow + 1 tap
  });

  test("enforces overwrite guard, dryRun, and extension guard", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "guard.monojson");
    const badPath = path.join(dir, "secrets.env");

    const simpleSpec = {
      canvasName: "Canvas 1",
      direction: "LR" as const,
      containers: [],
      nodes: [
        { id: "a", text: "Alpha", kind: "box" as const },
        { id: "b", text: "Beta", kind: "box" as const },
      ],
      edges: [
        {
          from: "a",
          to: "b",
          fromSide: "auto" as const,
          toSide: "auto" as const,
          startArrow: false,
          endArrow: true,
          bidirectional: "none" as const,
        },
      ],
    };

    await expect(
      opCreateDiagram({ filePath: badPath, spec: simpleSpec })
    ).rejects.toThrow("Refused path");

    // Dry-run validates via CLI without creating file
    const dry = await opCreateDiagram({ filePath: outPath, spec: simpleSpec, dryRun: true });
    expect(dry.written).toBe(false);
    expect(dry.preview).toContain("Alpha");
    expect(dry.preview).toContain("Beta");
    await expect(access(outPath)).rejects.toThrow();

    // Real write succeeds
    await opCreateDiagram({ filePath: outPath, spec: simpleSpec });
    // Second write without overwrite fails
    await expect(
      opCreateDiagram({ filePath: outPath, spec: simpleSpec, overwrite: false })
    ).rejects.toThrow("Refused to overwrite");
    // overwrite=true succeeds
    const replaced = await opCreateDiagram({
      filePath: outPath,
      spec: simpleSpec,
      overwrite: true,
    });
    expect(replaced.written).toBe(true);
  });

  test("disambiguates duplicate names and preserves untouched coordinates, header metadata, & type_id 24 attachments", async () => {
    const dir = await makeTempDir();
    const copyPath = path.join(dir, "fixture-copy.monojson");

    // Create a self-contained diagram with duplicate names, explicit positions, and live type_id: 24 T-junctions
    await opCreateDiagram({
      filePath: copyPath,
      spec: {
        canvasName: "Fixture Topology",
        direction: "LR",
        containers: [],
        nodes: [
          { id: "core_host", name: "CORE HOST", text: "CORE HOST", kind: "box", x: 4, y: 2 },
          { id: "nic_a", name: "Interface\neth0", text: "Interface\neth0", kind: "box", x: 4, y: 10 },
          { id: "nic_b", name: "Interface\neth0", text: "Interface\neth0", kind: "box", x: 24, y: 10 },
          { id: "node_ip", name: "10.0.0.42", text: "10.0.0.42", kind: "box", x: 44, y: 10 },
          { id: "tap_a", name: "Tap A", text: "Tap A", kind: "box", x: 14, y: 20 },
          { id: "tap_b", name: "Tap B", text: "Tap B", kind: "box", x: 34, y: 20 },
        ],
        edges: [
          {
            id: "link_1",
            from: "nic_a",
            to: "nic_b",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
          {
            id: "link_2",
            from: "nic_b",
            to: "node_ip",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
          {
            id: "tap_edge_1",
            from: { line: "link_1", at: 0.5 },
            to: "tap_a",
            fromSide: "auto",
            toSide: "top",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
          {
            id: "tap_edge_2",
            from: { line: "link_2", at: 0.5 },
            to: "tap_b",
            fromSide: "auto",
            toSide: "top",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    // Attach an extra unrecognized metadata key on the header and verify
    // both it and all existing type_id: 24 LineAttachments survive round-trip verbatim.
    const raw = JSON.parse(await readFile(copyPath, "utf8")) as {
      header: { v: number; custom_meta?: string };
      object_list: Array<Record<string, unknown>>;
    };
    raw.header.custom_meta = "keep-me-verbatim";
    const t24Before = raw.object_list.filter((o) => o.type_id === 24);
    expect(t24Before.length).toBe(2);
    await writeFile(copyPath, JSON.stringify(raw, null, 2), "utf8");

    const before = parseDocument(JSON.parse(await readFile(copyPath, "utf8")));
    const hostBefore = before.rects.find((r) => r.name === "CORE HOST")!;
    expect(hostBefore).toBeDefined();

    // Ambiguous name "Interface\neth0" appears twice
    await expect(
      opUpdateDiagram({
        filePath: copyPath,
        patch: {
          relayout: false,
          updateNodes: [{ target: "Interface\neth0", text: "eth0-updated", autoResize: true }],
          updateEdges: [],
          addContainers: [],
          addNodes: [],
          addEdges: [],
          removeTargets: [],
        },
      })
    ).rejects.toThrow("Ambiguous shape target");

    // Conservative update on unique target preserves CORE HOST coordinates, header meta, and type_id 24
    const updated = await opUpdateDiagram({
      filePath: copyPath,
      patch: {
        relayout: false,
        updateNodes: [
          {
            target: "10.0.0.42",
            text: "10.0.0.42 (renamed)",
            autoResize: true,
          },
        ],
        updateEdges: [],
        addContainers: [],
        addNodes: [{ id: "metrics", text: "Prometheus\nExporter", kind: "box" }],
        addEdges: [],
        removeTargets: [],
      },
    });

    expect(updated.written).toBe(true);
    expect(updated.preview).toContain("10.0.0.42 (renamed)");
    expect(updated.preview).toContain("Prometheus");
    expect(updated.preview).toContain("CORE HOST");

    const afterRaw = JSON.parse(await readFile(copyPath, "utf8")) as {
      header: { v: number; custom_meta?: string };
      object_list: Array<Record<string, unknown>>;
    };
    expect(afterRaw.header.custom_meta).toBe("keep-me-verbatim");
    expect(afterRaw.object_list.filter((o) => o.type_id === 24)).toEqual(t24Before);

    const afterParsed = parseDocument(afterRaw);
    const hostAfter = afterParsed.rects.find((r) => r.name === "CORE HOST")!;
    expect(hostAfter.x).toBe(hostBefore.x);
    expect(hostAfter.y).toBe(hostBefore.y);
    expect(hostAfter.width).toBe(hostBefore.width);
    expect(hostAfter.height).toBe(hostBefore.height);
  });

  test("removes target and cleans up orphaned edges, plus supports list and render JSON", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "clean.monojson");

    await opCreateDiagram({
      filePath: outPath,
      spec: {
        canvasName: "Canvas 1",
        direction: "LR",
        containers: [],
        nodes: [
          { id: "a", text: "One", kind: "box" },
          { id: "b", text: "Two", kind: "box" },
          { id: "c", text: "Three", kind: "box" },
        ],
        edges: [
          {
            from: "a",
            to: "b",
            fromSide: "auto",
            toSide: "auto",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
          {
            from: "b",
            to: "c",
            fromSide: "auto",
            toSide: "auto",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    const patched = await opUpdateDiagram({
      filePath: outPath,
      patch: {
        relayout: false,
        updateNodes: [],
        updateEdges: [],
        addContainers: [],
        addNodes: [],
        addEdges: [],
        removeTargets: ["c"],
      },
    });
    expect(patched.preview).toContain("One");
    expect(patched.preview).toContain("Two");
    expect(patched.preview).not.toContain("Three");

    const renderedJson = await opRenderDiagram({ filePath: outPath, format: "json" });
    const parsedJson = JSON.parse(renderedJson.output) as { output: string };
    expect(parsedJson.output).toContain("One");

    const listed = await opListDiagrams({ directory: dir });
    expect(listed.files).toEqual([outPath]);
  });

  test("serializes concurrent create(overwrite=false) and concurrent updates without lost edits", async () => {
    const dir = await makeTempDir();
    const createPath = path.join(dir, "race-create.monojson");
    const spec = {
      canvasName: "Race",
      direction: "LR" as const,
      containers: [],
      nodes: [
        { id: "a", text: "Node A", kind: "box" as const },
        { id: "b", text: "Node B", kind: "box" as const },
      ],
      edges: [],
    };

    const createResults = await Promise.allSettled([
      opCreateDiagram({ filePath: createPath, spec, overwrite: false }),
      opCreateDiagram({ filePath: createPath, spec, overwrite: false }),
    ]);
    const fulfilled = createResults.filter((r) => r.status === "fulfilled");
    const rejected = createResults.filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toContain("Refused to overwrite");

    // Two concurrent updates to different nodes must BOTH persist
    const [u1, u2] = await Promise.all([
      opUpdateDiagram({
        filePath: createPath,
        patch: {
          relayout: false,
          updateNodes: [{ target: "a", text: "Node A Updated", autoResize: true }],
          updateEdges: [],
          addContainers: [],
          addNodes: [],
          addEdges: [],
          removeTargets: [],
        },
      }),
      opUpdateDiagram({
        filePath: createPath,
        patch: {
          relayout: false,
          updateNodes: [{ target: "b", text: "Node B Updated", autoResize: true }],
          updateEdges: [],
          addContainers: [],
          addNodes: [],
          addEdges: [],
          removeTargets: [],
        },
      }),
    ]);
    expect(u1.written).toBe(true);
    expect(u2.written).toBe(true);

    const rendered = await opRenderDiagram({ filePath: createPath });
    expect(rendered.output).toContain("Node A Updated");
    expect(rendered.output).toContain("Node B Updated");
  });

  test("relayout preserves nested containers, parallel pair, T-junction tap, and remaps updated IDs", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "relayout.monojson");

    await opCreateDiagram({
      filePath: outPath,
      spec: {
        canvasName: "Relayout",
        direction: "TB",
        containers: [
          { id: "outer", label: "OUTER", paddingX: 2, paddingY: 1 },
          { id: "inner", label: "INNER", parent: "outer", paddingX: 2, paddingY: 1 },
        ],
        nodes: [
          { id: "top", text: "Top", kind: "box" },
          { id: "mid", text: "Mid", container: "inner", kind: "box" },
          { id: "tap", text: "Tap", kind: "box", x: 45, y: 8 },
        ],
        edges: [
          {
            id: "main",
            from: "top",
            to: "mid",
            fromSide: "auto",
            toSide: "auto",
            startArrow: false,
            endArrow: true,
            bidirectional: "parallel",
          },
          {
            id: "branch",
            from: { line: "main", at: 0.5 },
            to: "tap",
            fromSide: "auto",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    const before = await opInspectDiagram({ filePath: outPath });
    expect(before.summary?.edges.length).toBe(3);

    const relaid = await opUpdateDiagram({
      filePath: outPath,
      patch: {
        relayout: true,
        direction: "TB",
        updateNodes: [{ target: "mid", text: "Mid Relabeled", autoResize: true }],
        updateEdges: [],
        addContainers: [],
        addNodes: [],
        addEdges: [],
        removeTargets: [],
      },
    });
    expect(relaid.changes.relayoutApplied).toBe(true);
    expect(relaid.preview).toContain("OUTER");
    expect(relaid.preview).toContain("INNER");
    expect(relaid.preview).toContain("Mid Relabeled");

    const after = await opInspectDiagram({ filePath: outPath });
    expect(after.summary?.containers.length).toBe(2);
    expect(after.summary?.edges.length).toBe(3);
    // Remapped updatedNode ID must exist in the post-relayout document
    const updatedId = relaid.changes.updatedNodes[0]!;
    expect(after.summary?.nodes.some((n) => n.objectId === updatedId)).toBe(true);
    // Outer container still encloses inner container
    const outerAfter = after.summary?.containers.find((c) => c.name === "OUTER");
    expect(outerAfter?.children).toContain("INNER");
  });

  test("moving a rect with a shared anchor clones the anchor without moving siblings, and addEdges rejects duplicate names", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "shared-anchor.monojson");

    await opCreateDiagram({
      filePath: outPath,
      spec: {
        canvasName: "Shared",
        direction: "LR",
        containers: [],
        nodes: [
          { id: "n1", name: "Dup", text: "First", kind: "box", x: 2, y: 2 },
          { id: "n2", name: "Dup", text: "Second", kind: "box", x: 20, y: 2 },
          { id: "n3", text: "Third", kind: "box", x: 40, y: 2 },
        ],
        edges: [],
      },
    });

    // Force n1 and n2 to share the same anchor point object (with origin offset on n2)
    const raw = JSON.parse(await readFile(outPath, "utf8")) as {
      header: { v: number };
      object_list: Array<Record<string, unknown>>;
    };
    const rects = raw.object_list.filter((o) => o.type_id === 20);
    const r1 = rects.find((o) => o.name === "Dup")!;
    const r2 = rects.find((o) => o.name === "Dup" && o.object_id !== r1.object_id)!;
    const sharedAnchorId = r1.frame_anchor_ref as string;
    const oldR2Anchor = r2.frame_anchor_ref as string;
    r2.frame_anchor_ref = sharedAnchorId;
    r2.origin = "18,0";
    r2.position_refs = (r2.position_refs as string[]).map((p) =>
      p === oldR2Anchor ? sharedAnchorId : p
    );
    await writeFile(outPath, JSON.stringify(raw, null, 2), "utf8");

    // addEdges with ambiguous name "Dup" must fail
    await expect(
      opUpdateDiagram({
        filePath: outPath,
        patch: {
          relayout: false,
          updateNodes: [],
          updateEdges: [],
          addContainers: [],
          addNodes: [],
          addEdges: [
            {
              from: "Dup",
              to: "n3",
              fromSide: "auto",
              toSide: "auto",
              startArrow: false,
              endArrow: true,
              bidirectional: "none",
            },
          ],
          removeTargets: [],
        },
      })
    ).rejects.toThrow("Ambiguous shape target");

    // Moving r1 by object_id must NOT move r2
    await opUpdateDiagram({
      filePath: outPath,
      patch: {
        relayout: false,
        updateNodes: [{ target: r1.object_id as string, x: 2, y: 12, autoResize: false }],
        updateEdges: [],
        addContainers: [],
        addNodes: [],
        addEdges: [],
        removeTargets: [],
      },
    });

    const parsedAfter = parseDocument(JSON.parse(await readFile(outPath, "utf8")));
    const r1After = parsedAfter.rects.find((r) => r.objectId === r1.object_id)!;
    const r2After = parsedAfter.rects.find((r) => r.objectId === r2.object_id)!;
    expect(r1After.y).toBe(12);
    expect(r2After.y).toBe(2);
    expect(r2After.x).toBe(20);
  });

  test("T-junction tap on waypoint-bent line emits live type_id 24 attachment on the bent polyline", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "bent-tap.monojson");

    const created = await opCreateDiagram({
      filePath: outPath,
      unicode: true,
      spec: {
        canvasName: "BentTap",
        direction: "LR",
        groups: [],
        containers: [],
        nodes: [
          { id: "a", text: "A", kind: "box", x: 2, y: 2 },
          { id: "b", text: "B", kind: "box", x: 30, y: 2 },
          { id: "c", text: "TapTarget", kind: "box", x: 14, y: 18 },
        ],
        edges: [
          {
            id: "bent",
            from: "a",
            to: "b",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
            waypoints: [{ x: 18, y: 12 }],
          },
          {
            id: "tap_edge",
            from: { line: "bent", at: 0.5 },
            to: "c",
            fromSide: "auto",
            toSide: "top",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    const raw = JSON.parse(await readFile(outPath, "utf8")) as {
      object_list: Array<Record<string, unknown>>;
    };
    const parsed = parseDocument(raw);
    const bentLine = parsed.lines.find((l) => l.name === "bent")!;
    const tapLine = parsed.lines.find((l) => l.name === "tap_edge")!;
    expect(tapLine.start.kind).toBe("line");
    if (tapLine.start.kind === "line") {
      expect(tapLine.start.lineId).toBe(bentLine.objectId);
      expect(tapLine.start.rel).toBe(0.5);
      expect(tapLine.start.pointIndex).toBe(-1);
    }
    const t24 = raw.object_list.filter((o) => o.type_id === 24);
    expect(t24.length).toBe(1);
    expect(created.preview).toContain("TapTarget");
    expect(created.preview).toMatch(/[┬┼┴├┤]/);
  });

  test("relayout remaps rect anchors on free-point lines, remaps updatedEdges without inflating addedEdges, and addEdges rejects same-patch duplicate names", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "relayout-edge-cases.monojson");

    await opCreateDiagram({
      filePath: outPath,
      spec: {
        canvasName: "EdgeCases",
        direction: "LR",
        containers: [],
        nodes: [
          { id: "a", name: "A", text: "Box A", kind: "box" },
          { id: "b", name: "B", text: "Box B", kind: "box" },
        ],
        edges: [
          {
            id: "ab",
            name: "EdgeAB",
            from: "a",
            to: "b",
            fromSide: "auto",
            toSide: "auto",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    // Inject a free-point line anchored to Box A's bottom anchor at one end and a distant free point at the other
    const raw = JSON.parse(await readFile(outPath, "utf8")) as {
      header: { v: number };
      object_list: Array<Record<string, unknown>>;
    };
    const docId = raw.object_list.find((o) => o.type_id === 0)!.object_id as string;
    const canvas = raw.object_list.find((o) => o.type_id === 1)!;
    const boxA = raw.object_list.find((o) => o.type_id === 20 && o.name === "A")!;
    const bottomAnchorId = (boxA.position_refs as string[])[4]!;
    const { newUuid } = await import("../src/schema/monojson.js");
    const freeTix = newUuid();
    const freePt = newUuid();
    const freeEnd1 = newUuid();
    const freeEnd2 = newUuid();
    const freeSeg = newUuid();
    const freeLineId = newUuid();
    raw.object_list.push(
      { doc_ref: docId, object_id: freeTix, type_id: 18 },
      { doc_ref: docId, object_id: freePt, point: "40,25", type_id: 11 },
      { doc_ref: docId, object_id: freeEnd1, position_ref: bottomAnchorId, type_id: 10 },
      { doc_ref: docId, object_id: freeEnd2, head_type: 1, position_ref: freePt, type_id: 10 },
      { doc_ref: docId, object_id: freeSeg, direction: 1, type_id: 9 },
      {
        doc_ref: docId,
        object_id: freeLineId,
        name: "FreeArrow",
        content_tixmap_ref: freeTix,
        position_refs: [freeEnd1, freeEnd2, freePt],
        segment_end_refs: [freeEnd1, freeEnd2],
        segment_refs: [freeSeg],
        type_id: 5,
      }
    );
    (canvas.subshape_refs as string[]).unshift(freeLineId);
    await writeFile(outPath, JSON.stringify(raw, null, 2), "utf8");

    // Same-patch duplicate name "A" introduced via addNodes must be rejected by addEdges
    await expect(
      opUpdateDiagram({
        filePath: outPath,
        patch: {
          relayout: false,
          updateNodes: [],
          updateEdges: [],
          addContainers: [],
          addNodes: [{ id: "a2", name: "A", text: "Box A2", kind: "box" }],
          addEdges: [
            {
              from: "A",
              to: "B",
              fromSide: "auto",
              toSide: "auto",
              startArrow: false,
              endArrow: true,
              bidirectional: "none",
            },
          ],
          removeTargets: [],
        },
      })
    ).rejects.toThrow("Ambiguous shape target");

    // Rename EdgeAB with relayout=true (adding 0 edges):
    // 1) updatedEdges must contain the NEW rebuilt edge ID (present in rebuilt doc)
    // 2) addedEdges must be empty
    // 3) FreeArrow's rect-side endpoint must point to Box A's NEW anchor (no dangling ref!)
    const relaid = await opUpdateDiagram({
      filePath: outPath,
      patch: {
        relayout: true,
        direction: "TB",
        updateNodes: [],
        updateEdges: [{ target: "EdgeAB", name: "EdgeABRenamed" }],
        addContainers: [],
        addNodes: [],
        addEdges: [],
        removeTargets: [],
      },
    });

    expect(relaid.changes.addedEdges).toEqual([]);
    expect(relaid.changes.updatedEdges.length).toBe(1);

    const afterParsed = parseDocument(JSON.parse(await readFile(outPath, "utf8")));
    const renamedLine = afterParsed.lines.find((l) => l.objectId === relaid.changes.updatedEdges[0]);
    expect(renamedLine?.name).toBe("EdgeABRenamed");

    const freeLine = afterParsed.lines.find((l) => l.name === "FreeArrow")!;
    expect(freeLine.start.kind).toBe("rect");
    if (freeLine.start.kind === "rect") {
      expect(freeLine.start.rectName).toBe("A");
    }
  });

  test("v2 shapes, borders, dashes, shadows, backgrounds, FIGlet banner, and native groups render and inspect cleanly", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "v2-shapes.monojson");

    const res = await opCreateDiagram({
      filePath: outPath,
      unicode: true,
      spec: {
        canvasName: "V2 Kitchen Sink",
        direction: "LR",
        groups: [
          { id: "g_flow", name: "Decision Flow", allowSubshapeSelection: true },
          { id: "g_nested", name: "Decorations", parent: "g_flow", allowSubshapeSelection: true },
        ],
        containers: [
          {
            id: "c_main",
            label: "DOUBLE BORDER ZONE",
            borderStyle: "double",
            shadow: { enabled: true, intensity: "low", offsetX: 1, offsetY: 1 },
            paddingX: 2,
            paddingY: 1,
          },
        ],
        nodes: [
          {
            id: "banner",
            text: "V2",
            kind: "banner",
            font: "small",
            x: 2,
            y: 16,
          },
          {
            id: "start",
            text: "Start",
            kind: "ellipse",
            container: "c_main",
            group: "g_flow",
            shadow: { enabled: true, intensity: "medium", offsetX: 1, offsetY: 1 },
          },
          {
            id: "check",
            text: "OK?",
            kind: "diamond",
            container: "c_main",
            group: "g_flow",
          },
          {
            id: "heavy_box",
            text: "Heavy Dash",
            kind: "box",
            container: "c_main",
            borderStyle: "single-heavy",
            dashed: true,
            borderDash: { painted: 2, unpainted: 1, offset: 0 },
            background: "char",
            backgroundChar: ".",
            shadow: { enabled: true, intensity: "high", offsetX: 1, offsetY: 1 },
          },
          {
            id: "tri",
            text: "",
            kind: "triangle",
            orientation: "right",
            length: 6,
            group: "g_nested",
            x: 78,
            y: 4,
          },
        ],
        edges: [
          {
            id: "e1",
            from: "start",
            to: "check",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            startHead: "hollow-circle",
            endHead: "hollow-arrow",
            lineStyle: "single-heavy",
            dashed: true,
            bidirectional: "none",
            group: "g_flow",
          },
          {
            id: "e2",
            from: "check",
            to: "heavy_box",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            endHead: "diamond",
            lineStyle: "double",
            bidirectional: "none",
            group: "g_flow",
          },
        ],
      },
    });

    expect(res.written).toBe(true);
    expect(res.groupIds?.g_flow).toBeDefined();
    expect(res.groupIds?.g_nested).toBeDefined();
    expect(res.preview).toContain("DOUBLE BORDER ZONE");
    expect(res.preview).toContain("Start");
    expect(res.preview).toContain("OK?");
    expect(res.preview).toContain("Heavy Dash");
    // Double border, heavy stroke, shadows, hollow circle, hollow arrow, filled diamond, ellipse & diamond glyphs
    expect(res.preview).toContain("╔");
    expect(res.preview).toContain("░");
    expect(res.preview).toContain("▓");
    expect(res.preview).toContain("○");
    expect(res.preview).toContain("▷");
    expect(res.preview).toContain("◆");
    expect(res.preview).toContain("═");
    expect(res.preview).toContain("╱");
    expect(res.preview).toContain("\\_/");

    const inspected = await opInspectDiagram({ filePath: outPath, includePreview: false });
    expect(inspected.summary?.groups?.length).toBe(2);
    expect(inspected.summary?.groups?.find((g) => g.name === "Decorations")?.parent).toBe(
      "Decision Flow"
    );
    expect(inspected.summary?.nodes.find((n) => n.name === "start")?.kind).toBe("ellipse");
    expect(inspected.summary?.nodes.find((n) => n.name === "check")?.kind).toBe("diamond");
    expect(inspected.summary?.nodes.find((n) => n.name === "tri")?.kind).toBe("triangle");
    expect(inspected.summary?.nodes.find((n) => n.name === "banner")?.kind).toBe("banner");
    expect(inspected.summary?.nodes.find((n) => n.name === "heavy_box")?.borderStyle).toBe(
      "single-heavy"
    );
    expect(inspected.summary?.nodes.find((n) => n.name === "heavy_box")?.dashed).toBe(true);
    expect(inspected.summary?.edges.find((e) => e.name === "e1")?.startHead).toBe("hollow-circle");
    expect(inspected.summary?.edges.find((e) => e.name === "e1")?.endHead).toBe("hollow-arrow");
    expect(inspected.summary?.edges.find((e) => e.name === "e1")?.dashed).toBe(true);
    expect(inspected.summary?.edges.find((e) => e.name === "e2")?.lineStyle).toBe("double");
  });

  test("v2 ER crow's-foot notation, rich heads, and staggered/diagram line types render via Monodraw CLI", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "er.monojson");

    const res = await opCreateDiagram({
      filePath: outPath,
      unicode: true,
      spec: {
        canvasName: "ER Schema",
        direction: "LR",
        groups: [],
        containers: [],
        nodes: [
          { id: "users", text: "Users", kind: "box", borderStyle: "double" },
          { id: "orders", text: "Orders", kind: "box", borderStyle: "single-heavy" },
          { id: "items", text: "OrderItems", kind: "box" },
        ],
        edges: [
          {
            id: "u_o",
            from: "users",
            to: "orders",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            startHead: "er-one-only",
            endHead: "er-zero-or-many",
            headNotation: "diagonal",
            lineType: "diagram",
            bidirectional: "none",
          },
          {
            id: "o_i",
            from: "orders",
            to: "items",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            startHead: "er-one",
            endHead: "er-one-or-many",
            headNotation: "orthogonal",
            lineType: "staggered",
            bidirectional: "none",
          },
        ],
      },
    });

    expect(res.written).toBe(true);
    expect(res.preview).toContain("Users");
    expect(res.preview).toContain("Orders");
    expect(res.preview).toContain("OrderItems");
    expect(res.preview).toContain("○");

    const inspected = await opInspectDiagram({ filePath: outPath });
    const uo = inspected.summary?.edges.find((e) => e.name === "u_o");
    expect(uo?.startHead).toBe("er-one-only");
    expect(uo?.endHead).toBe("er-zero-or-many");
    expect(uo?.headNotation).toBe("diagonal");
    expect(uo?.lineType).toBe("diagram");
  });

  test("v2 conservative patch, live T-junction on existing line, group add/remove, relayout preservation, and .monopic v5 inspection", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "v2-patch.monojson");

    await opCreateDiagram({
      filePath: outPath,
      unicode: true,
      spec: {
        canvasName: "PatchV2",
        direction: "LR",
        groups: [],
        containers: [],
        nodes: [
          { id: "a", name: "Start", text: "Start", kind: "ellipse", x: 2, y: 2 },
          { id: "b", name: "Decide", text: "Go?", kind: "diamond", x: 34, y: 1 },
        ],
        edges: [
          {
            id: "ab",
            name: "MainLine",
            from: "a",
            to: "b",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            bidirectional: "none",
          },
        ],
      },
    });

    // Conservative patch: style existing shapes & line, add a shadowed box + group + live T-junction tapping MainLine
    const patched = await opUpdateDiagram({
      filePath: outPath,
      unicode: true,
      patch: {
        relayout: false,
        updateNodes: [
          {
            target: "Start",
            text: "Begin Here",
            shadow: { enabled: true, intensity: "low", offsetX: 1, offsetY: 1 },
            autoResize: true,
          },
          {
            target: "Decide",
            text: "Proceed?",
            autoResize: true,
          },
        ],
        updateEdges: [
          {
            target: "MainLine",
            lineStyle: "single-heavy",
            dashed: true,
            endHead: "hollow-arrow",
          },
        ],
        addGroups: [
          { id: "g_extra", name: "ExtraGroup", allowSubshapeSelection: true, members: ["tap_box"] },
        ],
        addContainers: [],
        addNodes: [
          {
            id: "tap_box",
            name: "TapBox",
            text: "Side Tap",
            kind: "box",
            borderStyle: "double",
            x: 16,
            y: 16,
          },
        ],
        addEdges: [
          {
            id: "tap_e",
            name: "TapEdge",
            from: { line: "MainLine", at: 0.5 },
            to: "tap_box",
            fromSide: "auto",
            toSide: "top",
            startArrow: false,
            endArrow: true,
            endHead: "circle",
            bidirectional: "none",
          },
        ],
        removeTargets: [],
      },
    });

    expect(patched.written).toBe(true);
    expect(patched.changes.addedGroups?.g_extra).toBeDefined();
    expect(patched.preview).toContain("Begin Here");
    expect(patched.preview).toContain("Proceed?");
    expect(patched.preview).toContain("Side Tap");
    expect(patched.preview).toContain("╔");
    expect(patched.preview).toContain("▷");
    expect(patched.preview).toContain("●");

    // Verify .monopic v5 semantic inspection (9-byte header + gzipped .monojson)
    const monopicPath = path.join(dir, "v2-patch.monopic");
    const monojsonBytes = await readFile(outPath);
    const monopicMagic = Buffer.from([0xff, 0x4d, 0x4f, 0x4e, 0x4f, 0x50, 0x49, 0x43, 0x01]);
    await writeFile(monopicPath, Buffer.concat([monopicMagic, gzipSync(monojsonBytes)]));
    const monopicInspect = await opInspectDiagram({
      filePath: monopicPath,
      includePreview: true,
      unicode: true,
    });
    expect(monopicInspect.format).toBe("monopic");
    expect(monopicInspect.summary?.nodes.length).toBe(3);
    expect(monopicInspect.summary?.groups?.length).toBe(1);
    expect(monopicInspect.preview).toContain("Begin Here");

    // Run relayout=true and verify v2 shapes, styles, live T-junction, and group survive
    const relaid = await opUpdateDiagram({
      filePath: outPath,
      unicode: true,
      patch: {
        relayout: true,
        direction: "TB",
        updateNodes: [],
        updateEdges: [],
        addGroups: [],
        addContainers: [],
        addNodes: [],
        addEdges: [],
        removeTargets: [],
      },
    });
    expect(relaid.changes.relayoutApplied).toBe(true);
    expect(relaid.preview).toContain("Begin Here");
    expect(relaid.preview).toContain("Proceed?");
    expect(relaid.preview).toContain("Side Tap");
    const afterRelayout = await opInspectDiagram({ filePath: outPath });
    expect(afterRelayout.summary?.groups?.length).toBe(1);
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Start")?.kind).toBe("ellipse");
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Decide")?.kind).toBe("diamond");
    expect(afterRelayout.summary?.edges.find((e) => e.name === "MainLine")?.endHead).toBe(
      "hollow-arrow"
    );
    expect(afterRelayout.summary?.edges.find((e) => e.name === "TapEdge")?.from).toMatch(/^line:/);

    // Removing the group cleans up TapBox AND orphaned TapEdge
    const afterDel = await opUpdateDiagram({
      filePath: outPath,
      unicode: true,
      patch: {
        relayout: false,
        updateNodes: [],
        updateEdges: [],
        addGroups: [],
        addContainers: [],
        addNodes: [],
        addEdges: [],
        removeTargets: ["ExtraGroup"],
      },
    });
    expect(afterDel.preview).not.toContain("Side Tap");
    const afterDelInspect = await opInspectDiagram({ filePath: outPath });
    expect(afterDelInspect.summary?.groups).toBeUndefined();
    expect(afterDelInspect.summary?.edges.length).toBe(1);
  });

  test("regression H1/M1/M2: addGroups child-before-parent, existing group references, and origin compensation on reparent", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "groups-regression.monojson");

    await opCreateDiagram({
      filePath: outPath,
      spec: {
        canvasName: "GroupsReg",
        direction: "LR",
        groups: [
          { id: "g_parent", name: "Parent", members: ["g_child"] },
          { id: "g_child", name: "Child", members: ["a"] },
        ],
        nodes: [
          { id: "a", name: "BoxA", text: "Alpha", x: 10, y: 10 },
          { id: "b", name: "BoxB", text: "Beta", x: 30, y: 10 },
        ],
      },
    });

    // Verify group.members nesting on create (M2)
    const initInspect = await opInspectDiagram({ filePath: outPath });
    expect(initInspect.summary?.groups?.find((g) => g.name === "Child")?.parent).toBe("Parent");

    // Set a non-zero origin on Child group (10, 5) so BoxA's absolute position becomes (20, 15)
    const raw = JSON.parse(await readFile(outPath, "utf8")) as {
      header: { v: number };
      object_list: Array<Record<string, unknown>>;
    };
    const childGroup = raw.object_list.find((o) => o.type_id === 3 && o.name === "Child")!;
    childGroup.origin = "10,5";
    await writeFile(outPath, JSON.stringify(raw, null, 2), "utf8");

    const beforeReparent = parseDocument(JSON.parse(await readFile(outPath, "utf8")));
    const boxABefore = beforeReparent.rects.find((r) => r.name === "BoxA")!;
    expect(boxABefore.x).toBe(20);
    expect(boxABefore.y).toBe(15);

    // H1: addGroups with child listed BEFORE parent + M1: reparent BoxA out of origin-offset Child + M2: addNodes into existing Parent group
    const patched = await opUpdateDiagram({
      filePath: outPath,
      patch: {
        addGroups: [
          { id: "new_child", name: "NewChild", parent: "new_parent", members: ["BoxA"] },
          { id: "new_parent", name: "NewParent", parent: "Parent" },
        ],
        addNodes: [{ id: "c", name: "BoxC", text: "Gamma", group: "Parent", x: 50, y: 10 }],
      },
    });
    expect(patched.preview).toContain("Alpha");
    expect(patched.preview).toContain("Beta");
    expect(patched.preview).toContain("Gamma");

    const afterReparent = parseDocument(JSON.parse(await readFile(outPath, "utf8")));
    const boxAAfter = afterReparent.rects.find((r) => r.name === "BoxA")!;
    // Absolute position preserved despite moving out of origin="10,5" group (M1)
    expect(boxAAfter.x).toBe(20);
    expect(boxAAfter.y).toBe(15);
    // NewChild is nested under NewParent which is nested under existing Parent (H1 + M2)
    const newChild = afterReparent.groups.find((g) => g.name === "NewChild")!;
    const newParent = afterReparent.groups.find((g) => g.name === "NewParent")!;
    const origParent = afterReparent.groups.find((g) => g.name === "Parent")!;
    expect(newChild.parentGroupId).toBe(newParent.objectId);
    expect(newParent.parentGroupId).toBe(origParent.objectId);
    // BoxC placed inside existing Parent group (M2)
    expect(afterReparent.rects.find((r) => r.name === "BoxC")?.groupId).toBe(origParent.objectId);
  });

  test("regression H2/H3/M3/M4/M5: relayout with free tapper + IMAGE + unrelated free line, native ellipse text, and tapper removal cleanup", async () => {
    const dir = await makeTempDir();
    const outPath = path.join(dir, "relayout-v2-reg.monojson");

    await opCreateDiagram({
      filePath: outPath,
      unicode: true,
      spec: {
        canvasName: "RegV2",
        direction: "LR",
        nodes: [
          { id: "a", name: "NodeA", text: "Node A", x: 2, y: 2 },
          { id: "b", name: "NodeB", text: "Node B", x: 32, y: 14 },
          { id: "el", name: "Oval", text: "", kind: "ellipse", x: 2, y: 18 },
        ],
        edges: [
          { id: "main", name: "Main", from: "a", to: "b" },
          { id: "tap_del", name: "TapToDelete", from: { line: "main", at: 0.4 }, to: "el" },
        ],
      },
    });

    // Inject:
    // 1) Native Monodraw ellipse text on Oval (M4)
    // 2) An IMAGE object (type_id: 25) on the canvas (H3)
    // 3) A free-point tapper line tapping Main (H2)
    // 4) An unrelated free line inside Main's bounding box but far from Main's polyline (M3)
    const { newUuid } = await import("../src/schema/monojson.js");
    const raw = JSON.parse(await readFile(outPath, "utf8")) as {
      header: { v: number };
      object_list: Array<Record<string, unknown>>;
    };
    const docObj = raw.object_list.find((o) => o.type_id === 0)!;
    const docId = docObj.object_id as string;
    docObj.custom_doc_flag = "preserve-me";
    const canvasObj = raw.object_list.find((o) => o.type_id === 1)!;
    const mainLine = raw.object_list.find((o) => o.type_id === 5 && o.name === "Main")!;
    const ovalObj = raw.object_list.find((o) => o.type_id === 28 && o.name === "Oval")!;
    const ovalNativeText = raw.object_list.find((o) => o.object_id === ovalObj.model_text_ref)!;
    ovalNativeText.enabled = true;
    ovalNativeText.text = "NativeHello";

    const imgId = newUuid();
    const freeTapAttId = newUuid();
    const freeTapPtId = newUuid();
    const freeTapE1 = newUuid();
    const freeTapE2 = newUuid();
    const freeTapSeg = newUuid();
    const freeTapTix = newUuid();
    const freeTapLineId = newUuid();

    const freeP1 = newUuid();
    const freeP2 = newUuid();
    const freeE1 = newUuid();
    const freeE2 = newUuid();
    const freeSeg = newUuid();
    const freeTix = newUuid();
    const freeLineId = newUuid();

    (mainLine.position_refs as string[]).push(freeTapAttId);
    raw.object_list.push(
      {
        doc_ref: docId,
        object_id: imgId,
        type_id: 25,
        shape_type: 10,
        name: "BackdropImg",
        origin: "0,0",
        img_data: "iVBORw0KGgo=",
        img_bounds: "0,0,10,10",
        img_opacity: 0.5,
        position_refs: [],
        subshape_refs: [],
      },
      {
        doc_ref: docId,
        object_id: freeTapAttId,
        type_id: 24,
        line_pt_idx: -1,
        line_pt_rel: 0.7,
      },
      { doc_ref: docId, object_id: freeTapPtId, type_id: 11, point: "55,20" },
      { doc_ref: docId, object_id: freeTapE1, type_id: 10, position_ref: freeTapAttId },
      { doc_ref: docId, object_id: freeTapE2, type_id: 10, position_ref: freeTapPtId, head_type: 1 },
      { doc_ref: docId, object_id: freeTapSeg, type_id: 9, direction: 1 },
      { doc_ref: docId, object_id: freeTapTix, type_id: 18 },
      {
        doc_ref: docId,
        object_id: freeTapLineId,
        type_id: 5,
        name: "FreeTapper",
        content_tixmap_ref: freeTapTix,
        position_refs: [freeTapPtId, freeTapE1, freeTapE2],
        segment_end_refs: [freeTapE1, freeTapE2],
        segment_refs: [freeTapSeg],
      },
      { doc_ref: docId, object_id: freeP1, type_id: 11, point: "28,4" },
      { doc_ref: docId, object_id: freeP2, type_id: 11, point: "28,9" },
      { doc_ref: docId, object_id: freeE1, type_id: 10, position_ref: freeP1 },
      { doc_ref: docId, object_id: freeE2, type_id: 10, position_ref: freeP2, head_type: 1 },
      { doc_ref: docId, object_id: freeSeg, type_id: 9, direction: 1 },
      { doc_ref: docId, object_id: freeTix, type_id: 18 },
      {
        doc_ref: docId,
        object_id: freeLineId,
        type_id: 5,
        name: "UnrelatedFree",
        content_tixmap_ref: freeTix,
        position_refs: [freeP1, freeP2, freeE1, freeE2],
        segment_end_refs: [freeE1, freeE2],
        segment_refs: [freeSeg],
      }
    );
    (canvasObj.subshape_refs as string[]).push(imgId);
    (canvasObj.subshape_refs as string[]).unshift(freeTapLineId, freeLineId);
    await writeFile(outPath, JSON.stringify(raw, null, 2), "utf8");

    // Step 1: Conservative patch testing M4 (update native ellipse text without duplication) & M5 (remove tapper cleans stale type_id: 24)
    const step1 = await opUpdateDiagram({
      filePath: outPath,
      unicode: true,
      patch: {
        updateNodes: [{ target: "Oval", text: "CleanWorld" }],
        removeTargets: ["TapToDelete"],
      },
    });
    expect(step1.preview).toContain("CleanWorld");
    expect(step1.preview).not.toContain("NativeHello");
    const afterStep1Raw = JSON.parse(await readFile(outPath, "utf8")) as {
      object_list: Array<Record<string, unknown>>;
    };
    // Only FreeTapper's type_id:24 should remain; TapToDelete's attachment must be gone (M5)
    const remainingT24 = afterStep1Raw.object_list.filter((o) => o.type_id === 24);
    expect(remainingT24.length).toBe(1);
    expect(remainingT24[0]!.object_id).toBe(freeTapAttId);
    // Native text on Oval must be disabled & cleared (M4)
    const ovalAfter1 = afterStep1Raw.object_list.find((o) => o.type_id === 28 && o.name === "Oval")!;
    const ovalNativeAfter1 = afterStep1Raw.object_list.find(
      (o) => o.object_id === ovalAfter1.model_text_ref
    )!;
    expect(ovalNativeAfter1.enabled).toBe(false);
    expect(ovalNativeAfter1.text).toBe("");

    // Step 2: Relayout testing H2 (FreeTapper remapped to new Main's fresh type_id:24, no dangling refs),
    // H3 (IMAGE preserved with updated doc_ref and in canvas.subshape_refs), and M3 (UnrelatedFree stays point->point)
    const step2 = await opUpdateDiagram({
      filePath: outPath,
      unicode: true,
      patch: { relayout: true, direction: "TB" },
    });
    expect(step2.written).toBe(true);
    const afterRelayoutRaw = JSON.parse(await readFile(outPath, "utf8")) as {
      object_list: Array<Record<string, unknown>>;
    };
    const objIds = new Set(afterRelayoutRaw.object_list.map((o) => o.object_id as string));
    const newDoc = afterRelayoutRaw.object_list.find((o) => o.type_id === 0)!;
    const newCanvas = afterRelayoutRaw.object_list.find((o) => o.type_id === 1)!;
    expect(newDoc.custom_doc_flag).toBe("preserve-me");

    // H3: IMAGE object preserved with new doc_ref and still referenced in canvas.subshape_refs
    const keptImg = afterRelayoutRaw.object_list.find((o) => o.type_id === 25)!;
    expect(keptImg).toBeDefined();
    expect(keptImg.doc_ref).toBe(newDoc.object_id);
    expect(newCanvas.subshape_refs as string[]).toContain(keptImg.object_id);

    // H2: Zero dangling position_refs on any LINE_END
    for (const o of afterRelayoutRaw.object_list) {
      if (o.type_id === 10) {
        expect(objIds.has(o.position_ref as string)).toBe(true);
      }
    }
    const parsedRelayout = parseDocument(afterRelayoutRaw);
    const rebuiltMain = parsedRelayout.lines.find((l) => l.name === "Main")!;
    const rebuiltFreeTapper = parsedRelayout.lines.find((l) => l.name === "FreeTapper")!;
    expect(rebuiltFreeTapper.start.kind).toBe("line");
    if (rebuiltFreeTapper.start.kind === "line") {
      expect(rebuiltFreeTapper.start.lineId).toBe(rebuiltMain.objectId);
    }

    // M3: UnrelatedFree must NOT have been welded onto Main
    const rebuiltUnrelated = parsedRelayout.lines.find((l) => l.name === "UnrelatedFree")!;
    expect(rebuiltUnrelated.start.kind).toBe("point");
    expect(rebuiltUnrelated.end.kind).toBe("point");
  });

  test("v2.1 hex colors, custom border/head glyphs, and native .monopic create/inspect/update/relayout round-trip", async () => {
    const dir = await makeTempDir();
    const monopicPath = path.join(dir, "styled.monopic");

    const created = await opCreateDiagram({
      filePath: monopicPath,
      unicode: true,
      spec: {
        canvasName: "V2.1 Styled Monopic",
        direction: "LR",
        groups: [],
        containers: [
          {
            id: "zone",
            label: "COLORED ZONE",
            borderColor: "#3366ff",
            backgroundColor: "#11223380",
            textColor: "#ffffff",
            borderChars: { tl: "╭", tr: "╮", bl: "╰", br: "╯", top: "─", bottom: "─", left: "│", right: "│" },
            shadow: { enabled: true, intensity: "low", offsetX: 1, offsetY: 1, color: "#222222" },
            paddingX: 2,
            paddingY: 1,
          },
        ],
        nodes: [
          {
            id: "box1",
            name: "Alpha",
            text: "Alpha",
            kind: "box",
            container: "zone",
            borderColor: "#00cc88",
            textColor: "#f0f",
            borderChars: { tl: "*", tr: "*", bl: "*", br: "*", top: "=", bottom: "=", left: "|", right: "|" },
          },
          {
            id: "dec1",
            name: "Check",
            text: "OK?",
            kind: "diamond",
            container: "zone",
            borderColor: "#ffaa00",
            textColor: "#111111",
            borderChars: { top: "^", bottom: "v", left: "<", right: ">", ul: "/", ur: "\\", ll: "\\", lr: "/" },
          },
          {
            id: "oval1",
            name: "Done",
            text: "Done",
            kind: "ellipse",
            container: "zone",
            borderChar: "o",
            borderColor: "#cc3344",
            backgroundColor: "transparent",
          },
          {
            id: "tri1",
            name: "Badge",
            text: "",
            kind: "triangle",
            orientation: "right",
            length: 6,
            color: "#8844ff",
            x: 72,
            y: 4,
          },
        ],
        edges: [
          {
            id: "e_ab",
            name: "AlphaToCheck",
            from: "box1",
            to: "dec1",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            color: "#ff5500",
            startHeadChar: "@",
            endHeadChar: "»",
            bidirectional: "none",
          },
          {
            id: "e_bc",
            name: "CheckToDone",
            from: "dec1",
            to: "oval1",
            fromSide: "right",
            toSide: "left",
            startArrow: false,
            endArrow: true,
            color: "#00aa99",
            bidirectional: "none",
          },
        ],
      },
    });

    expect(created.written).toBe(true);
    // Custom glyphs rendered directly by /usr/local/bin/monodraw from the compressed .monopic file
    expect(created.preview).toContain("╭");
    expect(created.preview).toContain("╯");
    expect(created.preview).toContain("*=====");
    expect(created.preview).toContain("oooo");
    expect(created.preview).toContain("@");
    expect(created.preview).toContain("»");

    // Inspect .monopic and verify full color + custom glyph metadata round-trip
    const inspected = await opInspectDiagram({ filePath: monopicPath, includePreview: true, unicode: true });
    expect(inspected.format).toBe("monopic");
    expect(inspected.summary?.containers[0]?.borderColor).toBe("#3366ff");
    expect(inspected.summary?.containers[0]?.backgroundColor).toBe("#11223380");
    expect(inspected.summary?.containers[0]?.textColor).toBe("#ffffff");
    expect(inspected.summary?.containers[0]?.shadow?.color).toBe("#222222");
    expect(inspected.summary?.containers[0]?.borderChars?.tl).toBe("╭");

    const alphaSum = inspected.summary?.nodes.find((n) => n.name === "Alpha");
    expect(alphaSum?.borderColor).toBe("#00cc88");
    expect(alphaSum?.textColor).toBe("#ff00ff");
    expect(alphaSum?.borderChars?.top).toBe("=");

    const checkSum = inspected.summary?.nodes.find((n) => n.name === "Check");
    expect(checkSum?.borderColor).toBe("#ffaa00");
    expect(checkSum?.borderChars?.top).toBe("^");

    const doneSum = inspected.summary?.nodes.find((n) => n.name === "Done");
    expect(doneSum?.borderChar).toBe("o");
    expect(doneSum?.backgroundColor).toBe("transparent");

    const badgeSum = inspected.summary?.nodes.find((n) => n.name === "Badge");
    expect(badgeSum?.color).toBe("#8844ff");

    const edgeSum = inspected.summary?.edges.find((e) => e.name === "AlphaToCheck");
    expect(edgeSum?.color).toBe("#ff5500");
    expect(edgeSum?.startHeadChar).toBe("@");
    expect(edgeSum?.endHeadChar).toBe("»");
    expect(edgeSum?.startHead).toBe("arrow"); // auto-enabled because startHeadChar was provided

    // Patch .monopic directly (update colors & glyphs, clear startHeadChar, then relayout)
    const patched = await opUpdateDiagram({
      filePath: monopicPath,
      unicode: true,
      patch: {
        relayout: false,
        updateNodes: [
          { target: "Alpha", borderColor: "#123456", textColor: "default", borderChars: { top: "~" } },
          { target: "Done", borderChar: "#" },
          { target: "Badge", color: "#00ff00" },
        ],
        updateEdges: [
          { target: "AlphaToCheck", color: "#abcdef", startHeadChar: "", endHeadChar: ">" },
        ],
      },
    });
    expect(patched.written).toBe(true);
    expect(patched.preview).toContain("*~~~~~");
    expect(patched.preview).toContain("####");
    expect(patched.preview).not.toContain("@");

    const relaid = await opUpdateDiagram({
      filePath: monopicPath,
      unicode: true,
      patch: { relayout: true, direction: "TB" },
    });
    expect(relaid.written).toBe(true);
    expect(relaid.changes.relayoutApplied).toBe(true);

    const afterRelayout = await opInspectDiagram({ filePath: monopicPath });
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Alpha")?.borderColor).toBe("#123456");
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Alpha")?.textColor).toBeUndefined();
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Alpha")?.borderChars?.top).toBe("~");
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Done")?.borderChar).toBe("#");
    expect(afterRelayout.summary?.nodes.find((n) => n.name === "Badge")?.color).toBe("#00ff00");
    expect(afterRelayout.summary?.edges.find((e) => e.name === "AlphaToCheck")?.color).toBe("#abcdef");
    expect(afterRelayout.summary?.edges.find((e) => e.name === "AlphaToCheck")?.startHeadChar).toBeUndefined();
    expect(afterRelayout.summary?.edges.find((e) => e.name === "AlphaToCheck")?.endHeadChar).toBe(">");
  });

  test("v2.2 sectioned ER/UML entity boxes, mixed auto-layout (spacing/align/container auto-wrap), and layout lint warnings", async () => {
    const dir = await makeTempDir();
    const erPath = path.join(dir, "er-sections.monojson");

    // 1. Sectioned ER entity boxes with crow's-foot notation + custom spacing/align + pinned banner in LR mode
    const created = await opCreateDiagram({
      filePath: erPath,
      unicode: true,
      spec: {
        canvasName: "ER Entities",
        direction: "LR",
        spacingX: 10,
        spacingY: 3,
        align: "center",
        groups: [],
        containers: [],
        nodes: [
          {
            id: "users",
            name: "Users",
            kind: "box",
            borderStyle: "double",
            sections: [["Users"], ["PK id: uuid", "   email: text", "   role: text"]],
          },
          {
            id: "orders",
            name: "Orders",
            text: "Orders",
            kind: "box",
            sections: [
              ["PK id: uuid", "FK user_id: uuid"],
              ["+ total(): Money"],
            ],
          },
        ],
        edges: [
          {
            id: "e_uo",
            from: "users",
            to: "orders",
            fromSide: "right",
            toSide: "left",
            startHead: "er-one-only",
            endHead: "er-zero-or-many",
            headNotation: "diagonal",
            bidirectional: "none",
          },
        ],
      },
    });

    expect(created.written).toBe(true);
    expect(created.warnings).toBeUndefined();
    expect(created.preview).toContain("Users");
    expect(created.preview).toContain("═══");
    expect(created.preview).toContain("PK id: uuid");
    expect(created.preview).toContain("Orders");
    expect(created.preview).toContain("───");
    expect(created.preview).toContain("+ total(): Money");

    // Update sections via patch + relayout preserves exact width & zero warnings
    const updated = await opUpdateDiagram({
      filePath: erPath,
      unicode: true,
      patch: {
        relayout: true,
        direction: "LR",
        spacingX: 8,
        updateNodes: [
          {
            target: "Users",
            sections: [["Users"], ["PK id: uuid", "   email: text", "   active: bool"]],
          },
        ],
      },
    });
    expect(updated.written).toBe(true);
    expect(updated.warnings).toBeUndefined();
    expect(updated.preview).toContain("active: bool");

    // 2. Container auto-wrapping explicitly-positioned children (no overlap, no warnings)
    const wrapPath = path.join(dir, "container-wrap.monojson");
    const wrapped = await opCreateDiagram({
      filePath: wrapPath,
      unicode: true,
      spec: {
        canvasName: "Wrap Explicit",
        direction: "LR",
        groups: [],
        containers: [{ id: "c_wrap", label: "WRAPPED ZONE", paddingX: 2, paddingY: 1 }],
        nodes: [
          { id: "n1", text: "First", container: "c_wrap", x: 10, y: 8 },
          { id: "n2", text: "Second", container: "c_wrap", x: 28, y: 8 },
        ],
        edges: [{ from: "n1", to: "n2", fromSide: "right", toSide: "left", bidirectional: "none" }],
      },
    });
    expect(wrapped.written).toBe(true);
    expect(wrapped.warnings).toBeUndefined();
    const wrapSummary = (await opInspectDiagram({ filePath: wrapPath })).summary!;
    const cWrap = wrapSummary.containers[0]!;
    const n1 = wrapSummary.nodes.find((n) => n.name === "n1")!;
    const n2 = wrapSummary.nodes.find((n) => n.name === "n2")!;
    expect(cWrap.x).toBeLessThanOrEqual(n1.x - 3);
    expect(cWrap.y).toBeLessThanOrEqual(n1.y - 4);
    expect(cWrap.x + cWrap.width).toBeGreaterThanOrEqual(n2.x + n2.width + 3);
    expect(cWrap.y + cWrap.height).toBeGreaterThanOrEqual(n2.y + n2.height + 2);

    // 3. Layout lint detects overlapping boxes and clipped text
    const badPath = path.join(dir, "lint-bad.monojson");
    const bad = await opCreateDiagram({
      filePath: badPath,
      dryRun: true,
      spec: {
        canvasName: "Lint Test",
        direction: "LR",
        groups: [],
        containers: [],
        nodes: [
          { id: "a", name: "BoxA", text: "Overlap A", x: 5, y: 5, width: 15, height: 3 },
          { id: "b", name: "BoxB", text: "Overlap B", x: 10, y: 5, width: 15, height: 3 },
          { id: "c", name: "Tiny", text: "WayTooLongForBox", x: 35, y: 5, width: 6, height: 3 },
        ],
        edges: [],
      },
    });
    expect(bad.warnings?.some((w) => w.code === "overlap")).toBe(true);
    expect(bad.warnings?.some((w) => w.code === "clipped_text")).toBe(true);
  });

  test("v2.3 skip-edge auto-detour, waypoint-aware label placement, asciiHeads, node.label alias, and text_obscured / non_ascii lint", async () => {
    const dir = await makeTempDir();
    const smPath = path.join(dir, "state-machine.monojson");

    // 1. State machine with skip-edge + asciiHeads + node.label alias -> pure 7-bit ASCII, zero warnings, clean detour
    const sm = await opCreateDiagram({
      filePath: smPath,
      unicode: false,
      spec: {
        canvasName: "State Machine",
        direction: "TB",
        asciiHeads: true,
        groups: [],
        containers: [],
        nodes: [
          { id: "accepted", label: "accepted" },
          { id: "generated", text: "generated" },
          { id: "ready", text: "ready" },
          { id: "cancelling", text: "cancelling" },
        ],
        edges: [
          { from: "accepted", to: "generated" },
          { from: "generated", to: "ready" },
          { from: "ready", to: "cancelling" },
          { from: "accepted", to: "cancelling", label: "cancel" },
        ],
      },
    });

    expect(sm.written).toBe(true);
    expect(sm.warnings).toBeUndefined();
    expect(sm.preview).toContain("accepted");
    expect(sm.preview).toContain("generated");
    expect(sm.preview).toContain("ready");
    expect(sm.preview).toContain("cancelling");
    expect(sm.preview).toContain("cancel");
    expect(sm.preview).toContain("v");
    expect(sm.preview).toContain("<");
    // Pure 7-bit ASCII check
    for (const ch of sm.preview) {
      expect(ch.codePointAt(0)!).toBeLessThanOrEqual(0x7f);
    }

    // 2. Patch using `label` alias on updateNodes
    const renamed = await opUpdateDiagram({
      filePath: smPath,
      unicode: false,
      patch: {
        updateNodes: [{ target: "accepted", label: "queued" }],
      },
    });
    expect(renamed.written).toBe(true);
    expect(renamed.warnings).toBeUndefined();
    expect(renamed.preview).toContain("queued");

    // 3. Deliberate edge routed straight through node text triggers exact `text_obscured` lint warning
    const obscuredPath = path.join(dir, "obscured.monojson");
    const obscured = await opCreateDiagram({
      filePath: obscuredPath,
      dryRun: true,
      unicode: true,
      spec: {
        direction: "TB",
        nodes: [
          { id: "top", text: "top", x: 10, y: 2 },
          { id: "mid", name: "Middle", text: "generated", x: 7, y: 10 },
          { id: "bot", text: "bot", x: 10, y: 18 },
        ],
        edges: [
          // Explicit waypoint forces the line straight through "generated"
          { from: "top", to: "bot", fromSide: "bottom", toSide: "top", waypoints: [{ x: 13, y: 11 }] },
        ],
      },
    });
    expect(obscured.warnings?.some((w) => w.code === "text_obscured")).toBe(true);
    expect(obscured.warnings?.find((w) => w.code === "text_obscured")?.message).toContain("generated");

    // 4. asciiHeads=true with non-ASCII node text triggers `non_ascii` lint warning
    const nonAsciiPath = path.join(dir, "non-ascii.monojson");
    const nonAscii = await opCreateDiagram({
      filePath: nonAsciiPath,
      dryRun: true,
      unicode: false,
      spec: {
        direction: "LR",
        asciiHeads: true,
        nodes: [
          { id: "a", text: "café" },
          { id: "b", text: "done" },
        ],
        edges: [{ from: "a", to: "b" }],
      },
    });
    expect(nonAscii.warnings?.some((w) => w.code === "non_ascii")).toBe(true);
  });

  test("v2.3.1 regressions: coordinate-aware text_obscured (cancel vs cancelling), pinned-left detour, and line-avoiding labels", async () => {
    const dir = await makeTempDir();

    // 1. Bug 1 regression: "cancel" crossed into "can│el" while "cancelling" exists elsewhere must still trigger text_obscured
    const bug1 = await opCreateDiagram({
      filePath: path.join(dir, "bug1.monojson"),
      dryRun: true,
      unicode: true,
      spec: {
        direction: "TB",
        nodes: [
          { id: "t", text: "top", x: 10, y: 0, width: 13 },
          { id: "a", name: "CancelNode", text: "cancel", x: 10, y: 5, width: 13 },
          { id: "b", name: "CancellingNode", text: "cancelling", x: 28, y: 5, width: 15 },
          { id: "bot", text: "bot", x: 10, y: 12, width: 13 },
        ],
        edges: [
          { from: "t", to: "bot", fromSide: "bottom", toSide: "top", waypoints: [{ x: 16, y: 6 }] },
        ],
      },
    });
    const obscuredWarn = bug1.warnings?.find((w) => w.code === "text_obscured");
    expect(obscuredWarn).toBeDefined();
    expect(obscuredWarn?.message).toContain("CancelNode");

    // 2. Bug 2 regression: left-pinned skip edge detours on the LEFT (waypoints x < node.x) with label on the left
    const bug2Path = path.join(dir, "bug2.monojson");
    const bug2 = await opCreateDiagram({
      filePath: bug2Path,
      unicode: true,
      spec: {
        direction: "TB",
        nodes: [
          { id: "a", text: "alpha", x: 10, y: 2, width: 11 },
          { id: "b", text: "beta", x: 10, y: 8, width: 11 },
          { id: "c", text: "gamma", x: 10, y: 14, width: 11 },
        ],
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { id: "e_skip", name: "SkipEdge", from: "a", to: "c", fromSide: "left", toSide: "left", label: "skip" },
        ],
      },
    });
    expect(bug2.warnings).toBeUndefined();
    const parsedBug2 = parseDocument(JSON.parse(await readFile(bug2Path, "utf8")));
    const skipLine = parsedBug2.lines.find((l) => l.name === "SkipEdge")!;
    expect(skipLine.waypoints.length).toBeGreaterThanOrEqual(2);
    for (const wp of skipLine.waypoints) {
      expect(wp.x).toBeLessThan(10);
    }
    const skipLbl = parsedBug2.rects.find((r) => r.text === "skip")!;
    expect(skipLbl.x + skipLbl.width).toBeLessThanOrEqual(10);

    // 3. Label avoids routed line segments (never rendered on top of horizontal line)
    const lblPath = path.join(dir, "lbl-avoid-line.monojson");
    const lblRes = await opCreateDiagram({
      filePath: lblPath,
      unicode: true,
      spec: {
        direction: "LR",
        spacingX: 14,
        nodes: [
          { id: "s1", text: "Start", x: 2, y: 4 },
          { id: "s2", text: "End", x: 28, y: 4 },
        ],
        edges: [{ from: "s1", to: "s2", fromSide: "right", toSide: "left", label: "return failed" }],
      },
    });
    expect(lblRes.warnings).toBeUndefined();
    // Label text must appear intact without being cut by line characters
    expect(lblRes.preview).toContain("return failed");
    expect(lblRes.preview).not.toContain("─return failed─");
  });

  test("v2.3.2 regressions: no spurious detour on clear right->bottom L-edge, and labels never overwrite arrowheads", async () => {
    const dir = await makeTempDir();

    // 1. Finding 1: ready (x=2,y=12,w=19) -> cancelling (x=40,y=6,w=16) with fromSide="right", toSide="bottom"
    // Direct L-path (right then up) is clear even though `generated` sits directly above `ready`.
    const explicitPath = path.join(dir, "explicit-l.monojson");
    const explicitRes = await opCreateDiagram({
      filePath: explicitPath,
      unicode: true,
      spec: {
        direction: "TB",
        nodes: [
          { id: "generated", text: "generated", x: 2, y: 6, width: 19 },
          { id: "ready", text: "ready\n(simulation up)", x: 2, y: 12, width: 19 },
          { id: "cancelling", text: "cancelling", x: 40, y: 6, width: 16 },
        ],
        edges: [
          { from: "generated", to: "ready", fromSide: "bottom", toSide: "top" },
          {
            id: "e_rc",
            name: "ReadyCancel",
            from: "ready",
            to: "cancelling",
            fromSide: "right",
            toSide: "bottom",
            label: "cancel",
          },
        ],
      },
    });
    expect(explicitRes.warnings).toBeUndefined();
    const parsedExplicit = parseDocument(JSON.parse(await readFile(explicitPath, "utf8")));
    const rcLine = parsedExplicit.lines.find((l) => l.name === "ReadyCancel")!;
    // Must NOT add spurious detour waypoints when the side-normal L-path is clear
    expect(rcLine.waypoints.length).toBe(0);
    const cancelLbl = parsedExplicit.rects.find((r) => r.text === "cancel")!;
    expect(cancelLbl.y).toBeGreaterThanOrEqual(11);
    expect(cancelLbl.y).toBeLessThanOrEqual(16);

    // 2. Finding 2: auto-layout TB a->b->c + left-pinned a->c with label "skip" must NOT overwrite a->b's arrowhead
    const pinLeftPath = path.join(dir, "pinleft.monojson");
    const pinLeftRes = await opCreateDiagram({
      filePath: pinLeftPath,
      unicode: true,
      spec: {
        direction: "TB",
        nodes: [
          { id: "a", text: "alpha" },
          { id: "b", text: "beta" },
          { id: "c", text: "gamma" },
        ],
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "a", to: "c", fromSide: "left", toSide: "left", label: "skip" },
        ],
      },
    });
    expect(pinLeftRes.warnings).toBeUndefined();
    expect(pinLeftRes.preview).toContain("skip");
    // Both vertical arrowheads (a->b and b->c) plus the right-entering arrowhead into gamma must survive intact
    const downArrows = [...pinLeftRes.preview].filter((ch) => ch === "▼").length;
    const rightArrows = [...pinLeftRes.preview].filter((ch) => ch === "▶").length;
    expect(downArrows).toBe(2);
    expect(rightArrows).toBe(1);
  });
});
