# Grafd — .flow canvas editor

A freeform web canvas editor for the `.flow` diagram format defined in [FLOW-SPEC.md](FLOW-SPEC.md).

The app runs in two hosting modes with identical features:

- **Self-hosted** — `npm start` (builds, then serves), then open http://localhost:3103. The
  server watches `.grafd/` by default for `*.flow` files (override with a path argument to
  `node dist/server/server-main.js`), pushes changes to the browser over WebSocket, and writes
  canvas edits straight back to disk.
- **Serverless** — `npm run build:site` assembles a fully static build in `site/` for any
  static host. The client probes `./api/files` at boot; with no server answering it stores
  files in IndexedDB (synced across tabs via BroadcastChannel).

In either mode the user can open a local folder through the File System Access API
(Chromium); a polling watcher keeps edits synchronized with other tools writing to the same
folder. Any workspace can be exported from the UI as a .zip containing the .flow files and
their canvas layers, the pictures those layers draw, `grafd.manifest.json`, and `SAVE-GUIDE.md` (the guide AI agents read to
work in an exported workspace — keep it in sync with the format implementation).

The codebase is TypeScript, compiled by `tsc` alone — no bundler. `npm run build` emits
`src/` to `dist/` (which is served, never edited); `npm run watch` recompiles on change
(pair it with a running server; only server-side edits need a restart). `npm run typecheck`
checks everything including tests without emitting, and `npm test` runs the Vitest unit
tests in `tests/`, including random editing sessions against the headless editor (see
`tests/` under Architecture).

## Linting .flow files

`npm run lint:flow` builds, then lints every `.flow` file in `.grafd/` (pass one or more
workspace directories to lint elsewhere; `--strict` also fails on warnings, `--format=json`
emits machine-readable output). It compiles into a scratch `.lint-build/` directory rather
than `dist/`, so it is safe to run alongside `npm run dev` without killing the server.
**Run it after editing any `.flow` file.**

The parser is deliberately tolerant — it never reports an error and silently discards any
line it does not recognize. Since the editor round-trips every file it opens (parse →
serialize → write), a malformed file loses content permanently on the next save; an
unterminated preamble, for instance, discards the entire body. The linter exists to catch
that before it happens: `error` means content is dropped or misread, `warning` means the
file parses but probably does not say what was meant.

## Releasing

A release is a commit on main whose whole message is the version (`npm version <x.y.z>`), tagged
`v<x.y.z>`. Pushing the tag runs `publish.yaml`: it tests, builds, stages the package on npm
(`npm stage publish`, which waits for approval on npmjs.com) and drafts a GitHub release listing
the commits since the previous tag (`scripts/release-notes.sh`). npm reports no approval, so
`publish-approved-releases.yaml` checks hourly and publishes each draft whose version npm lists.

## Deviation from FLOW-SPEC.md

Layout lives inside the `.flow` file itself, via the editor-owned properties `id: <uuid>`
(stable node identity) and `pos: x, y, w, h` (the canvas rectangle, also carried by a
`context:` block). This is spec'd — see FLOW-SPEC.md §11; there is no `.flow.meta` file and
the spec no longer describes one.

The one thing outside the spec is that each workspace has a `grafd.manifest.json` at its root
(`src/shared/manifest.ts`): the workspace `entrypoint`, its `flowVersion` (the format version
this workspace conforms to, defined as `FLOW_FORMAT_VERSION` in `flow-format.ts`), its
`display` settings (canvas roughness and font), plus UI state (active flow, per-flow cameras).
It is editor-owned, ignored by agents apart from `entrypoint` and `flowVersion`, and travels
through the same read/write path as .flow files.

All styling lives outside the .flow too, in each graph's **canvas layer**
`<file>.flow.canvas.json` (FLOW-SPEC.md §2.1, §11.5; `src/shared/canvas-layer.ts`): node shapes and
text sizes keyed by node `id`, edge colours keyed by a key derived from the edge, region colours and
backgrounds keyed by the provider's name (unique in its file), freehand strokes, free
text, free arrows and pasted images in a `drawings` list (each filed under the graph scope it was made in — `graph` names the
block, absent for the body — in that scope's coordinates), groups of things picked up as one (a `groups` list
of typed members — drawings for now, built to take nodes later), plus unknown keys carried
through verbatim. It is purely cosmetic — losing it
costs decoration, never meaning or layout — so it may separate from its graph when `id`/`pos`
may not. Never add style properties to the .flow grammar; new visual features extend the layer.
Backends move and delete a layer with its .flow (`companionLayerOf` is the one rule; a failed
layer move never fails the .flow's rename), never list it, and report its removal through
`WorkspaceDelegate.fileDeleted`. A layer that exists but cannot be read is never treated as
absent: the editor draws defaults and refuses visual edits rather than overwrite it. A layer
written in a later `grafd-canvas/<n>` than this version's is left alone the same way
(`canvasLayerIsFromALaterFormat`) — the number goes up only when a layer starts to mean something
an earlier editor would misread, never for a new field, which is carried through.

Everything else follows the spec. `src/shared/flow-format.ts` is the single
parser/serializer, used by both the server and the browser, and defines the shared domain
types (`FlowDocument`, `FlowNode`, `EdgeSpec`, `Rect`, …).

## Architecture

- `src/server/server.ts` — express static host + REST read endpoints, WebSocket
  write/broadcast, chokidar file watcher (own writes are suppressed by content hash).
  Serves `public/` (static shell), `dist/client` at `/js`, `dist/shared` at `/shared`, and
  rough.js at `/vendor/roughjs` (mapped to the bare `roughjs` specifier by the import map
  in `public/index.html`). Watches `.grafd/` by default (override via CLI path argument), and
  reports the project root that node references resolve against — the launch directory,
  overridable with `--project-root=<path>` — over `/api/project-root`.
- `src/shared/flow-path-rules.ts` — which paths a .flow may be given (`flowPathProblem`): one rule on
  every platform, so a workspace made on one system opens on any other. Creating, renaming, moving,
  duplicating and extracting go through `newFlowPathProblem` (`src/client/flow-paths.ts`), which adds
  what is already there; every backend refuses a rename to a bad path, and the server a write or
  delete too — except of a file already listed under an odd name, which stays editable
  (`reasonNotToTouch`).
- `src/server/flow-files.ts` — path safety (`.flow`, canvas layers and the manifest only,
  root-confined; a picture only by a path of the one shape `isImageFilePath` allows), portable
  path conversion, recursive `.flow` and canvas-layer discovery, content hashing. The server
  serves and stores pictures over `/api/image`, never listing or watching them. A file there is
  the picture only when its bytes hash to its name (`isPictureNamedBy`): the server refuses bytes
  that do not, neither serves nor keeps a file that does not, and writes beside the file and
  renames, so a write cut short never leaves part of a picture at its path. The opened-folder
  backend holds to the same rule.
- `src/shared/flow-format.ts` — parse/serialize `.flow` text, format helpers. No DOM, no
  Node APIs. A `description` is the one value that may span lines (`\n` escaped, flow/1.8):
  every read goes through `readDescription` and every write through `quoteDescription`, and the
  editors store what `tidyDescription` gives them. Wrapping (`wrapTextLines`) breaks at each one.
- `src/client/workspace.ts` — the `Workspace` interface the app shell talks to; backends:
  `workspace-server.ts` (WebSocket/REST against the Grafd server, plus the boot-time server
  probe), `workspace-browser.ts` (IndexedDB + BroadcastChannel), `workspace-folder.ts`
  (File System Access API + polling watcher). Everything a workspace holds is text except its
  pictures, which each backend reads and writes through `readImage`/`writeImage`: the page
  hands a picture over as an inline `data:` source and gets back a URL it can draw from —
  the server's own address for the file, or the picture inline again. `readFile` rejects when the
  backend cannot tell, which is never taken for a missing file. No backend writes a .flow it knew
  back once another tool has deleted it, nor a layer without its .flow. The server answers every
  write and delete (`settled`); the client keeps those it has no answer for and sends them again
  on reconnect. `tests/workspace-backends.test.ts` holds all three backends to the same rules.
- `src/client/write-gate.ts` — every write of the editor passes it. A .flow that left the file list,
  or is being renamed, has its writes held until it is known where it is; one that was deleted has
  them dropped. `letGoOfDeletedFlow` (editor-core.ts) is the one way a deleted flow leaves the
  session, its history, the layers and the expansion cache.
- `src/client/flow-address.ts` / `connection-status.ts` / `notice-bar.ts` — the page's address and
  history as a record of the open flow; whether edits are reaching their files; and a line saying
  what happened to a file with one thing to do about it (`EditorShell.showNotice`), such as the
  Undo of a deletion.
- `src/client/zip.ts` / `src/client/export.ts` — dependency-free stored-method ZIP writer
  and the workspace .zip export (.grafd + manifest + SAVE-GUIDE.md), which carries each picture
  an exported layer draws as a real image file and leaves the unused ones behind.
- `src/client/file-tree.ts` — pure folder-tree builder behind the sidebar's collapsible
  file tree (rendering and delete interaction live in main.ts).
- `src/shared/manifest.ts` — `grafd.manifest.json` types, tolerant parsing, startup-flow
  choice.
- `src/shared/canvas-layer.ts` — the canvas layer: tolerant parse/serialize (an empty layer
  serializes to null — no file), shapes and colour slots, edge keys, `documentIdentities` (what
  a document's visuals are keyed by), `followIdentityChanges` (re-keying after an edit), and
  positional capture/apply for copies (one record per copied node). An `on_error` edge's key is
  filed under its node in `edgeKeys`, since the property has no stable EdgeSpec object.
  `canvas-drawings.ts` reads and edits the drawings — strokes (`points`), text (`box`,
  `canvas-text.ts`), images (`box`, `canvas-image.ts`) and free arrows (two `points`, start then
  tip, `canvas-arrow.ts`, drawn with an edge's line and heads — and with no colour of its own, in
  the edges' colour rather than the ink strokes and text default to — and joining nothing) — and moves and resizes every kind as
  one `DrawingTransform` (`drawing-geometry.ts`) applied to whichever geometry the entry has.
  Whatever depends on a drawing's kind switches over every kind and ends in `unknownDrawingKind`,
  so a new kind does not compile until each such place answers for it. An image's pixels are
  not in the layer: its `src` is the path of a file in the workspace's image folder
  (`grafd.images/<hash>.<ext>`, canvas-image.ts), named by a hash of its bytes — so the layer
  stays small enough to rewrite on every edit and hold in every undo step, one picture is stored
  once however often it is used, a file never changes, and renaming or copying a .flow moves
  nothing. A `src` may instead be the picture inline as a base64 `data:` URL (raster types
  only, never a remote URL), which is what the first layers held and what the editor falls back
  to where a picture cannot be filed. Nothing deletes a picture's file — undo may want it back
  and another graph may draw it — so unused ones are left, and the export skips them. An image
  has no colour. A text stores its box and
  its font `size`; it either fits its box to its own lines, or (`wrap`) wraps its words to the
  box's width. Scaled evenly its size scales with its box; stretched sideways it keeps its size and
  wraps to the new width, and the editor measures its height again.
  `followIdentityChanges` re-files them when their `graph:` block is renamed and drops them when
  it is removed. `canvas-groups.ts` holds groups: grouping merges rather than nests, a group left
  with fewer than two members dissolves, and members of kinds the editor does not know are kept.
  `canvas-layer-lint.ts` lints a layer against its .flow. `canvas-layer-reconcile.ts` keeps looks
  with what they were given to when another tool edits a .flow, wherever that can be told without
  doubt: an edge that was only relabelled is recognised from the layer and the edited file alone
  (`adoptOrphanedEdgeLooks`, run wherever a layer is read — the editor on first dressing a model,
  `grafd style`, `layout`, `score` and `render`), and a renamed region or `graph:` block when the
  editor saw the file before the edit (`followOutsideEdit`, on a watcher push, which writes the
  layer at once and drops the undo history that held it under the old names). What cannot be told
  apart is left where it is, for the linter to report. `canvas-edge-style.ts` owns an edge
  entry — colour, line style, a head at each end, a `bend` stored as `[along, across]`
  fractions of the chord between the endpoint centres, so it keeps its shape as nodes move, and a
  `startAngle`/`endAngle` pinning where an end meets its node: whole degrees clockwise from the
  top (180 is the bottom), a geometric angle from the node's centre, so it stays on its side as
  the node is resized.
  Defaults are never written, and an error edge's default line is dashed, so reads and writes
  are told the edge's kind and a read comes back with every field resolved.
  `canvas-region-style.ts` owns a region entry the same way — a `color` for its outline, label
  and fill, a `fillColor` for the fill alone, and the `fill` pattern. A region has no id, so
  `documentIdentities` names each `context:` block, and a rename or delete moves or drops its
  entry like any other; copies carry it by position.
- `src/shared/style-schema.ts` — how every look on the layer is described: one row per field (how
  a stored value is read, how a pick is stored, what the linter says of a value it cannot be), and
  the one reader, writer and lint check derived from the rows. A node's look (`NODE_STYLE`), an
  edge's (`EDGE_STYLE`), a region's (`REGION_STYLE`) and each kind of drawing's (`STROKE_STYLE`,
  `TEXT_STYLE`, `ARROW_STYLE`) are each one schema beside the type they resolve to, so a new field
  is one row and no module reads, writes or lints a field by name. The two rules every look keeps
  live there: a default is never written, and a stored value a field cannot be costs only that
  field. `tests/style-schema.test.ts` holds every schema to them field by field.
- `src/shared/flow-scan.ts` — the linter's positioned re-walk of the line grammar: mirrors
  `parseFlow`'s branch structure but keeps line numbers and records every line the parser
  would drop. `flow-diagnostics.ts` (severities), `flow-lint-syntax.ts` (structure),
  `flow-lint-semantics.ts` (name resolution, behind an `ExpansionLookup` seam),
  `flow-lint.ts` (single file) and `flow-lint-workspace.ts` (cross-file: expand links,
  cycles, reachability) build on it; `src/tools/flow-lint.ts` is the CLI.
- `src/shared/auto-layout.ts` — where a node with no `pos` stands: `placeNodes` takes a
  `LayoutScope` that the canvas (`flow-doc.ts` `layoutScopeOf`) and the linter
  (`layoutScopeOfScanned`) each build from their own reading of the file, and the two must read
  it identically — a test holds them to placing every node alike. A scope with no positions at
  all is laid out whole by `layered-layout.ts`: ranks with cycles broken in file order and spans
  kept short (`layered-ranking.ts`), crossings reduced rank by rank with a virtual item wherever a
  long edge passes (`layered-ordering.ts`), then positions across the ranks (`layered-coordinates.ts`):
  the edges on every longest path run straight, a fork with matching branches stays symmetric,
  and a long edge's lane lies on the straight line the canvas draws it along. Each region's
  members form a band laid out on its own, bands that share a rank stacked apart, so no node
  lands inside a region it is not a member of; a band sharing no rank with those placed before it
  stands level with what it joins, so a region on part of the main path keeps the path straight. Node sizes come from `node-size-estimate.ts`, which estimates text width
  per character (the linter has no canvas to measure with) and wraps through
  `node-text-metrics.ts`, the same wrap the painter uses. Nodes added to an already laid-out scope
  are placed by `anchored-placement.ts` and nothing placed ever moves: new nodes joined to one
  another come as one layered block, in the column after the placed nodes they follow, level with
  them, in the direction the placed graph already flows; a block whose spot is taken slides across
  the flow to the nearest one clear of nodes that keeps non-members out of regions and regions out
  of each other, giving up looks before honesty. Region members are placed first; new nodes joined
  to nothing placed go below everything. Both a fresh drawing and new nodes placed among placed
  ones are then polished (`layout-polish.ts`): the moves the score's findings carry are taken one
  at a time while each raises the score and adds nothing the layered layout promises to avoid.
  When none does, the nodes a finding names (`Finding.nodes`) try a few steps aside, except a node
  lined up with a neighbour, which holds the line the score cannot see. Placing moves only the new
  nodes, which may also step aside as a block. `document-layout.ts` applies all of this to a parsed
  document — reading a graph scope as a `LayoutScope` (`layoutScopeOfItems`, the one reader the
  canvas, Arrange and `grafd layout` share), filling missing positions, and arranging a scope
  afresh (`arrangeScope`: flowing the way it already does, from its old top-left corner, releasing
  the areas its regions reserved) or only some of its nodes around the rest (`arrangeSelected`).
  Arranging an arranged scope changes nothing. `src/tools/flow-layout.ts` is `grafd layout`.
  Arranging releases the pinned ends of every edge whose nodes it moves (`ArrangeOutcome.unpinned`),
  in the same undo step, since an angle was picked for where the nodes stood.
  The gap between two ranks widens to fit the labels on the edges joining them (`rankGapFor`,
  measured from the same pill metrics the painter draws with). Arranging also settles bends: an
  edge spanning several ranks bends through the middle of the lane the layout kept clear for it,
  unless it runs between two bands, and an edge of a node arranged on its own runs straight. The
  editor writes those bends to the layer in the same undo step as the moves; `grafd layout --all`
  writes them too (`setPlannedBends`), first giving every node an id, since a bend is filed under
  the ids at both ends of its edge. Placing missing nodes never touches a layer.
- `src/shared/layout-score.ts` — how readable a laid-out graph is, out of 100: overlaps, edges
  through nodes, non-members inside regions, overlapping regions, crossings, label collisions,
  crowding, cut-off text and near-misses in alignment, each costing a fixed penalty and carrying
  the fix — the move (in snap steps) or resize that removes it. Edges are judged as drawn
  (`edge-sketch.ts`: one edge routed between two outlines the way the canvas routes a lone edge —
  a pinned end from its border point, a free end facing what comes next, through the bend — and
  through the same spline, `edge-spline.ts`; `tests/edge-sketch-parity.test.ts` holds it to the
  canvas's route within two pixels. The score runs with no model to lay out, which is why the
  sketch exists; it leaves the canvas's lanes for edges sharing both nodes, and self-loops, alone).
  `document-score.ts` scores every graph scope of a file as the canvas shows it (missing
  positions placed, bends read from the layer) next to what arranging it would score;
  `src/tools/flow-score.ts` is `grafd score` (`--min=<n>` fails below a score, `--format=json`).
  A test holds the layered layout to scoring none of the findings it promises to avoid. Edges are
  judged against the outline each node is drawn with (`shapeContainsPoint`), not its rectangle.
- `src/shared/node-roles.ts` — what a node is to its flow (start, end, process, decision,
  datastore, io, external, event, error) and the shape each role draws it in; `inferRoles` reads
  the structural ones off a graph by the same entry and decision rules the canvas marks nodes
  with. `styleByRoles` writes the shapes into the canvas layer, marks edges into an error red and
  dashed, and grows a node whose text no longer fits its new shape. Nodes `grafd style` placed
  itself are settled again once grown (`settleNewlyPlacedNodes`). `src/tools/flow-style.ts` is
  `grafd style`, the one way SAVE-GUIDE.md lets an agent style a graph; its role table is held to
  `ROLE_SHAPES` by a test. Node colour stays the trait colours — roles set shapes only.
- `src/shared/shape-text-box.ts` — the box a shape leaves its text and the proportions its outline
  shares with it, used wherever a node is sized: the painter, `estimateNodeSize` (which takes a
  shape and a text size), arranging (which reads the layer for both) and the score. Placing a node
  the canvas has never drawn sizes it as a rectangle, since the canvas and linter must agree and
  only one of them reads the layer.
- `src/skill-install.ts` — `grafd install`: writes `.claude/skills/grafd-diagrams/SKILL.md` (shipped
  in the package for this) to `~/.agents/skills/` and, when Claude Code is set up, its skills folder,
  with its `grafd` command pinned to the installing version. The skill's command binding must
  appear exactly once, which a test holds it to.
- `scripts/build-site.mjs` — assembles the static `site/` build (`npm run build:site`).
- `src/client/flow-doc.ts` — document mutations (add/rename/delete nodes and edges), scope
  resolution for `graph:` blocks, auto-layout for nodes missing `pos`, view-model building
  (`FlowModel` and its types). Expansion references are also walked in reverse
  (`hostsOfExpansion`), which is what lets a rename ripple: a `graph:` block with exactly one
  host node whose name it already matches is renamed together with that node, in either
  direction. The pairing is derived from the current names on every call rather than stored —
  a block deliberately named something else is simply unpaired, and the format has nowhere to
  record editor state on a block anyway.
- `src/client/geometry.ts` — pure point/rect math (centres, containment, unions, bounds,
  interpolation) shared by every canvas module. No DOM, no AST. Owns the `Point` type.
- `src/client/canvas/` — everything that draws or drives the canvas. The split inside it is by
  what each part is allowed to know:
  - `canvas-view.ts` — the interactive surface: camera, tool modes, hit-testing, pointer
    gestures (drag-create, move, resize, port-drag edge creation, marquee), subgraph camera
    animations, and the editing chrome (selection outlines, ports, marquee, in-flight edge).
    Owns the edge-geometry map that hit-testing reads. What a press lands on is settled once, by
    `pressTargetAt`, and read by the press, the hover cursor (`cursorFor`, exhaustive over the
    targets) and the context menu alike; a new kind of thing on the canvas is a new target there,
    never a branch in one of the readers. `CURSOR_GRABS` says beside it which cursors promise that
    a drag carries what is under them, and the session tests hold each cursor to that. Resize
    handles of every kind — each corner, and each side's whole length just outside it — come from
    one place (`cornerHandles`), which drawing and pressing them both read; `affordances()` lists where every handle, port and grip on screen sits, and
    `pressTargetKindAt` what a press would land on, for tests to aim with. The tool only decides
    what bare canvas (and an unfolded frame's empty interior) does — what is already drawn answers
    the select, node and region tools the same way, double-click excepted, which ranks edges first
    on purpose. A double-click on a node's title renames it in place, and anywhere else on the
    node edits its description in place — except on a node that dives on double-click, whose
    body still dives and only its description band edits. The pen draws over everything. Nodes,
    edges, regions and drawings share one selection (`view.selected`, canvas-selection.ts):
    shift-click and marquee multi-select every kind, and a shift-click opens no editor; a node's,
    edge's or region's editor is open only while that is the one thing selected, which the core
    asks after every paint. A mixed selection moves as one gesture,
    and resize handles appear only for a lone node, region, drawing or group. Selecting goes
    through a few verbs that never name a kind — `selectOnly`, `addToSelection`,
    `removeFromSelection`, and `selectForMenu` for a right-click — so a press, a shift-click and a
    right-click mean the same on everything; a grouped drawing brings its group
    (`selectedWith`). The view settles a press and hands whatever drag it starts to a gesture
    object (`gestures/`, below), holding at most one and never asking which kind. Every gesture
    that drags starts as a press and becomes a drag only past one threshold (`hasBecomeDrag`); until then
    nothing moves or is written, and letting go is a click on what was pressed — a handle's, grip's or
    port's owner included, and a ghost, which a click makes real. Dragging an edge's grip (its
    label, or the handle at its middle) bends it; the bend is painted as an override (keyed by
    the edge's identity, so a rebuild mid-drag does not lose it) and written to the layer once,
    on release, and dragging back onto the chord straightens it. What a press on a grip means is
    `edge-bend-gesture.ts`, pure like the other gesture modules. A lone selected edge also shows a
    dot at each end (`edge-end-gesture.ts`): let go on another node, it joins that end to it —
    wherever a port drag between the two nodes could have drawn the edge, by the same rules
    (`edge-drop.ts`, `edge-reconnection.ts`) — keeping the edge's label, data fields and look, less
    that end's pin, and its bend where it was if it still makes sense there; what the format cannot
    say is refused with a notice; let go on or just around its own node, it pins that end's angle
    (layer only); let go on empty canvas, nothing changes. Turning an edge into a free arrow is an
    entry in its menu (`edge-as-arrow.ts`), which says when a label or data fields go with it. A
    port drag, or an arrow-tool drag, that has really left its node (`isAwayFrom`) and comes back
    draws an edge from the node to itself. A lone ungrouped free arrow shows end dots in place of box handles,
    each moving its end anywhere. The arrow tool (`arrow-gesture.ts`) draws over everything like
    the pen: a drag a port drag would turn into an edge onto a node already there writes that edge
    to the .flow, anything else draws a free arrow in the graph the press landed in. Zoom-to-fit
    and exports measure the top-level edges as well as the nodes, since a bend can carry an edge
    far outside them.
  - `canvas-selection.ts` — everything selected, of whatever kind, as one ordered set of typed
    items (`Selected`). It is added to, removed from, counted and cleared without naming a kind,
    and re-found after a rebuild through one `resolve` step that takes a resolver per kind: the
    view passes one set when a model is set and another once a render has laid out the frames.
    A kind added to `Selected` does not compile until it says when two of it are the same and how
    one is resolved. Nothing outside it keeps a list of selected things of its own.
  - `scene-painter.ts` — draws a `FlowModel` in that model's own coordinates. Knows nothing
    about the camera, viewport, selection rectangle or gestures. Built fresh per render pass
    from explicit inputs, which is how an export renders the same scene with different
    settings (no hidden title, its own geometry map) without the view mutating itself.
  - `edge-layout.ts` — where each edge runs: border points (on the node's drawn shape), the
    bow that fans parallel edges apart, self-loops, and redirection onto a node inside an
    unfolded frame. A bent edge, or one with a pinned end, leaves its bundle and runs straight
    from each pinned end's border point through its bend point (`edge-bend.ts` holds the bend
    arithmetic), an unpinned end facing whatever comes next along it; an end pinned to a side facing
    away from where the edge comes from is taken round the outside of its node
    (`src/shared/edge-route.ts`, which the score's sketch routes through too); self-loops are never
    bent or pinned. A drag in progress overrides the route by edge identity (`EdgeRouteOverrides`), or
    hides an edge whose end is in the air. Each geometry carries
    its `grip` — where the label sits and a bend is grabbed — and the `chord` a bend is measured
    against. Pure — the shape of an edge is settled before anything is drawn, so it is
    testable without a renderer.
  - `arrowheads.ts` — the heads an edge can end in, as outlines shared by the painter and the
    edge editor's picker icons. Every head is filled or drawn in lines, so no line is trimmed.
  - `node-shapes.ts` — a node shape inside its rectangle: the outline (and its SVG path data,
    shared by the painter and the picker icons), where a ray leaves it, and the box its text fits
    in. The rectangle stays the node's layout and hit area; an unfolded frame is always a
    rectangle.
  - `node-metrics.ts` — text measurement: title/description wrapping and the title and
    description bands. The inline title and description editors (`title-editor.ts`,
    `description-editor.ts`) overlay the bands this computes while the painter fills them, so both
    go through here — both laying out in the shape's text box — or an overlay drifts off the ink.
    Text cut short always says so: a line ends in an ellipsis, and a description with no room for
    a line leaves one in its place.
  - `node-badges.ts` — where the expand/collapse affordances sit and what they show. The
    contract between painting and hit-testing, so neither owns it.
  - `node-face.ts` — everything drawn on a folded node laid out together, so nothing collides at any
    shape or size: badges have fixed places, text keeps clear of them, and each mark (entry, error
    handler, `updates:`, the regions it belongs to, each in its region's colour) takes the first
    free place inside the outline, a shorter form of itself, or none. A new mark is a request in
    `markRequests`, never a position of its own.
  - `gestures/` — one object per kind of gesture (`CanvasGesture`, gesture.ts): what a pointer
    move does to it (`extend`), what letting go means (`finish`), what abandoning it puts back
    (`abandon`), and what of the scene it paints differently while under way — region frames,
    drawings carried or replaced, edge routes, an overlay of its own, the cursor, whether ports
    stay shown. The view asks those and nothing else, so no reader in it names a kind of gesture.
    A gesture reaches the canvas only through `GestureHost`, the one list of what a gesture may
    ask of the view. Moving the selection is move-gesture.ts, which the arrow keys drive too
    (nudge-gesture.ts: a run of presses is one drag, written when it ends); the three resizes
    resize-gestures.ts; a port drag, a press on an edge, a bend and an edge's end edge-gestures.ts (what letting go
    of an edge being drawn means is edge-drop.ts, shared with the arrow tool); the pen, the arrow
    tool and an arrow's end ink-gestures.ts; creating, the marquee and a ghost press
    canvas-gestures.ts; pan and pinch camera-gestures.ts. The pure modules beside the view
    (`edge-bend-gesture.ts`, `edge-end-gesture.ts`, `arrow-gesture.ts`, `stroke-gesture.ts`,
    `region-gestures.ts`) still settle what each drag means; a gesture object hands them the
    pointer and writes what they settle.
  - `region-hit-test.ts` / `region-gestures.ts` / `resize-handles.ts` — what a press lands on in
    a context region (border band and name label only — the interior belongs to the marquee), the
    move/resize math once it has (including the combined node+region move a mixed selection
    drags), and the handles every selection resizes by: a corner, or a side, which moves only that
    side. A side is grabbed just outside it, so inside a selection still moves it. Pure, so the
    view stays the only thing holding a gesture.
  - `wheel-intent.ts` — whether a wheel event means zoom or pan. A touchpad two-finger swipe
    and a mouse-wheel notch arrive as the same event, so the device is inferred from the delta
    shape and latched for the rest of a streak; ctrl+wheel (what a touchpad pinch sends) is
    always a smooth zoom. Owns `ZOOM_STEP_FACTOR`, the one discrete zoom step.
  - `stroke-gesture.ts` / `stroke-painter.ts` / `drawing-hit-test.ts` / `drawing-selection.ts` —
    the draw tool and every drawing on the canvas: a stroke in progress (owned by the graph the
    pen landed in, kept in its coordinates) and drawings resized by a corner or side (a lone
    drawing, or a whole group stretched as one — evenly whenever text is among it, except by a
    left or right side, which gives the text a width to wrap to), how ink is
    laid down (shared by the scene painter and the live preview, and drawn over nodes), what a
    press or marquee picks up (a stroke along its ink, a text anywhere in its box), and a selected
    drawing's two identities — where it is drawn (one per frame showing it) and where it is stored
    (what every write uses). A grouped drawing is never selected alone — selecting it selects its
    whole group.
  - `image-cache.ts` / `image-painter.ts` — images: painting is synchronous and decoding is not,
    so the view keeps decoded pixels per source (an LRU that never evicts what the current paint
    drew), paints a placeholder outline until they land, then paints again. A source that is a
    path into the image folder is read through the workspace first (`decodeDrawnImage` in
    editor-core.ts), and the cache is emptied when the workspace changes. Exports await
    `imagesSettled()` before drawing for good. An image resizes evenly from every handle, and
    whatever is resized with it does too.
  - `text-drawing-layout.ts` / `text-painter.ts` — free text: its lines (wrapped to its width, if
    it has one), the size it is drawn at, the box new words or a new width need (the one place the
    painter, the inline text editor and the writes agree on), and how its lines are inked.
  - `grid-painter.ts` — the background grid, which is also the depth gauge of a dive: each level
    down the trail resolves the gaps between dots one step finer, until the deepest joins them
    into lines. Depth is continuous, so a dive resolves it while the camera moves; the lattice's
    spacing never changes, so it stays where snapping lands. Each kind of mark is one small tile
    filled across the screen as a repeating pattern; depth only sets how strongly each is filled,
    and tile sizes come in fixed steps, so neither a dive nor a zoom redraws tiles every frame.
    Per-dot, dashed and redraw-every-frame versions all measurably stuttered dives.
  - `pinch-gesture.ts` — the camera during a two-finger gesture. Pan and zoom fall out of one
    calculation: the world point under the fingers' midpoint when they landed is held under
    their current midpoint. Scale limits are passed in, so the view stays the only place that
    decides how far it may zoom.
  - `scene-snapshot.ts` — a whole model drawn onto a canvas of its own, framed to its content as
    Export image frames it, through the same scene painter: what `grafd render`
    (`src/tools/flow-render.ts`) draws, with no view, camera or page. The render tool reads the
    theme's colours from themes.css text (`themeTokensFromCss`), the workspace's font and
    roughness from the manifest, registers the bundled Playpen Sans (standing in for the system
    hand fonts where a server has none) and draws through `@napi-rs/canvas`. The canvas font
    stacks name symbol fonts after the hand fonts, since a server-side canvas, unlike a browser,
    only falls back through the families it is given. Pictures of either sort are painted with
    `drawsButtons: false`: a quiet mark stands for a subgraph, and nothing that waits for a press shows.
  - `svg-canvas.ts` — a stand-in canvas that writes SVG, which the same painters, rough.js and the
    grid draw on for the SVG export. It implements what they use and throws at anything else, so a
    painter that starts using more of the canvas fails `tests/svg-export.test.ts` rather than going
    missing from the file.
- `src/client/canvas/edge-path.ts` — the shape of a drawn edge. `EdgeGeometry` carries the points the
  spline passes through plus that spline flattened to a polyline, and every consumer (hit
  testing, label anchor, edit-popup anchor, arrowhead tangent) measures against the polyline
  rather than re-deriving the curve. The flattening (`src/shared/edge-spline.ts`, shared with the
  layout score's sketch) mirrors rough.js's cardinal spline exactly,
  so its constants belong to rough.js and must not be tuned on their own; the oracle test in
  `tests/canvas-view-edge-hit.test.ts` fails if the two ever drift. Routing an edge through more
  waypoints needs no change here beyond passing a longer point list.
- `src/client/canvas/expansion.ts` — session-local inline subgraph expansion: which nodes are
  unfolded, open/close animation, external .flow fetching, frame geometry, the warp that
  carries everything around a frame aside (view-only; never written to disk), and the loci map
  that lets nodes inside frames be edited in place (mutations are routed to the .flow file
  that owns them). It also knows which links are broken (`linkIsBroken`): such a node shows a ⚠ badge
  in place of the others, and opening or unfolding it offers to create what is missing, never
  creating it unasked.
- `src/client/canvas/space-warp.ts` — the warp itself: each unfolded node stretches the plane across
  its own span, on each axis. Nothing is reordered or brought closer, so what is apart in the file
  stays apart, members stay inside their regions and everything else outside, and every point on
  screen answers to one of the file (`toLayout`). The laid-out result is `model.display`: read a
  node through `displayRectOf`, a region through `regionRectOf`, a ghost through
  `displayGhostRectOf` and drawings through `shownDrawingsOf`. It is worked out by
  `stretched-layout.ts` from where things rest and nothing else, so a gesture can ask what letting
  go anywhere would show. A node merely lying across a region's border is held to it; where it
  crosses more borders than it has axes, the regions listed first win. Whatever a gesture makes or
  moves on screen is turned back before it is written — `resting-place.ts` for nodes and regions, `drawing-displacement.ts` for drawings, which travel
  with the node they sit beside — and membership is always measured in the file's layout. A frame
  being dragged takes its stretch with it and shares it with the frames it passes
  (`layoutTravelTo`), and no place in the file is shown just inside a stretched border, so a node
  goes to the place shown nearest the pointer (`placeShownNearest`) and is drawn while held as
  letting go would leave it (`regionsIfLetGo`). An arrow
  key moves by exact steps of the file instead.
- `src/client/node-fit.ts` — how a node grows when an edit leaves its text no room: about its
  centre, only ever larger, over a neighbour only when every size would. `applyToDoc` in
  editor-core.ts finds the nodes an edit gave something new to say, so no control asks for it, and a
  look pick asks for its own node; loading, outside edits and undo never grow anything. A description
  typed in place is previewed at the size saving it will give (`previewDescription`).
- `src/client/edit-session.ts` — the edit pipeline every document goes through: tracked
  documents (.flow documents and canvas layers, each under its own path) and their committed
  state, the commit debounce, the writes, and the undo history. The unit of undo is the
  *action*, not the commit: `runAction` groups every write an action makes into one step, and
  `suspendAction` hands the rest of an action to work that resumes after an await (see
  `docs/undo-atomicity.md`). A document is tracked, with the state undo restores, before anything
  can change it: a drag moves things in place and reports it only on release, so the expansion
  layer says when a frame first draws an external file (`onDocumentShown`). Whatever is pending —
  typing waiting on the debounce, a run of nudges (`holdOpen`) — is settled as its own step before
  the next edit, press or command (`settle`). "No file" is a real state (`ABSENT_FILE`): an emptied
  layer is
  deleted, and undo/redo delete it again. A `FlowCommitObserver` hears when a flow document is
  tracked and just before each of its commits.
- `src/client/canvas-layer-store.ts` / `canvas-layer-sync.ts` — the loaded layers (beside the
  expansion layer's documents; an external document is published only once its layer loaded),
  and the commit observer that keeps them in step: each flow commit compares the document's
  identities with those at its previous commit and moves or drops the entries an edit re-keyed.
  A commit writes the layer only when it has something of it to carry — an entry it re-keyed, or
  a copy's visuals — since a layer is serialized whole, images and all, just to be compared.
  Mutations edit node and edge objects in place, so no mutation site re-keys by hand; copies
  (duplicate, paste, extraction to a file) carry visuals explicitly by position. The sync is
  also main.ts's one door to the layers: shape/colour reads and edits, and watcher pushes. The
  store settles an unreadable file (failed read, not a JSON object) as unreadable rather than
  empty, offering no layer to edit until a readable version is adopted.
- `src/client/model-visuals.ts` — dresses a `FlowModel` in its layer (`model.visuals`: shape
  per node, colour per edge) for painting and edge layout.
- `src/client/visual-pickers.ts` — the shape buttons and colour swatches in the node and edge
  editors, and the rows of the pen's style.
- `src/client/draw-style-panel.ts` — what the pen's style rows offer and show, apart from the page:
  the fields of what the tool in hand draws and of the drawings a pick would restyle, and each
  row's chosen value. Which fields a kind of drawing has is `DRAWING_LOOKS` in
  canvas-drawings.ts (a stroke: colour and width; text: colour; an arrow: those and its line and
  heads; an image: none), which is also what `setDrawingStyle` restyles by, so one pick restyles a
  mixed selection as far as it applies. The default swatch shows the theme's colour an unstyled
  drawing or edge is really drawn in (`canvas/default-colors.ts`, which the painters draw by), and
  is told apart by its form. A pick is `pickDrawingStyle` on the editor core: it sets
  the pen and restyles the selected drawings, unless the pen or the arrow tool is in hand.
- `src/client/drawing-ops.ts` — what the draw and text tools write: a stroke or text lands in the
  layer of the file that owns the graph it was made in (an unfolded frame's subgraph, whichever
  file that is), a text rewritten keeps where it starts and its size, and moves, restyles and
  deletes join whatever action is open.
- `src/client/clipboard.ts` / `paste-transplant.ts` — copy, cut, paste and duplicate. A copy is
  detached and grouped by the graph it came from; a paste goes into whichever graph is under the
  pointer (an unfolded frame's subgraph included — its interior's menu offers Paste), never back
  to the source. Pasted into another graph, the copy keeps only edges between copied nodes;
  pasted into another file, its `expand` links are respelled and the local `graph:` blocks it
  expands into are carried along (renamed if taken, with their visuals and drawings). A host is
  never pasted inside its own expansion.
- `src/client/pasted-image.ts` — an image off the system clipboard: found in a `paste` event,
  scaled down to at most 1600 px on its longest side and encoded as whichever of PNG or WebP is
  smaller, filed in the workspace's image folder (`EditorCore.withImageFiled`, which hands the
  picture back inline where it cannot be filed), then placed by `EditorCore.pasteImage` centred
  on the pointer, shown pixel for pixel at the current zoom unless that overflows the viewport. A
  copy kept across a change of workspace brings its pictures' files along. Ctrl+C, Ctrl+X and Ctrl+V run from the
  browser's copy, cut and paste events (`CLIPBOARD_EVENT_COMMANDS`), never from the key, which
  would cancel them; an in-app copy writes its names as text to the system clipboard, so whichever
  copy came last wins a paste.
- `src/client/text-drawing-editor.ts` — the textarea laid over a text being written or edited
  (opened by the text tool on bare canvas, or a double-click on a text). It commits whenever it
  closes, and has no way to close without; blank text writes nothing, and an existing text emptied
  out is deleted. An existing text is written where it is stored, on screen or not, and put back
  if another tool deleted it meanwhile.
- `src/client/context/` — context-block (region) lifecycle behind the canvas's regions:
  create/group/rename/delete (`orchestration.ts`), the `inherits` the editor generates for a
  member's expansion (`inherits.ts`), and the workspace-wide rename a provider's name forces
  (`workspace-rename.ts`). Regions are specified in `docs/context-ui.md`.
- `src/client/editors.ts` / `inspector.ts` — the node, region and edge editors, one at a time in the
  one inspector docked over a side of the canvas, and the inline editors laid over the canvas itself.
  A click on a node, region or edge opens its editor; a drag never does; an edge double-clicked or
  just drawn opens ready for its label. The inspector takes the right side, or the left when what it
  edits would lie under it, and keeps its side while that one thing is edited (`dockSideFor`). It is
  stamped on the canvas container (`data-inspector`), by which style.css keeps the style strip and
  the graph panel clear of it. Labels are plain words, with the format's own term in small print.
- `src/client/text-field-keys.ts` — what the finishing keys mean in every text field: a one-line
  title, name or label saves on Enter and is put back by Escape, while a description or free text
  saves on Escape, Ctrl+Enter and leaving it.
- `src/client/reference-rows.ts` / `reference-link.ts` — the `references:` list shared by the
  node editor, region editor and graph panel (one field: view as a labelled link, edit as the
  markdown/target the file stores), plus target classification (URL vs project-root-relative
  path with an optional line range) and the editor deep link it opens.
- `src/client/modal.ts` — the scrim/panel shell shared by the full-screen dialogs
  (`screenshot.ts`, `preferences-dialog.ts`, the shortcuts). A panel is never larger than the
  window; its `.modal-body` scrolls. `tests/page-chrome.test.ts` holds everything that floats over
  the page to a height and a scroll, and the page to every element the client looks up.
- `src/client/preferences.ts` / `preferences-dialog.ts` — user-level display options, stored in
  localStorage (not the manifest: they describe this browser, not the workspace) and edited in
  the Preferences modal reached from the sidebar's workspace menu.
- `src/client/theme.ts` / `public/themes.css` — the theme registry and the colour tokens.
  `themes.css` is the single source of truth for every colour, one `:root[data-theme="…"]`
  block per theme; DOM chrome reads the tokens directly, and `resolveCanvasPalette` resolves
  the `--canvas-*` ones into the palette `scene-painter.ts` draws from, refilled on each theme
  change. The `--canvas-slot-*` tokens are the colours a canvas layer names for edges
  (`resolveLayerColor`), so every theme supplies its own. Adding a theme means a new block plus
  one entry in `THEMES` — nothing else —
  and `npm run import:theme -- path/to/theme.color-theme.json` (src/tools/theme-import.ts)
  does both from a VS Code color theme.
- `src/client/editor-core.ts` — the editor without its page: the open flow, the workspace and its
  delegate, document routing, every command an edit runs (and the action boundaries around edits
  that reach more than one document — `edit-session.ts` owns the history itself), dive
  navigation, the canvas context menus as data, and the keyboard commands (`runCommand`; which
  keys run which command is the table in `editor-commands.ts`, read by main.ts's keyboard handler
  and the test sessions alike). Every style control's read and write is a command here too
  (`shapeOf`/`applyShapeEdit`, and the same pair for text size, an edge's style and a region's),
  as is an edge's relabel. Every delete — the Delete key, a menu's entry, a cut, an editor's
  delete button — is `deleteAfterWarning`: it warns once before a region's deletion strips an
  `updates:` (R33, R53), then writes everything as one undo step. Every object's menu is its own
  entries plus the same shared ones (`duplicateEntry`, `copyAndCutEntries`, `deleteEntry`), which
  act on the whole selection and are labelled from it. It touches no DOM: floating editors, menus,
  breadcrumb, sidebar and graph panel are reached through the `EditorShell` it is handed, which
  is what lets tests run the whole editing stack headless. An edit that re-keys something the
  canvas layer holds — a relabel, a rename a look is filed under — is committed before it is
  painted, whatever debounce it asked for (`commitBeforePaintingIfLayerAwaitsIt`): the layer
  follows a new key only at the commit, and painted first the thing would be drawn without its
  look until then. A .flow on screen replaced from disk
  abandons any gesture under way, as Escape does: the gesture holds the replaced document's
  objects, and finishing it would write through objects no file holds.
- `src/client/selectable-kinds.ts` — one table of what the commands need to know about each
  kind of thing a selection can hold: what to call it, whether a copy carries it on its own (an
  edge travels only with its nodes), and what deleting it leaves in place. The Duplicate and
  Delete labels and "is there anything to copy" are derived from it, so no menu names kinds itself.
- `src/client/main.ts` — the page shell: DOM elements, sidebar, breadcrumb, graph panel, editors,
  modals, toolbar, preferences and keyboard shortcuts, wired to the core. It edits nothing itself.
- `tests/` — Vitest unit tests for the parser/serializer, document mutations, server file
  logic, expansion geometry, and camera math. `editor-harness.ts` runs the real editor core
  headless (stand-in canvas, in-memory workspace, fake time, counted ids); gestures go in, files
  come out. `editor-sessions.test.ts` plays random sessions against it with fast-check and checks
  the rules in `session-invariants.ts` after every step — files lint clean and round-trip, a
  canvas layer holds no warning and no entry whose node, edge, region or block is gone, every edge
  is painted where laying it out afresh puts it, the
  selection holds only live objects, each gesture is one undo step that restores exactly, a
  dropped node belongs to exactly the regions enclosing it, the hover cursor predicts the press,
  and the node and region tools leave every object as grabbable as the select tool does — and
  what a user expects of the step itself, in `session-expectations.ts`: a click writes nothing and
  opens the editor of what it lands on, a drag opens none, a
  plain click selects one thing and a shift-click changes exactly one, a right-click that changes
  the selection leaves only what it landed on, a delete that takes a region some node updates
  warns first however it was asked, a drag carries what it
  grabbed the whole way, an abandoned drag writes nothing, a paste lands in the graph under the
  pointer, a style pick writes only a layer (and the size of a node it leaves no room for its text)
  and is how its target is then drawn, an edit to a node leaves none of its text hidden, no node
  shrinks by itself, whatever outlives
  a step keeps its look — through a relabel or a rename from the moment it is made — and the
  commands do what they say. A
  failure is shrunk to the shortest session that still breaks the rule, and once fixed it joins
  the pinned regressions that run first on every `npm test`. `SESSION_RUNS=<n>` searches deeper
  than `npm test` does.

## Adding a kind of canvas object, a tool, or a gesture

The random sessions only reach what they know about, so a change that adds to the canvas is not
done until they do, and the tests say so rather than leaving it to memory:

- A new kind of press target (a variant of `PressTarget` in canvas-view.ts) does not compile until
  `cursorFor` gives it a cursor and `EVERY_PRESS_TARGET` in `tests/editor-sessions.test.ts` lists
  it, and the coverage test there fails until a session target reaches it. A new handle, port or
  grip is reached by reporting it from `affordances()` — targets never compute where the view
  draws something. A new kind of object needs one in `tests/session-fixtures.ts` and a pick in
  `tests/session-actions.ts`.
- A new kind of selectable thing is a variant of `Selected` in canvas-selection.ts. It does not
  compile until it has a sameness rule and a resolver for each of the view's two resolve moments,
  until it has a row in `SELECTABLE_KINDS` (selectable-kinds.ts) — what it is called, whether a
  copy carries it, what deleting it leaves in place — and until the session
  rules can tell two of it apart and say when one is no longer live (`selectionEntryOf`,
  `whyNoLongerLive`). Read and change the selection through `view.selected` and the view's
  selecting verbs; never count or clear it kind by kind.
- A new cursor does not compile until `CURSOR_GRABS` says whether it promises a drag.
- A new keyboard command goes in `editor-commands.ts` and `runCommand`; the sessions press every
  command in that table.
- A new gesture is a class in `canvas/gestures/` implementing `CanvasGesture`. It does not
  compile until it says what a pointer move does to it (`extend`), what letting go of it means
  (`finish`) and what dropping it has to put back (`abandon`); what it paints while under way
  it adds through the optional members. The view only constructs it, from the press that starts
  it. Whatever it needs of the view it asks through `GestureHost` — add to that interface rather
  than reach into the view.
- A new gesture needs an action in `tests/session-actions.ts`, and usually an expectation in
  `tests/session-expectations.ts` for what it should do. The existing ones skip any step that
  reshapes something rather than moving it, so a new transform is unchecked there until it has
  its own rule.
- A new field of a look is a row in that look's schema (style-schema.ts) and a pick in
  `tests/style-schema.test.ts`, which does not pass until every field has one; reading, writing
  and linting it follow from the row.
- A new style control is a command on the editor core, never an edit composed in main.ts or an
  editor, with a pick in the style lists of `tests/session-actions.ts`. A field added to an edge's
  or a region's look fails the coverage test in `tests/editor-sessions.test.ts` until one of
  those lists sets it. An edit that changes what a look is filed under goes through `applyToDoc`,
  which is what commits it before it is painted.

Then run `SESSION_RUNS=1000 npx vitest run tests/editor-sessions.test.ts`. When a hand-found UI bug gets
past them, fix it and also ask which rule or which missing target let it through, and add that —
the fix closes one bug, the rule closes its whole class.

The browser runs the compiled output as native ES modules — client code imports shared code
relatively (`../shared/flow-format.js`), which resolves identically inside `dist/` and as
URLs. No frameworks and no graph libraries — rough.js is the only rendering dependency. The one
exception is `grafd render`, which draws through `@napi-rs/canvas` in place of a browser's canvas;
it is an optional dependency, so a platform it cannot install on loses only that command.

## Code style — self-documenting code (required)

All code in this repository must be self-documenting. This applies to every agent and
contributor working here:

- Express intent through naming and structure: full-word variable names, functions named as
  verb phrases that state what they do, small functions whose bodies read as a sequence of
  named steps. If a block needs a comment to be understood, extract it into a well-named
  function instead.
- Comments are reserved for what code *cannot* say: non-obvious constraints, format/protocol
  invariants, and the reason a surprising choice is correct ("why", never "what").
- Never write narration comments ("increment the counter", "call the parser"), section
  banners that restate the function name, or comments that describe the change you just made
  (that belongs in review threads, not the code).
- Magic values get named constants. Conditions with more than two clauses get extracted into
  a named predicate.
