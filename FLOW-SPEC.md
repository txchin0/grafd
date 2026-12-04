# .flow Format Specification

**Version:** flow/1.8
**Status:** Draft

## Revision History

| Version  | Change                                                                              |
| -------- | ----------------------------------------------------------------------------------- |
| flow/1   | Initial draft.                                                                      |
| flow/1.1 | Edges may target a node inside a subgraph via an optional `{Inner Node}` suffix. |
| flow/1.2 | Edges may originate from a node inside a subgraph via an optional `{Inner Source}` prefix. |
| flow/1.3 | Nodes and preambles may carry a `references` block linking to related source files, documents, and URLs. Indented blocks are generalized: a block belongs to the line directly above it. |
| flow/1.4 | Context providers are declared only as a body-level `context:` block that defines the provider and scopes it to a listed set of nodes; the preamble `context:` field is removed, and `inherits` becomes the sole preamble carrier of context. Providers reach only their members' expansions. `.flow.meta` sidecar files are removed; canvas layout lives on the node as the editor-owned `id` and `pos` properties. |
| flow/1.5 | The root `SPEC.flow` file is removed from the format. The workspace manifest (`grafd.manifest.json`) declares the format version in its `flowVersion` field, which agents read alongside the `entrypoint`; the manifest is the single source of truth for which version applies to the whole workspace. |
| flow/1.6 | A `context:` block may be an item of a local `graph:` block, indented one level under the `graph:` header, so an inline subgraph can declare its own regions. Membership is per graph scope; provider names stay unique in the file. Nested `graph:` blocks remain illegal. |
| flow/1.7 | All visual styling — node shapes, edge colours, and any later decoration — lives in a separate editor-owned file beside each graph, its canvas layer (`<file>.flow.canvas.json`), and never in the `.flow` itself. Layout (`id`, `pos`) stays in the `.flow`. Agents never read or write a canvas layer; they rename, move, and delete it together with its `.flow`. The `.flow` grammar is unchanged. |
| flow/1.8 | A `description` value may span lines: inside it, `\n` is a line break and `\\` a backslash ([Section 3.2](#32-syntax-rules)). The property itself stays on one line of the file. Any other backslash is literal, so a description written for an earlier version reads the same. |

---

## 1. Overview

The `.flow` format is a text-based diagram language designed for solution design. Users create diagrams visually in a frontend editor and export them as `.flow` files that LLM agents read, interpret, and implement as code.

### Core Philosophy

- **Implicit over explicit** — The format infers meaning from structure and natural language. No rigid type systems or verbose annotations.
- **Recursive depth, user-controlled specificity** — Any node can be expanded into a graph with more detail. The user controls how deep the specification goes.
- **Leaf nodes = LLM decides** — Nodes without expansion are intentionally abstract. The LLM makes implementation decisions.
- **Expanded nodes = LLM follows** — Nodes with an `expand` property have user-defined internals. The LLM follows the specification.
- **Everything is a node** — There is no distinction between "node" and "graph." A graph is simply a node that has been expanded.

---

## 2. File System

### 2.1 File Types

Each graph is a single `.flow` file. It holds both the semantic content — nodes, edges, properties, descriptions — and the small set of editor-owned properties that carry identity and canvas layout ([Section 11](#11-editor-owned-properties)).

Layout travels with the graph so that a `.flow` file is complete on its own: copying, moving, or diffing one file never separates a graph from its arrangement.

**All styling goes into another file.** How a node or an edge *looks* — a node's shape, an edge's colour, any decoration drawn on the canvas — is never written into the `.flow`. It lives in the graph's **canvas layer**, an optional editor-owned file beside it named `<file>.flow.canvas.json` ([Section 11.5](#115-the-canvas-layer)). Styling is decoration: a graph whose canvas layer is missing, stale, or unreadable still opens complete and correctly laid out, drawn in the default look.

The rule that separates the two: **layout never separates from its graph; decoration may.**

### 2.2 File Splitting

Complex graphs are split into separate `.flow` files. The exporter applies a heuristic to split automatically, but the user has final say and can merge or split further after export.

**Rule:** One graph, one file. A `.flow` file owns everything about the graph it describes.

### 2.3 Project Structure

A `.flow` project has a root file and optionally many referenced graph files:

```
project/
  grafd.manifest.json     # Workspace manifest (format version + entrypoint)
  main.flow              # Root graph (entry point)
  main.flow.canvas.json  # Optional canvas layer: main.flow's styling (editor-owned)
  grafd.images/          # Optional: pictures pasted onto canvases (editor-owned)
  auth/
    login.flow           # Referenced graph
    logout.flow
  checkout/
    payment.flow
```

### 2.4 Spec Version

The format version that applies to a project is declared in the workspace manifest's `flowVersion` field, alongside the `entrypoint`. The agent reads it once at the start of a session before processing any `.flow` files, together with the `entrypoint`. Individual `.flow` files do not embed the format version — the manifest is the single source of truth for which version of the format applies to the entire project. A workspace without a manifest defaults to the latest version.

---

## 3. File Format

### 3.1 Preamble

Every `.flow` file starts with a YAML-style preamble enclosed in `---` fences:

```
---
name: Checkout Flow
description: "Handles cart validation through payment confirmation"
---
```

#### Preamble as Node Definition

A `.flow` file is the expanded body of a node. The preamble **is** that node's definition. It supports the same properties as any inline node, plus graph-scoping properties.

#### Required Fields


| Field  | Description                            |
| ------ | -------------------------------------- |
| `name` | Human-readable name of this node/graph |


#### Optional Fields — Node Properties

These are the same properties available on any inline node:


| Field         | Description                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `description` | Free-form description. Can include tech stack, style preferences, constraints, or any guidance for the LLM                      |
| `on_error`    | Error handler for this graph. Catches unhandled errors from any node within. See [Section 7: Error Handling](#7-error-handling) |
| `updates`     | Lists context providers this graph as a whole modifies. See [Section 8: Context Providers](#8-context-providers)                |
| `entrypoint`  | Boolean. Marks this graph as an explicit entry point/trigger. See [Section 4.4: Entry Points](#44-entry-points)                 |
| `references`  | Block of links to the material this graph corresponds to — source files, documents, URLs. See [Section 4.5: References](#45-references) |


#### Optional Fields — Graph-Scoping Properties

These are specific to the preamble because they relate to the graph's scope:


| Field      | Description                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `inherits` | **Auto-generated.** Lists context providers available from parent graphs, readable by every node in this file. Not manually authored, and the only preamble field that names a provider. See [Section 8.4](#84-inheritance) |


#### Note on `expand`

The `expand` property does not appear in the preamble — the file itself *is* the expansion. `expand` is only used on inline nodes to reference a graph definition.

### 3.2 Syntax Rules

- **Indentation:** 2-space indentation. Tabs are forbidden.
- **Indented blocks:** A property may take a block of lines indented one level deeper than itself. The block belongs to the line directly above it — `data:` under an edge ([Section 5.5](#55-edge-data)), `references:` under a node or in a preamble ([Section 4.5](#45-references)), `nodes:` under a `context:` block ([Section 8.2](#82-declaration--the-context-block)).
- **Graph-body items:** Items of a `graph:` block are indented one level under the `graph:` header. Those items are nodes and `context:` blocks — the same kinds the file body holds, except another `graph:`. A `context:` line at that indent belongs to the `graph:` header, not to the node above it. Write the `context:` block immediately under the header, then the nodes, the same order a file body typically uses.
- **Encoding:** UTF-8.
- **Comments:** Lines starting with `#` are comments. The LLM ignores them.
- **Node names:** Cannot contain `:`  (colon followed by space). Enforced by the frontend. Node names must not contain a double quote `"` — the format has no way to escape one, and a quote would end a labelled edge's label early wherever the name is its target — and must not start with `#`, which would turn the node's own line into a comment. Node names must also not contain `{` or `}` — braces appear only on edges: a trailing `{Inner Node}` on an edge target names a node inside the target subgraph (see [Section 5.7](#57-targeting-a-node-inside-a-subgraph)), and a leading `{Inner Source}` prefix names a node inside the owning subgraph that the edge leaves from (see [Section 5.8](#58-originating-an-edge-from-a-node-inside-a-subgraph)).
- **Multi-line descriptions:** Every property sits on one line of the file, but a `description` (on a node, in a preamble, or on a `context:` block) may say more than one line: inside its value, `\n` stands for a line break and `\\` for a backslash. A backslash followed by anything else is an ordinary character. `description: "Charges the card\nRetries twice on timeout"` is two lines of description.
- **Node uniqueness:** Node names must be unique within a single graph. Enforced by the frontend.
- **Blank lines:** Optional. Used for visual separation between nodes. No semantic meaning.

---

## 4. Nodes

### 4.1 Declaration

A node is declared as a bare name at root indentation (column 0). Properties are indented beneath it with 2-space indentation:

```
Validate Cart
  description: "Ensures cart has items and valid quantities"
```

A node with no properties is valid — it's a leaf node with an inferred purpose:

```
Clear Session
```

### 4.2 Node Properties

All properties are optional. A node can have any combination:


| Property      | Description                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description` | Free-form text providing detail, constraints, or guidance for the LLM. `\n` breaks a line ([Section 3.2](#32-syntax-rules))                                 |
| `expand`      | References another graph that defines this node's internals. See [Section 6: Expansion](#6-expansion)                                                       |
| `on_error`    | Error handler for this specific node. See [Section 7: Error Handling](#7-error-handling)                                                                    |
| `updates`     | Lists context providers this node modifies. See [Section 8: Context](#8-context-providers)                                                                  |
| `entrypoint`  | Boolean. Marks this node as an explicit entry point/trigger. See [Section 4.4: Entry Points](#44-entry-points)                                              |
| `references`  | Block of links to the material this node corresponds to — source files, documents, URLs. See [Section 4.5: References](#45-references)                      |


A node and a graph preamble share this property set. A preamble uses `name:` instead of a bare name at column 0, does not use `expand` (the file *is* the expansion), and additionally carries the auto-generated `inherits` field. `context` is not a node or preamble property at all — it appears only as a graph-scope item ([Section 8.2](#82-declaration--the-context-block)).

Nodes additionally carry the editor-owned properties `id` and `pos`, which describe canvas layout rather than meaning. See [Section 11](#11-editor-owned-properties).

Example inline node with multiple properties:

```
Process Payment
  description: "Charges the customer via payment gateway"
  expand: [Payment Processing](checkout/payment.flow)
  on_error: -> Show Payment Error
  updates: [Cart]
```

Example preamble (same properties, different format):

```
---
name: Payment Processing
description: "Charges the customer via payment gateway"
on_error: -> Show Payment Error
updates: [Cart]
inherits: [Auth]
---
```

### 4.3 Inferred Purpose

Nodes do not have explicit types. The LLM infers a node's purpose from:

1. **Title** — `Clear Session` implies clearing session data. `Is Authenticated?` implies a decision.
2. **Structure** — A node with multiple labeled outgoing edges is a decision. A node with no incoming edges is an entry point. A node reached only through `on_error` is an error handler.
3. **Description** — Additional detail narrows the LLM's interpretation.
4. **Expansion** — If the node has `expand`, the referenced graph defines its internals.

### 4.4 Entry Points

Entry points (triggers) are inferred from structure: **a node with no incoming edges is treated as an entry point.** This is the default behavior.

An `on_error` that points at a node counts as an incoming edge (see [Section 7: Error Handling](#7-error-handling)). A node reached only through `on_error` is where failures go, not a second place the flow starts, so it is an error handler, not an entry point.

To explicitly mark a node as an entry point (overriding the inference, e.g., when the graph is called from another graph), use the `entrypoint` property:

```
Handle Webhook
  entrypoint: true
  description: "Triggered by Stripe webhook POST"
  -> Validate Signature
```

### 4.5 References

A node can point at the material it corresponds to — the source files that implement it, a design document, an external API spec. This is the `references` block:

```
Show Login
  description: "Email and password form"
  references:
    - [Login form](src/client/login.tsx:42-88)
    - [Session cookie decision](docs/decisions/0007-session-cookies.md)
    - https://stripe.com/docs/auth
  -> Submit Credentials : "user taps login"
```

Each entry sits on its own line under `references:`, indented one level deeper and prefixed with `- `. An entry takes one of two forms:


| Form              | Example                                          |
| ----------------- | ------------------------------------------------ |
| `[Label](target)` | `- [Login form](src/client/login.tsx:42-88)`     |
| `target`          | `- https://stripe.com/docs/auth`                 |


The label is free-form human text saying why the target is relevant. It is optional — a bare target is a valid entry.

#### Target Kinds

Kinds are inferred, never declared:

- A target with a URI scheme (`https:`, `mailto:`, …) is an external link.
- Anything else is a file path, optionally suffixed with `:line` or `:startLine-endLine`.

```
- src/auth/session.ts              # whole file
- src/auth/session.ts:112          # single line
- src/auth/session.ts:112-140      # line range
```

#### Path Resolution

**File targets resolve relative to the project root** — the directory the agent is working in — not relative to the containing `.flow` file. This deliberately differs from `expand` paths ([Section 10.1](#101-external-graph-references)), which are file-relative: referenced code normally lives outside the `.flow` workspace, and anchoring to the project root keeps references stable no matter how deeply the `.flow` files are nested.

#### References in the Preamble

The preamble is a node definition, so it takes `references` on the same terms, with entries indented one level under the key:

```
---
name: Login Flow
description: "Handles credential validation and token generation"
references:
  - [Auth service](src/server/auth-service.ts)
  - https://jwt.io/introduction
---
```

#### Semantics for Agents

References are **pointers, not instructions**. They say what a node corresponds to; they never alter control flow, and they are not a substitute for `expand`. An agent:

- Reads them for context before implementing or modifying a node.
- Preserves existing entries when editing the file.
- May add or update entries once it has implemented a node, so the diagram keeps pointing at the real code.

Referenced files are not part of the `.flow` graph. A reference to a `.flow` file is an ordinary link, not an expansion.

---

## 5. Edges

### 5.1 Declaration

Edges are declared inline on the owning node, indented beneath it. The syntax is:

```
-> Target Node : "label"
```

The label is optional. An unlabeled edge is a simple sequential connection:

```
-> Target Node
```

An edge may optionally name a node inside the target subgraph with `-> Subgraph {Inner}` — see [Section 5.7](#57-targeting-a-node-inside-a-subgraph).

Examples:

```
Validate Cart
  -> Process Payment : "cart is valid"
  -> Show Error : "cart is empty"

Process Payment
  -> Send Confirmation
```

### 5.2 Edge Labels

Labels are free-form natural language enclosed in double quotes. The LLM infers the edge semantics from the label:

- **Conditions:** `"if authenticated"`, `"cart is valid"`, `"user confirmed"`
- **Events:** `"on success"`, `"on timeout"`, `"on 4xx/5xx"`
- **Descriptions:** `"passes order details"`, `"with sanitized input"`
- **Loops/Retries:** `"retry, max 3 attempts"`, `"user corrects and resubmits"`

There are no reserved edge types or keywords. The LLM interprets the label contextually.

### 5.3 Decision Nodes

A decision node is inferred from structure: **a node with multiple labeled outgoing edges is a decision.** No special syntax is needed:

```
Is Authenticated?
  -> Load Dashboard : "yes"
  -> Redirect to Login : "no"
```

### 5.4 Parallel / Fan-Out

When a node has multiple outgoing edges without conditions, the execution strategy is unspecified. The LLM decides whether to implement them as parallel, sequential, or otherwise based on context:

```
Initialize App
  -> Load Config
  -> Fetch User Data
  -> Setup Analytics
```

If the user wants explicit ordering, they chain the nodes sequentially. If the user wants explicit parallelism, they label the edges accordingly.

### 5.5 Edge Data

Edges can optionally carry a `data` block that specifies the schema of data passed between nodes. This is indented beneath the edge:

```
Validate Cart -> Process Payment : "cart is valid"
  data:
    cartId: string
    items: array
    totalAmount: number
```

If no `data` block is present, the LLM infers what data flows between nodes based on context and labels. If a `data` block is present, the LLM matches the specified schema.

This follows the same implicit-to-explicit pattern: no schema = LLM decides, schema present = LLM follows.

### 5.6 Loops and Cycles

Backward edges (edges pointing to a node declared earlier in the file) represent loops. No special syntax is needed:

```
Submit Form
  -> Validate Input

Validate Input
  -> Process Submission : "valid"
  -> Show Errors : "invalid"

Show Errors
  -> Submit Form : "user corrects and resubmits"
```

The LLM recognizes this as a cycle and implements appropriate loop/retry logic. If termination conditions matter, the user includes them in the edge label or node description.

### 5.7 Targeting a Node Inside a Subgraph

An edge target may optionally carry a `{Inner Node}` suffix naming a node inside the target subgraph's expansion. Curly braces are unused elsewhere in the format, so there is no collision with the `[Label](path)` markdown-link convention used by `expand`/`on_error`.

```
Validate Cart
  -> Process Payment {Charge Card} : "cart valid"

Process Payment
  expand: Payment Steps

graph: Payment Steps
  Charge Card
    -> Send Receipt
  Send Receipt
```

- `-> Target : "label"` — unchanged, ordinary edge.
- `-> Subgraph Node {Inner Node} : "label"` — optional form. The label remains optional and always trails the whole target.

**Resolution & constraints:**

1. The name **before** `{...}` is the **subgraph node**. It is resolved in the current scope exactly like any edge target, and it **must** be a node that has `expand` (a subgraph).
2. The name **inside** `{...}` is the **inner node**. It is resolved against the top-level scope of the graph that the subgraph node's `expand` references (the local `graph:` block or the external file's body).
3. The edge continues to point at the subgraph node — the inner name only refines *where inside it* control enters. This is single-level: the inner node lives directly in the subgraph node's expansion (nested paths are out of scope for this version).
4. **Semantics for agents:** control flow enters the subgraph directly at the named inner node, bypassing the subgraph's normal (inferred) entry point.
5. **Fallback:** if the subgraph node has no `expand`, or the inner node isn't found in the expansion, treat it as a plain edge to the subgraph node (the `{...}` refinement is ignored).

### 5.8 Originating an Edge From a Node Inside a Subgraph

An edge declared under a subgraph node may optionally carry a `{Inner Source}` prefix before `->`, naming the node inside that subgraph's expansion that the edge leaves from. This is the mirror of [Section 5.7](#57-targeting-a-node-inside-a-subgraph)'s target-side `{Inner Node}` suffix. Curly braces are unused elsewhere in the format, so there is no collision with the `[Label](path)` markdown-link convention used by `expand`/`on_error`.

```
Process Payment
  expand: Payment Steps
  {Charge Card} -> Notify Admin : "charged"

graph: Payment Steps
  Charge Card
    -> Send Receipt
  Send Receipt
```

- `{Inner Source} -> Target` — optional form. The edge is declared under the subgraph node; the prefix refines where inside it control leaves.
- The target may still take its own §5.7 `{Inner}` suffix (`{A} -> Sub {B}`), so an edge from an inner node to an inner node of another subgraph falls out for free.

**Resolution & constraints:**

1. The prefix is only meaningful when the **owning node** (the node the edge is declared under) has `expand`.
2. The name inside `{...}` is resolved against the top-level scope of the owning node's expansion (the local `graph:` block or the external file's body).
3. The edge continues to belong to / be declared under the subgraph node — the prefix only refines *where inside it* control leaves. This is single-level: the inner source lives directly in the owning node's expansion (nested paths are out of scope for this version).
4. **Semantics for agents:** control flow leaves the subgraph directly from the named inner node, bypassing the subgraph's normal (inferred) exit.

---

## 6. Expansion

### 6.1 Concept

Any node can be expanded into a graph with more detail. This is the core mechanism for recursive depth. A node with `expand` has user-defined internals; a node without `expand` is a leaf where the LLM decides the implementation.

### 6.2 Expansion Targets

The `expand` property references a graph definition. There are two forms:

#### Local Reference (same file)

References a `graph:` block defined in the same file:

```
Process Payment
  expand: Payment Steps
```

#### External Reference (separate file)

References a graph in another `.flow` file using markdown-style link syntax:

```
Process Payment
  expand: [Payment Processing](checkout/payment.flow)
```

### 6.3 Local Graph Blocks

A `graph:` block defines a reusable graph within the same file. It is the target of a local `expand` reference. The block is a **graph scope**: its items are indented one level under the header, and they are nodes and `context:` blocks — the same kinds the file body holds, except another `graph:` (nested `graph:` blocks are illegal).

Write a `context:` block immediately under the header when the subgraph has its own regions, then the nodes — the same order a file body typically uses:

```
Validate Cart
  -> Process Payment : "valid"

Process Payment
  expand: Payment Steps

graph: Payment Steps
  context: Payment Session
    description: "Card intent and receipt for this charge"
    nodes:
      - Charge Card
      - Send Receipt

  Charge Card
    -> Send Receipt
  Send Receipt
```

Graph blocks can be referenced by multiple nodes within the same file, enabling reuse:

```
Create Account
  expand: Input Validation

Update Profile
  expand: Input Validation

graph: Input Validation
  Check Required Fields
    -> Sanitize Input
  Sanitize Input
```

### 6.4 External Graph Files

When a graph is complex enough to warrant its own file, it is defined in a separate `.flow` file with its own preamble:

```
---
name: Payment Processing
inherits: [Auth, Cart]
description: "Handles card charging and receipt generation"
---

Charge Card
  description: "Calls Stripe SDK to charge the card"
  on_error: -> Handle Charge Failure
  -> Send Receipt

Send Receipt
  description: "Emails order confirmation to customer"

Handle Charge Failure
  -> Retry Charge : "transient error, max 3 attempts"
  -> Escalate to Support : "permanent failure"

Retry Charge
  -> Charge Card
```

### 6.5 Expansion Depth

Expansion is recursive to arbitrary depth. A node inside an expanded graph can itself have an `expand` property, pointing to yet another graph. The implicit rule applies at every level: leaf nodes = LLM decides, expanded nodes = LLM follows.

---

## 7. Error Handling

### 7.1 Concept

Error handling uses the `on_error` property, which can appear on individual nodes or at the graph level in the preamble.

### 7.2 Node-Level Error Handling

A node's `on_error` catches failures specific to that node:

```
Charge Card
  on_error: -> Handle Payment Failure
  -> Send Receipt
```

### 7.3 Graph-Level Error Handling

A graph's `on_error` (in the preamble) catches any unhandled error from any node within the graph:

```
---
name: Payment Processing
on_error: -> Show Generic Error
---

Charge Card
  on_error: -> Handle Payment Failure
  -> Send Receipt

Send Receipt
```

In this example, if `Charge Card` fails, it goes to `Handle Payment Failure` (node-level). If `Send Receipt` fails, it goes to `Show Generic Error` (graph-level fallback).

### 7.4 Bubbling

Error handling bubbles up through graph nesting:

1. If a node has `on_error`, that handles the error.
2. If not, the containing graph's `on_error` handles it.
3. If not, the parent graph's `on_error` handles it.
4. This continues up the expansion tree.

### 7.5 Error Edge Targets

The `on_error` value uses edge syntax:

```
on_error: -> Target Node
on_error: -> Target Node : "with context about the failure"
on_error: [Error Handler](error-handling.flow)
```

---

## 8. Context Providers

### 8.1 Concept

Context providers represent shared state available to nodes — authentication tokens, user sessions, configuration, etc. They solve the problem of many unrelated nodes needing access to the same data without drawing edges between all of them.

A provider has three parts:


| Part           | Meaning                                                                    |
| -------------- | -------------------------------------------------------------------------- |
| **Name**       | How the provider is referenced, here and in every other file               |
| **Definition** | Optional. What the provider holds and where it lives in code               |
| **Scope**      | Which nodes may read it                                                     |


A provider is **declared in exactly one place**: a `context:` block that is an item of a **graph scope** — the file body, or a local `graph:` block ([Section 6.3](#63-local-graph-blocks)). There is no second declaration form. Everywhere else a provider name appears — `inherits`, `updates` — it refers back to that block.

A **graph scope** is either the file body or one local `graph:` block. Nodes and `context:` blocks are items of a scope. `graph:` blocks themselves are items of the file body only.

### 8.2 Declaration — the `context` Block

A `context:` block declares a provider, defines it, and scopes it to a named set of nodes in the same graph scope. In the file body it sits at column 0; inside a `graph:` block it is indented one level under the header, immediately below it, before that graph's nodes:

```
context: Auth
  description: "JWT in an httpOnly cookie; refreshed on 401"
  references:
    - [Session middleware](src/server/session.ts)
  nodes:
    - Show Login
    - Submit Credentials
```

```
graph: Logout Confirmation
  context: Dialog State
    description: "Which button the user pressed"
    nodes:
      - Show Confirmation Dialog
      - Confirm Logout
      - Dismiss

  Show Confirmation Dialog
    -> Confirm Logout : "user confirms"
    -> Dismiss : "user cancels"
  Confirm Logout
  Dismiss
```

The block **is** the provider's definition, in the same way a preamble is a graph's node definition. It takes:


| Property      | Description                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `description` | Free-form text: what the provider holds, its shape, its lifetime, its constraints                        |
| `references`  | Block of links to the material that implements it. Same form as [Section 4.5](#45-references)            |
| `nodes`       | **Required.** Block of `- Node Name` entries naming the nodes that may read this provider                |


**Membership rules:**

1. Entries under `nodes:` are the **names of nodes declared in the same graph scope**. The block references nodes; it does not contain them. Node declarations stay flat in that scope, and a name is resolved there exactly like an edge target. A file-body block cannot list a node that lives inside a `graph:` block; a nested block cannot list a file-body node.
2. `nodes:` is **required**. A block scopes its provider to exactly the nodes it lists and to no others. There is no wildcard and no implicit membership — a block that omits `nodes:` is malformed.
3. An **empty** `nodes:` list is valid: a region that has been declared but not yet populated. It grants access to nobody.
4. A node may appear in several blocks in its own scope. Overlapping scopes are how one node reads more than one locally declared provider.
5. A block must not name a provider the file already inherits ([Section 8.4](#84-inheritance)). An inherited provider is graph-wide in this file and cannot be narrowed here; the scoping decision belongs to the graph that declared it.
6. Provider names are unique in the file. A nested `context: Auth` and a file-body `context: Auth` are two definitions of one name; only one may exist.
7. Nodes inside a `graph:` block reach a provider declared in an *outer* scope through their host node's membership ([Section 8.4](#84-inheritance)), not by being listed on that outer block. They reach a provider declared *in their own* `graph:` block by being listed there.

Since `nodes:` is required, it is always written — an empty list appears as the bare key. This is the one block-valued property that is not omitted when empty.

Promoting a `graph:` block to its own file ([Section 6.4](#64-external-graph-files)) takes the block's items with it: nested `context:` blocks become body-level blocks in the new file. Host-readable providers still become preamble `inherits`.

### 8.3 Region Geometry

A scoped provider is a region on the canvas. Its rectangle is **derived from its membership**, never the reverse:

- With no explicit area, the region is the bounding box of its member nodes.
- With an explicit area — a rectangle the user drew before populating it — the region is the **union** of that area and its members' bounding box. The drawn rectangle is a floor, not a fence: a member can never fall outside the region, so the picture can never contradict the file.

**Membership is never inferred from geometry.** A node that merely overlaps a region is not a member of it. This is what keeps context readable from the text alone: an agent that adds a node with no layout information can still place it in a context, and moving a node on the canvas never silently changes what that node may read.

The explicit area is stored as a `pos` property on the block, the same editor-owned property a node carries (see [Section 11](#11-editor-owned-properties)). Agents preserve it and never author it.

### 8.4 Inheritance

When a member node has `expand`, its expansion inherits the provider. For an external file, the child graph's preamble carries an `inherits` field naming what is available from above:

```
---
name: Payment Processing
inherits: [Auth, Cart]
---
```

A local `graph:` block has no preamble, so it does not write `inherits`. Inner nodes still inherit every provider their host can read, as if the block were that file.

Membership is what propagates. A provider reaches only the expansions of the nodes listed in its block — a subgraph with no business touching `Auth` does not inherit it merely for sharing a file with something that does. This is the practical reason to scope.

**An inherited provider is graph-wide in the scope that receives it.** Every node in an external file that inherits `Auth` may read it, and the file cannot re-scope it (rule 5 of [Section 8.2](#82-declaration--the-context-block)). The same is true inside a local `graph:` block: providers that arrived through the host are readable by every inner node. The decision about who reads them was made in the parent, by putting the host node in the region; making it again in the child would mean two places to look.

A `context:` block declared *inside* that `graph:` block is not inherited — it is local to the subgraph, the way a body-level block is local to an external file.

`inherits` is **auto-generated** — the user does not maintain it, and it is the only place a provider name appears in a preamble. The editor walks the expansion tree and computes what is available at each level. It exists so the LLM always sees the available context at the top of a graph file, even when reading that file in isolation.

A preamble carrying `inherits` therefore tells a reader something structural: this file is some other graph's expansion, and its host node sits inside a region. The absence of `inherits` says nothing either way.

### 8.5 Reading Context

Read access is implicit. A node reads three things: the providers whose blocks in **its own graph scope** list it, everything the file inherits, and — if the node lives inside a `graph:` block — everything the node expanding that block can read. There is no `uses` annotation and none is needed.

A node that is not a member of a locally declared provider cannot read it (unless it inherited that provider from above). If a node needs access, add it to that block's `nodes:` list — do not declare the provider a second time.

### 8.6 Writing Context

If a node **modifies** a provider, it says so with `updates`:

```
Invalidate Token
  updates: [Auth]
  description: "Revokes the current JWT and clears the session"
```

A node may only update a provider it can read — one its file inherits, or one whose block lists it. `updates` naming anything else is an error in the diagram, not a widening of scope; the fix is the membership list.

Writes are explicit because side effects matter to implementation: mutation logic, state management, event dispatching.

### 8.7 Cross-File Definitions

A provider's definition lives in the file that declares it. Downstream files reference it by name alone — `inherits: [Auth]` carries the name, not the description.

This resolves because reading order is fixed: an agent starts at the workspace entrypoint and descends through `expand` links, so it has already read the declaring file by the time it meets the name again. A provider that needs a definition is declared as a `context:` block in the file that owns it; the description is never repeated downstream.

---

## 9. Comments

Lines starting with `#` are comments. The LLM ignores them:

```
# This flow handles the main checkout process
# TODO: Review error handling with the team

Validate Cart
  -> Process Payment : "valid"
```

Comments can appear anywhere in the file: before the preamble, between nodes, or after properties. They carry no semantic meaning.

---

## 10. Cross-File References

### 10.1 External Graph References

External `.flow` files are referenced using markdown-style link syntax:

```
expand: [Label](relative/path/to/file.flow)
```

The label is the human-readable name. The path is relative to the current file.

### 10.2 Local Graph References

Local `graph:` blocks are referenced by name:

```
expand: Payment Steps
```

### 10.3 Resolution

When the LLM encounters an `expand` reference:

1. **Local name** — look for a `graph:` block with that name in the current file.
2. **Link syntax** — read the referenced `.flow` file.

---

## 11. Editor-Owned Properties

The canvas layout lives inside the `.flow` file, as ordinary properties on the things it describes. They are syntactically indistinguishable from any other property; what makes them editor-owned is that the editor writes them and the agent does not.

### 11.1 The Properties


| Property | Where                              | Value                                                                    |
| -------- | ---------------------------------- | ------------------------------------------------------------------------ |
| `id`     | Node                               | A UUID. Stable identity for the node across renames                      |
| `pos`    | Node, `context:` block             | Four comma-separated numbers, `x, y, w, h` — the rectangle on the canvas |


```
Validate Cart
  id: 6f2a1c84-9e07-4d31-b5aa-1f0c2d3e4b55
  pos: 200, 100, 180, 60
  description: "Ensures cart has items and valid quantities"
  -> Process Payment : "cart is valid"
```

On a `context:` block, `pos` is the region the user reserved rather than a fixed frame — see [Section 8.3](#83-region-geometry).

### 11.2 Rules for Agents

- **Preserve** existing `id` and `pos` lines on anything you keep. Renaming a node means keeping its `id`; that is precisely what distinguishes a rename from a delete-and-create.
- **Omit** both on anything you add. The editor assigns an id and auto-layouts whatever has no position.
- **Never** copy an `id` onto a second node. Ids are unique within a file.
- **Ignore** both when interpreting the graph. They carry no semantic meaning; nothing about control flow, scope, or context depends on a coordinate.

### 11.3 Identity

`id` is what makes round-trip editing safe. An agent may rename nodes, add nodes, or restructure a graph, and the editor preserves layout because identity never depended on the name.

Where an `id` is absent — a node an agent just wrote — the editor assigns one on next open and positions the node automatically. A file authored entirely without editor-owned properties is valid and opens correctly; it simply gets laid out from scratch.

`id` is also what a node's styling hangs off: the canvas layer ([Section 11.5](#115-the-canvas-layer)) files a node's look under its id. Keeping the `id` through a rename keeps the look; a node deleted and re-created loses it.

### 11.4 Stability

Editor-owned properties are the one part of a `.flow` file that a future version of this format may relocate — for example, back into a sidecar file. Treating them as opaque, as [Section 11.2](#112-rules-for-agents) requires, is what makes that change invisible to agents.

### 11.5 The Canvas Layer

Every visual style the editor offers is stored outside the `.flow`, in the graph's canvas layer: a JSON file named after its graph with `.canvas.json` appended (`auth/login.flow` → `auth/login.flow.canvas.json`). The editor writes it only while it holds something; a graph with no styling has no canvas layer.

A picture pasted onto a canvas is not kept inside the layer. It is a file in the workspace's image folder, `grafd.images/` at the workspace root beside the manifest, named by a hash of its own bytes (`grafd.images/3f2a…c1.png`), and the layer names that path. One folder serves every graph in the workspace, so a picture used by several graphs is stored once, and renaming, moving or copying a `.flow` moves no picture. A layer may instead hold a picture inline, as a `data:` URL; the editor reads both and writes the file form.

A canvas layer is entirely editor-owned. Its content is not part of this format — it records node shapes and text sizes and how each edge is drawn (its colour, line style, arrowheads, bend, and the angle either end is pinned to on its node), keyed by node `id` and by a key derived from each edge, each region's colour and background, keyed by its `context:` block's name, free drawings, free text, free arrows and pasted images, filed under the graph scope they were made in (the file body, or a `graph:` block by name), groups of drawings the editor moves as one, and whatever decoration later editor versions add — and nothing in it changes what a graph means. There is no style property in the `.flow` grammar: a `shape:` or `color:` line in a `.flow` is an unknown property, not a style.

**Rules for agents:**

- **Never** read a canvas layer to interpret a graph, and never write one by hand. An agent styles a graph only through a tool that writes the layer with the editor's own code — `grafd style`, which takes the role of each node and draws it in that role's shape.
- **Never** put styling into a `.flow`. The format has nowhere to put it.
- **Rename or move** a canvas layer together with its `.flow`, keeping the `.canvas.json` suffix on the new name. **Delete** it together with its `.flow`.
- When creating a `.flow` at a path where a canvas layer already sits with no `.flow` beside it, **delete** that leftover first — it belongs to a graph that no longer exists.
- **Leave `grafd.images/` alone.** Never rename, edit or delete a file in it, and move the folder only together with the whole workspace: a layer finds its pictures by their names there. A picture no graph uses any more is harmless, and the editor's export leaves it behind.
- Preserving node `id`s ([Section 11.2](#112-rules-for-agents)) is all it takes to preserve the styling of the nodes you keep. Edge styling is keyed by what the edge says. An edge you only relabel keeps its style when it can still be told apart — it is the one edge between its two nodes whose label changed. An edge you retarget loses its style; that is expected, and the editor reports the leftover entry as unused rather than as an error.
- A region's look is filed under its `context:` block's name. A block you rename keeps its look only if the editor has the file open as you rename it, where it can see which block became which; otherwise, and when you remove a block, the look is lost. That is expected, and reported as an unused entry like an edge's.
- A free arrow in the canvas layer joins nothing and means nothing: only an edge in the `.flow` connects two nodes. An arrow on the canvas that no `.flow` line declares is a free arrow, and is never part of the graph.
- Drawings (including free text, free arrows and images) made inside a `graph:` block are filed under the block's name, so a block you remove leaves its drawings behind, unshown — as does one you rename, unless the editor has the file open as you rename it. That is expected too, and reported the same way.

---

## 12. Complete Example

### 12.1 Root File: `main.flow`

```
---
name: User Authentication App
description: "Simple app with login, dashboard, and logout"
---

context: Auth
  description: "Signed session token in secure storage; absent until login succeeds"
  references:
    - [Token storage](src/client/secure-storage.ts)
  nodes:
    - Check Session
    - Submit Credentials
    - Load Dashboard
    - Logout

# Entry point — user opens the app
Open App
  -> Check Session

Check Session
  description: "Reads token from secure storage"
  -> Load Dashboard : "session valid"
  -> Show Login : "no session"

Show Login
  -> Submit Credentials : "user fills form and taps login"

Submit Credentials
  expand: [Login Flow](auth/login.flow)
  -> Load Dashboard : "login success"
  -> Show Login Error : "login failed"

Show Login Error
  description: "Displays error message with retry option"
  -> Show Login : "user retries"

Load Dashboard
  expand: [Dashboard](dashboard.flow)

Logout
  entrypoint: true
  expand: [Logout Flow](auth/logout.flow)
  -> Show Login
```

### 12.2 Referenced File: `auth/login.flow`

```
---
name: Login Flow
inherits: [Auth]
description: "Handles credential validation and token generation"
references:
  - [Auth service](src/server/auth-service.ts)
---

Validate Input
  description: "Check email format and password length"
  references:
    - [Credential validators](src/shared/validators.ts:18-64)
  -> Authenticate : "input valid"
  -> Return Validation Error : "input invalid"

Authenticate
  description: "Calls auth API with credentials"
  on_error: -> Return Auth Error
  references:
    - [POST /auth/login handler](src/server/routes/auth.ts:31-77)
    - https://jwt.io/introduction
  -> Generate Token : "credentials valid"
  -> Return Auth Error : "credentials invalid"

Generate Token
  description: "Creates JWT and stores in secure storage"
  -> Return Success
  updates: [Auth]

Return Success

Return Validation Error

Return Auth Error
```

### 12.3 Referenced File: `auth/logout.flow`

```
---
name: Logout Flow
inherits: [Auth]
on_error: -> Force Clear
---

Invalidate Token
  description: "Calls auth API to revoke the token"
  updates: [Auth]
  -> Clear Local Storage

Clear Local Storage
  -> Clear Cookies

Clear Cookies

Force Clear
  description: "Fallback: clears all local state even if API call failed"
  updates: [Auth]
```

### 12.4 Local Graph Example: `dashboard.flow`

```
---
name: Dashboard
inherits: [Auth]
---

Fetch User Profile
  -> Render Dashboard

Fetch Notifications
  -> Render Dashboard

Render Dashboard
  description: "Displays profile, notifications, and quick actions"
  -> Handle Logout Button : "user taps logout"

Handle Logout Button
  expand: Logout Confirmation

graph: Logout Confirmation
  context: Dialog State
    description: "Which button the user pressed"
    nodes:
      - Show Confirmation Dialog
      - Confirm Logout
      - Dismiss

  Show Confirmation Dialog
    -> Confirm Logout : "user confirms"
    -> Dismiss : "user cancels"

  Confirm Logout

  Dismiss
```

### 12.5 Edge Data Example

```
---
name: Order Processing
---

Receive Order
  -> Validate Order : "new order submitted"
    data:
      orderId: string
      items: array
      customerEmail: string

Validate Order
  -> Process Payment : "order valid"
  -> Reject Order : "order invalid"

Process Payment
  -> Send Confirmation : "payment success"
    data:
      transactionId: string
      amount: number

Send Confirmation

Reject Order
  description: "Notifies customer with rejection reason"
```

---

## 13. Grammar Summary

```
file          := preamble newline body
preamble      := "---" newline fields newline "---"
fields        := field (newline field)*
field         := key ": " value | key ": " list | preamble_reference_block
preamble_reference_block := "references:" newline (indent "- " reference newline)+
list          := "[" name ("," name)* "]"

body          := (node | graph_block | context_block | comment | blank_line)*

node          := name newline (property | edge)*
name          := <text at the item indent of its scope, no ": " allowed>

property      := indent key ": " value newline | reference_block
reference_block := indent "references:" newline (indent indent "- " reference newline)+
reference     := "[" label "](" target ")" | target
target        := url | path (":" line_range)?
line_range    := number ("-" number)?
edge          := indent ("{" inner_source "}" " ")? "-> " target_node ("{" inner_target "}")? (" : " quoted_label)? newline (edge_data)?
inner_source  := name
inner_target  := name
target_node   := name
edge_data     := indent indent "data:" newline (indent indent indent key ": " type newline)+

graph_block   := "graph: " name newline (graph_item)*
graph_item    := node | context_block | comment | blank_line

context_block := "context: " name newline (context_property)* member_block
context_property := indent key ": " value newline | reference_block
member_block  := indent "nodes:" newline (indent indent "- " name newline)*

comment       := "#" <any text> newline
blank_line    := newline

indent        := "  " (2 spaces)
quoted_label  := '"' <any text> '"'
```

`id` and `pos` are ordinary properties syntactically; `pos` takes four comma-separated numbers (`x, y, w, h`). See [Section 11](#11-editor-owned-properties).

---

## 14. Reserved Keywords

The format has a minimal set of reserved keywords:


| Keyword       | Where                  | Purpose                                                        |
| ------------- | ---------------------- | -------------------------------------------------------------- |
| `name`        | Preamble               | Node/graph name (preamble equivalent of bare name at column 0) |
| `description` | Preamble, Node         | Free-form guidance text                                        |
| `on_error`    | Preamble, Node         | Error handler reference                                        |
| `expand`      | Node                   | References an expanded graph (not used in preambles)           |
| `updates`     | Preamble, Node         | Lists contexts this node modifies                              |
| `entrypoint`  | Preamble, Node         | Marks node as explicit entry point                             |
| `context`     | Graph scope            | Declares one context provider, defines it, and scopes it to listed nodes in that scope |
| `inherits`    | Preamble               | Auto-generated context inheritance from parent graphs          |
| `references`  | Preamble, Node, `context` block | Block of links to related source files, documents, and URLs |
| `nodes`       | `context` block        | Required. Lists the nodes a scoped context provider is available to |
| `data`        | Edge                   | Schema of data passed on this edge                             |
| `graph`       | File body              | Defines a local reusable graph block                           |
| `id`          | Node                   | Editor-owned. Stable node identity across renames              |
| `pos`         | Node, `context` block  | Editor-owned. Canvas rectangle, `x, y, w, h`                   |


---

## 15. Design Decisions Reference


| Decision          | Choice                                                                            | Rationale                                        |
| ----------------- | --------------------------------------------------------------------------------- | ------------------------------------------------ |
| Abstraction model | Implicit recursive depth                                                          | Leaf = LLM decides, expanded = LLM follows       |
| Node types        | Inferred from title and structure                                                 | Minimal syntax, natural language                 |
| Entry points      | Inferred from no incoming edges (`on_error` included) + optional override         | Structure tells the story                        |
| Edge semantics    | Inferred from labels                                                              | Natural language over symbolic types             |
| Execution order   | Unspecified fan-out = LLM decides                                                 | Consistent implicit philosophy                   |
| Subgraph nesting  | Flat with references                                                              | LLMs parse flat structures better                |
| File splitting    | Heuristic on export, user overrides                                               | Smart default, user control                      |
| Context providers | One declaration form — a `context:` block that is an item of a graph scope — plus auto-generated `inherits` and explicit `updates` | Structured and parseable, avoids spaghetti edges. A single declaration form means one place to look to answer whether a node can read a provider |
| Context inheritance | Inherited providers are graph-wide in the receiving scope and cannot be re-scoped there | The scoping decision was made in the parent by placing the host node in a region; repeating it downstream would put the answer in two places |
| Context definition | A `context:` block carrying `description` and `references`             | A bare name in a bracketed list tells an agent nothing about what the provider holds; the block gives a provider the same definition surface a node already has |
| Context scoping   | Membership listed by name under a required `nodes:`, declarations stay flat in their graph scope | A node can belong to several contexts, so membership cannot be containment; keeps the flat structure the rest of the format relies on. Requiring `nodes:` means a block always says exactly who reads it — one rule, no implicit-membership case to reason about. A nested block lists nodes of its `graph:` block; a file-body block lists column-0 nodes |
| Context regions   | Geometry derived from membership; an explicit area is a floor, not a fence         | Membership inferred from geometry would make semantics layout-dependent — agents write no coordinates, and dragging a node would silently change what it reads |
| Context identity  | Named, no `id`                                                                     | `updates` and `inherits` address providers by name across files, so an id cannot stabilize a rename the way it does for nodes |
| Error handling    | on_error at graph and node level, bubbles up                                      | Reuses existing concepts                         |
| Node reference    | By name, unique per graph                                                         | Edges, `expand`, and membership all read as prose; no identifiers in the parts a human writes |
| Node identity     | An editor-assigned `id`, preserved by agents                                      | A rename is an id that stayed put — no structural guessing about which node used to be which |
| Layout metadata   | Editor-owned `id` / `pos` properties on the node itself, no sidecar file          | A graph and its arrangement never separate when a file is copied, moved, or diffed; the cost is a few lines agents are told to ignore |
| Visual styling    | A separate editor-owned canvas layer per graph (`<file>.flow.canvas.json`), never in the `.flow` | Styling is open-ended (shapes, colours, free drawings and text) and bulky, and means nothing to an agent; keeping it out of the `.flow` keeps the spec readable. Losing it costs only decoration, which is why it may separate from the graph when layout may not |
| Indentation       | YAML-style, 2-space                                                               | Familiar, shallow nesting                        |
| Edge syntax       | -> Target : "label"                                                               | Compact, colon-space forbidden in names          |
| Subgraph entry targeting | Optional `{Inner}` suffix on the edge target                               | Keeps the edge anchored to the subgraph node while refining the entry point; braces are unused elsewhere, so no new keyword and no collision with the `[](path)` link form |
| Subgraph exit origination | Optional `{Inner Source}` prefix on the edge | Keeps the edge on the parent graph under the subgraph node while refining the exit point; same brace convention as §5.7, no new keyword. |
| References        | `references:` block of `- [Label](target)` entries, one per line                  | Reads well at ten entries, not just one; labels and URLs carry commas, so an inline `[a, b]` list would need escaping. Kinds inferred from the target, keeping with implicit-over-explicit |
| Reference paths   | Relative to the project root, unlike file-relative `expand`                       | Referenced code lives outside the `.flow` workspace; project-relative paths stay stable regardless of `.flow` nesting depth |
| Comments          | # prefix                                                                          | Universal convention                             |
| Versioning        | Declared in the workspace manifest's `flowVersion`, not in individual .flow files | Single source of truth, no duplication           |
| Spec location     | Workspace manifest, read alongside the `entrypoint`                                | No duplication across files, no extra root file  |


