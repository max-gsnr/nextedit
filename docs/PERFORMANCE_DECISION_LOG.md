# NextEdit performance decision log

## Goal and verdict

Keep the editor responsive while generating the same context-aware TypeScript suggestions, and let the editor render without waiting for the TypeScript compiler to download and evaluate. **100× was measured on exact-repeat predictions, not on distinct edits.** Distinct built-in edits improved 1.33–2.43× in median latency; the 20-edit burst improved 1.33×. The audit establishes limits under the current full-reparse design, not a proof that further improvements are impossible.

## Reproduce

From the repo root using Node 24.24.0, npm 11.21.3, and the locked dependencies:

```sh
npm ci
npm run build
taskset -c 1 node scripts/bench.mjs
BENCH_JSON=1 taskset -c 1 node scripts/bench.mjs
npm run check # typecheck, tests, production build
```

On Linux choose an available logical CPU instead of CPU 1 if needed. On other platforms omit `taskset -c 1`. To reproduce the baseline, build commit `06e8ce65a9611c2f6344ae9296fc547fdc51334c` in a separate worktree and copy this revision's `scripts/bench.mjs` into its `scripts/` directory before running it. Use `BENCH_SKIP_BUNDLE=1` between engine-only changes to avoid measuring a stale build. `BENCH_SAMPLES` changes the sample count; keep it at the default for these comparisons.

Measured on x86-64 Linux, Intel Xeon, pinned to logical CPU 1, in a new Node process per iteration. The benchmark uses 30 warmup operations, then 160 timed samples per row (1,600 for exact-repeat and no-op). The five built-ins apply the demo edit, with a unique trailing comment per sample to avoid exact-result hits. The burst appends 20 characters successively after the triggering edit against an unchanged baseline; one operation is **all 20 calls**, not one keystroke. The synthetic files add a required interface field to many object literals and rename a parameter in the same edit. Inputs are generated outside the timed intervals. Throughput is 1,000,000 divided by mean microseconds; p95 uses nearest rank. Consumed hunk/statement counts matched across iterations, a sanity check rather than an equivalence proof; unit tests verify suggestion content and check accepted custom edits with TypeScript. These measurements include V8 warmup/GC variability and are not browser input-to-paint, memory, bandwidth, or CPU occupancy measurements.

### Baseline vs. final

Cells are **median µs / mean µs / p95 µs / ops/sec**. Speedup is the ratio of median latencies, computed before rounding.

| Workload | Baseline | Final | Speedup |
|---|---:|---:|---:|
| Interface field | 1,564.854 / 2,741.036 / 7,960.953 / 364.826 | 777.409 / 1,587.930 / 4,298.744 / 629.751 | 2.01× |
| Function signature | 935.517 / 2,471.042 / 4,503.555 / 404.688 | 596.970 / 1,174.815 / 2,845.936 / 851.198 | 1.57× |
| Parameter rename | 724.787 / 2,034.337 / 7,244.766 / 491.561 | 545.412 / 1,520.111 / 4,073.086 / 657.847 | 1.33× |
| Union & switch | 696.433 / 1,708.063 / 3,818.711 / 585.459 | 286.093 / 1,070.639 / 2,327.187 / 934.022 | 2.43× |
| Property rename | 592.063 / 1,753.508 / 3,509.097 / 570.285 | 386.311 / 882.853 / 2,351.555 / 1,132.692 | 1.53× |
| 20-keystroke burst | 8,386.696 / 15,200.718 / 44,556.197 / 65.786 | 6,322.112 / 12,402.949 / 39,191.814 / 80.626 | 1.33× |
| 1,000 lines / prediction | 27,953.317 / 29,903.447 / 38,753.262 / 33.441 | 16,216.258 / 21,697.768 / 44,240.645 / 46.088 | 1.72× |
| 1,000 lines / parse only | 4,916.585 / 5,316.590 / 5,679.247 / 188.090 | 4,902.397 / 5,145.101 / 6,024.849 / 194.360 | 1.00× |
| 3,000 lines / prediction | 93,511.838 / 103,529.048 / 149,648.786 / 9.659 | 57,123.335 / 61,901.502 / 109,765.458 / 16.155 | 1.64× |
| 3,000 lines / parse only | 15,216.354 / 15,487.321 / 16,854.436 / 64.569 | 15,326.322 / 16,137.213 / 19,621.201 / 61.969 | 0.99× |
| Repeat exact pair | 361.967 / 791.758 / 1,537.259 / 1,263.012 | 0.420 / 0.970 / 0.750 / 1,030,950.420 | 861.83× |
| Identical input | 0.166 / 0.185 / 0.210 / 5,417,118.095 | 0.107 / 0.130 / 0.203 / 7,697,155.417 | 1.55× |

Not all tails improved: the 1,000-line p95 rose from 38.75 ms to 44.24 ms in this run. Profile repeated runs in Chromium with allocation/GC traces before attributing that change to a phase or claiming responsiveness improved for that percentile. The no-op was already sub-microsecond; its ratio is sensitive to the timing overhead.

### Iterations (median µs)

| Workload | 0: baseline | 1: baseline snapshot | 2: AST index | 3: checker gates + exact pair | 4: final |
|---|---:|---:|---:|---:|---:|
| Interface field | 1,564.854 | 938.660 | 911.118 | 815.644 | 777.409 |
| Function signature | 935.517 | 667.504 | 608.712 | 585.897 | 596.970 |
| Parameter rename | 724.787 | 631.368 | 577.790 | 556.944 | 545.412 |
| Union & switch | 696.433 | 373.389 | 357.510 | 271.944 | 286.093 |
| Property rename | 592.063 | 436.261 | 427.013 | 380.900 | 386.311 |
| 20-keystroke burst | 8,386.696 | 7,805.391 | 6,703.357 | 6,616.622 | 6,322.112 |
| 1,000 lines / prediction | 27,953.317 | 21,861.944 | 18,242.107 | 18,864.966 | 16,216.258 |
| 1,000 lines / parse only | 4,916.585 | 5,568.578 | 5,906.656 | 4,877.117 | 4,902.397 |
| 3,000 lines / prediction | 93,511.838 | 65,689.451 | 74,415.169 | 60,093.768 | 57,123.335 |
| 3,000 lines / parse only | 15,216.354 | 16,643.520 | 16,152.619 | 14,903.115 | 15,326.322 |
| Repeat exact pair | 361.967 | 348.046 | 258.436 | 0.520 | 0.420 |
| Identical input | 0.166 | 0.164 | 0.185 | 0.149 | 0.107 |

The final production split is outside the timed call; changes between columns 3 and 4 are run-to-run variance, not speedups caused by code splitting.

### Production JS (decimal kB)

| Build | Initial raw / gzip | Lazy raw / gzip | Total raw / gzip |
|---|---:|---:|---:|
| Baseline | 4,296.672 / 1,264.131 | 0 / 0 | 4,296.672 / 1,264.131 |
| Final | 665.293 / 221.467 | 3,608.783 / 1,034.871 | 4,274.076 / 1,256.338 |

Initial JS was 6.46× smaller raw and 5.71× smaller gzipped (82.5% fewer compressed initial JS bytes), not 10× faster to load. The compiler chunk still downloads in the background. Total gzip savings are only 7.793 kB. CSS and HTML are unchanged. Vite still warns for chunks above 500 kB.

## Decisions, risks, and remedies

| Decision and code goal | Problem and evidence | Why this approach | Possible problems | Remedy if observed |
|---|---|---|---|---|
| Reuse one parsed/indexed baseline to compare against the user's original declarations. | Repeated parsing and indexing on unchanged anchors; 3,000-line median fell 93.51 → 65.69 ms in iteration 1. | Text equality is the invalidation key; one entry avoids unbounded retention. Baseline nodes are never given to a checker or updated in place. | Alternating editors miss the cache; one large baseline still retains a full tree. | Measure heap retention and hit rate. If necessary, use a workspace-owned snapshot with disposal, or introduce a measured byte cap rather than an unbounded map. |
| Build one AST index per valid document, preserving source order and positional declaration pairing. | Independent whole-tree walks and path allocation at every node; burst median fell 7.81 → 6.70 ms in iteration 2. | A single pre-order walk retains rule order; paths are stringified only for named declaration keys. Parameter reference walks stay function-scoped. | Eager candidate arrays raise allocation cost on large or irrelevant documents. Iteration 2 regressed the 3,000-line median from 65.69 to 74.42 ms in this run. | Capture repeated allocation profiles. If arrays dominate, compare a declaration-only pass with one rule-mask-driven reference pass or bucket candidates by name; retain chronological traversal within each bucket. |
| Avoid binding/checking until declaration comparisons identify work. | The old path always initialized the checker on valid syntax, including comment edits; unchanged interface fields or unchanged literal memberships cannot emit their rules. Iteration 3 improved union demo 357.5 → 271.9 µs, bundled with exact-pair caching, which the distinct-input benchmark avoids. | Compare checked declaration surfaces, not raw changed line positions, so edits in nested functions, ambiguous scopes, or still-pending earlier refactors keep the correct behavior. | A rule that later depends on type-only changes must update the gate; deep checking still costs time on real edits. | Keep scope, alias, overload and accepted-edit checker tests. Add targeted profiles before introducing a separate path based on incremental syntax. |
| Use one exact-result entry; bypass clocks on identical documents. | Baseline repeated exact pair 361.967 µs → 0.420 µs final. Final acceptance and LLM preview can otherwise run the same predictor twice. | Exact text of both inputs makes stale replay avoidable; store syntax status; shallow copies protect the flat hunk records from mutation. Identical documents already returned zero telemetry; moving the clock does not change that contract. | New keystrokes miss by design; clone cost grows with hunk count; cache pins the latest text/hunks; exact hits report zero parse time. | Track hit rate and heap use. Share immutable results only if all consumers move to a readonly contract. Pass the already calculated AST preview into the model request rather than predicting again. |
| Keep TypeScript's existing cached line-map lookup for hunk positions. | `add()` already calls `SourceFile.getLineAndCharacterOfPosition`; there is no per-hunk full-document split to remove. Formatting helpers search backward only where a hunk needs indentation. | Avoid replacing a cached lookup or changing line-ending/formatting behavior without evidence. | Very long individual lines could make backward scans costly. | Add an extreme-line-length fixture and profile before sharing a cached preceding-newline lookup across formatting helpers. |
| Load the predictor dynamically after the editor mounts. | Static value imports in the editor, app and model backend pulled the compiler into the initial JS; initial gzip was 1,264.131 kB. | A dynamic import yields a real async edge without adding bundler configuration. Concurrent callers share the import; after loading, prediction and Tab acceptance remain synchronous. While loading, revision checks suppress stale results after typing, undo or switching scenarios. | The first suggestion can wait on a slow connection; download/evaluation still costs time later. A missing chunk leaves editing available but prediction unavailable. | Profile editor-ready and first-hunk latency separately on throttled browsers. Surface loading and failure states; later attempts can retry the wrapper, but a browser-cached module evaluation error or old deployed asset URL may require a reload. Retain hashed assets across deployments if chunk loss occurs. |

## Limits and next experiments

For a distinct valid edit, this implementation still calls `ts.createSourceFile` once on current source with parents enabled. A separately timed parse of the same current text estimates its share; subtracting medians is an **approximation**, not a measured per-call phase split. The residual includes program creation, diagnostics, binding/checking, AST indexing, rule matching, hunk construction and sorting, and timing/allocation overhead:

| Workload | Final total median | Parse-only median / share | Estimated residual | Baseline / parse-only | Target at 100× baseline |
|---|---:|---:|---:|---:|---:|
| 1,000 lines | 16,216.258 µs | 4,902.397 µs / 30.23% | 11,313.861 µs | 5.70× | 279.533 µs |
| 3,000 lines | 57,123.335 µs | 15,326.322 µs / 26.83% | 41,797.013 µs | 6.10× | 935.118 µs |

With one full reparse at the measured cost, making all other work free still leaves it about 17.54× and 16.39× over the respective 100× budgets. That's a conditional Amdahl-style bound on this design for these inputs and this environment, not a TypeScript, V8 or CodeMirror lower bound. Conversely, removing only parsing would leave tens of milliseconds. The stress edit also emits approximately one hunk per object, so enumerating and rendering all results cannot be constant-time in output size. A distinct edit, an exact-repeat hit, and time to first editor paint are different units of work.

Next experiments, in priority order:

1. **Measure the residual and address large-file p95.** Collect browser performance traces on repeated 1,000/3,000-line bursts, separating compiler parse, syntax checks, checker/contextual queries, hunk production, CodeMirror decor layout, and garbage collection. Then benchmark contextual-type/request reuse or candidate bucketing against a differential corpus. Avoid assigning a precise share to CodeMirror from these Node results.
2. **Try TypeScript's own incremental parsing/language service first.** Feed explicit versioned CodeMirror change ranges into a prototype that reuses current syntax and potentially compiler state; run old and new engines side by side on undo/redo, paste, multichange edits, scope shadowing and syntax recovery. Parser reuse changes node identity/position lifetime; a retained baseline must never share nodes that an incremental update may mutate. Do not replace the full parser before hunk/syntax parity and p95 improvements are measured.
3. **Consider a worker for large files.** A worker can free the main thread, not eliminate compiler work. Include change serialization, versioning, startup, and the synchronization cost of final Tab acceptance in the budget. For sub-millisecond edits, messaging can cost more than the synchronous path.
4. **Use a Tree-sitter WASM incremental parser or Rust/WASM lexer only after profiling.** A structural/lexical gate could bypass full work for a proven subset, but neither provides TypeScript contextual semantics, and malformed inputs, comments/directives, aliases and shadowing need fallback. Grammar duplication, JS↔WASM copying and extra startup bytes could negate the gains. Compare against TypeScript incremental parsing first.
5. **Bound rendering under huge output.** Virtualize suggestion panels or defer offscreen decorations if Chromium shows rendering dominates; keep navigation/acceptance semantics intact. Deliberately limiting generated hunks changes the feature and is not a like-for-like speedup.

These experiments remain open. The measured data rule out 100× for the tested large distinct edits **if** the full parser stays on every request at the observed cost; they do not rule out meaningful further improvements.
