// Keeps a layer's looks with what they were given to when a .flow is edited outside the editor.
//
// The editor follows its own edits exactly: it holds the objects it changed, so it knows which
// edge was relabelled and which region renamed (canvas-layer.ts, `followIdentityChanges`). An
// edit made by another tool arrives as new text, with nothing to say what became of what — and a
// look filed under an edge's label, a region's name or a `graph:` block's name is stranded the
// moment that label or name changes. So what an outside edit did is worked out here from what can
// still be told apart, and only where there is no doubt: a look is moved when exactly one thing
// lost it and exactly one thing without a look could be that thing, and is otherwise left where
// it is, for the linter to report as before.
//
// Two things can be told without the text the file used to hold, from the layer alone: an edge's
// key says which node it leaves, where it goes and through what, so an edge that was only
// relabelled is recognised wherever the layer is read. A region and a `graph:` block are filed
// under a bare name, so a rename of either can only be followed by something that saw the file
// before it changed — the editor, when it has the file open.

import {
  documentIdentities,
  followIdentityChanges,
  type CanvasLayer,
  type DocumentIdentities,
} from './canvas-layer.js';
import type { ContextBlock, FlowDocument, FlowNode, GraphItem } from './flow-format.js';

// An edge's key ends with its label and, for the nth identical edge of a node, its place among
// them (canvas-layer.ts). Without those, a key says only which node the edge leaves, where it
// goes and through which inner nodes: what a relabel leaves untouched.
const LABEL_AND_PLACE = /(?: : "[^"]*")?(?: : #\d+)?$/;

function withoutLabel(edgeKey: string): string {
  return edgeKey.replace(LABEL_AND_PLACE, '');
}

// Moves each look whose edge is gone onto the one edge that could be that edge relabelled: an
// edge of the document with no look of its own that leaves the same node for the same place.
// Where several were relabelled between the same two nodes, or several unstyled edges could have
// been, nothing says which is which and every look stays where it is. Returns whether the layer
// changed.
export function adoptOrphanedEdgeLooks(layer: CanvasLayer, doc: FlowDocument): boolean {
  const keysInDocument = new Set(documentIdentities(doc).edgeKeys.values());
  const orphaned = Object.keys(layer.edges).filter((key) => !keysInDocument.has(key));
  if (orphaned.length === 0) return false;
  const unstyled = [...keysInDocument].filter((key) => !(key in layer.edges));
  const edges = { ...layer.edges };
  let adopted = false;
  for (const [orphanKey, edgeKey] of onlyPairsBy(orphaned, unstyled, withoutLabel)) {
    edges[edgeKey] = edges[orphanKey];
    delete edges[orphanKey];
    adopted = true;
  }
  if (adopted) layer.edges = edges;
  return adopted;
}

// Follows what an outside edit did between two readings of one file: a region or a `graph:`
// block that was renamed takes its look, or its drawings, to the new name, and an edge that was
// relabelled keeps its look. Whatever cannot be told apart is left as it was. Returns whether the
// layer changed.
export function followOutsideEdit(layer: CanvasLayer, before: FlowDocument, after: FlowDocument): boolean {
  const keysBefore = documentIdentities(before);
  const keysAfter = documentIdentities(after);
  const renamedRegions = renamesOf(keysBefore.contextNames, keysAfter.contextNames, regionsAreTheSame);
  const renamedBlocks = renamesOf(keysBefore.graphNames, keysAfter.graphNames, blocksAreTheSame);
  const followedRenames = followIdentityChanges(
    layer,
    identitiesNaming(namesBefore(renamedRegions), namesBefore(renamedBlocks)),
    identitiesNaming(namesAfter(renamedRegions), namesAfter(renamedBlocks)),
  );
  const followedRelabels = followRelabelledEdges(layer, keysBefore, keysAfter);
  return followedRenames || followedRelabels;
}

// With both readings in hand a relabel is told more surely than from the layer alone: the keys
// the edit took away and the keys it brought are known, so an edge is not mistaken for another
// that ran unstyled between the same two nodes all along.
function followRelabelledEdges(layer: CanvasLayer, before: DocumentIdentities, after: DocumentIdentities): boolean {
  const keysBefore = new Set(before.edgeKeys.values());
  const keysAfter = new Set(after.edgeKeys.values());
  const gone = [...keysBefore].filter((key) => !keysAfter.has(key) && key in layer.edges);
  const arrived = [...keysAfter].filter((key) => !keysBefore.has(key) && !(key in layer.edges));
  const relabelled = onlyPairsBy(gone, arrived, withoutLabel);
  if (relabelled.length === 0) return false;
  const edges = { ...layer.edges };
  for (const [keyBefore, keyAfter] of relabelled) {
    edges[keyAfter] = edges[keyBefore];
    delete edges[keyBefore];
  }
  layer.edges = edges;
  return true;
}

// A thing of the earlier reading that the later one holds under another name.
interface Rename<Named> {
  was: Named;
  nameBefore: string;
  nameAfter: string;
}

// The things whose name is gone from the later reading, each paired with the one newly named
// thing there that is the same thing — when exactly one is, and it is the same as no other.
function renamesOf<Named>(
  before: Map<Named, string>,
  after: Map<Named, string>,
  areTheSame: (was: Named, now: Named) => boolean,
): Rename<Named>[] {
  const namesKept = new Set([...before.values()].filter((name) => [...after.values()].includes(name)));
  const gone = [...before].filter(([, name]) => !namesKept.has(name));
  const arrived = [...after].filter(([, name]) => !namesKept.has(name));
  return gone.flatMap(([was, nameBefore]) => {
    const candidates = arrived.filter(([now]) => areTheSame(was, now));
    if (candidates.length !== 1) return [];
    const [now, nameAfter] = candidates[0];
    const claimedOnce = gone.filter(([other]) => areTheSame(other, now)).length === 1;
    return claimedOnce ? [{ was, nameBefore, nameAfter }] : [];
  });
}

// A renamed region still lists the nodes it listed, or still has the area it had.
function regionsAreTheSame(was: ContextBlock, now: ContextBlock): boolean {
  const sameMembers = was.members.length > 0 && sameSet(was.members, now.members);
  const sameArea = was.pos != null && now.pos != null && JSON.stringify(was.pos) === JSON.stringify(now.pos);
  return sameMembers || sameArea;
}

// A renamed `graph:` block still holds the nodes it held, which their ids say. One with no nodes
// yet — only the drawings made in it — is the same as another with none: nothing says otherwise.
function blocksAreTheSame(was: GraphItem, now: GraphItem): boolean {
  return sameSet(nodeIdsIn(was), nodeIdsIn(now));
}

function nodeIdsIn(block: GraphItem): string[] {
  return block.items.flatMap((item) => (item.kind === 'node' && item.node.id ? [item.node.id] : []));
}

function sameSet(first: readonly string[], second: readonly string[]): boolean {
  return first.length === second.length && first.every((entry) => second.includes(entry));
}

function namesBefore<Named>(renames: Rename<Named>[]): Map<Named, string> {
  return new Map(renames.map((rename) => [rename.was, rename.nameBefore]));
}

function namesAfter<Named>(renames: Rename<Named>[]): Map<Named, string> {
  return new Map(renames.map((rename) => [rename.was, rename.nameAfter]));
}

// Identities that speak only of the regions and blocks given, so that following them moves those
// and leaves every other entry of the layer alone.
function identitiesNaming(contextNames: Map<ContextBlock, string>, graphNames: Map<GraphItem, string>): DocumentIdentities {
  return { nodeIds: new Map<FlowNode, string>(), edgeKeys: new Map(), contextNames, graphNames };
}

// Pairs each of `first` with one of `second` that shares its signature, where the signature picks
// out exactly one of each.
function onlyPairsBy(first: readonly string[], second: readonly string[], signatureOf: (entry: string) => string): [string, string][] {
  const firstBySignature = groupedBy(first, signatureOf);
  const secondBySignature = groupedBy(second, signatureOf);
  return [...firstBySignature].flatMap(([signature, ofFirst]): [string, string][] => {
    const ofSecond = secondBySignature.get(signature) ?? [];
    return ofFirst.length === 1 && ofSecond.length === 1 ? [[ofFirst[0], ofSecond[0]]] : [];
  });
}

function groupedBy(entries: readonly string[], signatureOf: (entry: string) => string): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    const signature = signatureOf(entry);
    groups.set(signature, [...(groups.get(signature) ?? []), entry]);
  }
  return groups;
}
