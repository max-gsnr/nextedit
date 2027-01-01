# NextEdit performance decision log

## Goal and verdict

Keep the editor responsive while generating the same context-aware TypeScript suggestions, and let the editor render without waiting for the TypeScript compiler to download and evaluate. **100× was measured on exact-repeat predictions, not on distinct edits.** In round one, distinct built-in edits improved 1.33–2.43× in median latency and the 20-edit burst improved 1.33×. Rounds two and three test incremental parsing, program reuse and hot allocation sites. The measurements do not prove no further improvement is possible.

## Reproduce

From the repo root using Node 24.24.0, npm 11.21.3, and the locked dependencies:

```sh
npm ci
npm run build
taskset -c 1 node scripts/bench.mjs
BENCH_JSON=1 taskset -c 1 node scripts/bench.mjs
npm run check # typecheck, tests, production build
```

On Linux choose an available logical CPU instead of CPU 1 if needed. On other platforms omit `taskset -c 1`. Reconstruct the historical engines from the supplied patches with `BENCH_CPU=1 npm run --silent perf:audit -- --history`; no Git history is required. Use `BENCH_SKIP_BUNDLE=1` between engine-only changes to avoid measuring a stale build. `BENCH_SAMPLES` changes the sample count; keep it at the default for these comparisons.

Measured on x86-64 Linux, Intel Xeon, pinned to logical CPU 1, in a new Node process per iteration. The benchmark uses 30 warmup operations, then 160 timed samples per row (1,600 for exact-repeat and no-op). The five built-ins apply the demo edit, with a unique trailing comment per sample to avoid exact-result hits. The burst appends 20 characters successively after the triggering edit against an unchanged baseline; one operation is **all 20 calls**, not one keystroke. The synthetic files add a required interface field to many object literals and rename a parameter in the same edit. Inputs are generated outside the timed intervals. Throughput is 1,000,000 divided by mean microseconds; p95 uses nearest rank. Consumed hunk/statement counts matched across iterations, a sanity check rather than an equivalence proof; unit tests verify suggestion content and check accepted custom edits with TypeScript. These measurements include V8 warmup/GC variability and are not browser input-to-paint, memory, bandwidth, or CPU occupancy measurements.

### Round 1 baseline vs. final (historical)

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

## Round 1 limits and proposed experiments (historical)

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

These were proposed after round one, not the current list of open experiments. The measured data ruled out 100× for the tested large distinct edits **if** the full parser stayed on every request at the observed cost; they did not rule out meaningful further improvements.

## Round 2 — removing full parsing and repeated tree walks

Round 2 supersedes the full-reparse assumption for **localized edits on large documents**. It still makes no universal optimality claim. Reproduce the comparison with Node 24.24.0, the lockfile dependencies installed, and Git available:

```sh
BENCH_CPU=1 npm run --silent perf:audit -- --history
```

Use an allowed CPU number on Linux; omit `BENCH_CPU` to run without `taskset`. After an initial `npm ci`, this one command builds production, reconstructs the historical engines and rejected candidates from repository-local patches (no Git history or network needed), checks decision parity, and emits JSON with per-run latency, p95 bounds, worker round trips, attribution profiles, and bundle bytes. It adds five repetitions each for original and round one and three for each round-two experimental variant to the round-three audit. The `round2` output is the final engine in this historical section. A shorter wiring check is `npm run --silent perf:audit -- --quick --history`; its timings are not comparable with the full runs.

The Node audit compares **every hunk field and syntax count**, not just checksums. Its deterministic corpus includes built-in accept chains, repeat/unchanged inputs, scope changes, added and deleted statements, invalid edits and recovery, Unicode and offsets, CRLF, and 1,000-/3,000-line documents. The reference is the pre-optimization predictor. The test suite independently checks accepted TypeScript with the strict checker and validates one large undo/recovery sequence. Neither finite test set proves all possible TypeScript documents equivalent; rerun both if the compiler version or engine changes.

### Tail diagnosis

Round one's single 38.75 → 44.24 ms comparison was not sufficient to diagnose a regression or its cause. Repetitions and a separate `PerformanceObserver` run test that claim. The observer records whether an individual sample overlaps a V8 GC event. A larger young-generation heap is a diagnostic intervention, not a product fix: it changes memory use and is not under the browser application's control. GC overlaps support GC as one contributor; they cannot assign an exact fraction of a wall-clock tail to garbage collection or exclude V8 optimization and host scheduling. The shipped fix reduces work at the source rather than relying on a V8 flag.

In paired instrumented round-one runs on CPU 3, the 1,000-line p95 was **44,832.029 µs** with default V8 settings and **39,768.725 µs** with `--max-semi-space-size=64`. Both runs saw 47/160 samples overlap GC and 9/9 samples at or above p95 overlap GC. These counts show an association and the heap change did not eliminate it. A same-core instrumented final run saw GC overlap fall to 30/160 samples and 8/9 tail samples; it was a separate process and not the basis for the headline p95 comparison.

### Experiment decisions

| Attempt and goal | Problem / comparison | Reason and disposition | What could go wrong | Remedy |
|---|---|---|---|---|
| A. Incrementally parse the previous current document. | A distinct edit reparsed all current text. Compare round one with `incremental.patch`, which uses the core update unconditionally when the anchor is unchanged. | `ts.updateSourceFile` uses the actual TypeScript parser and computes the changed range in UTF-16 units with constant extra memory. **Keep for large localized edits only**, in combination with B; it did not establish a consistent win on small edits. | V8 retains a previous AST; wide edits can invalidate most nodes; parser mutates the previous tree. | Hold at most one current tree; never pass it to the baseline snapshot; discard the previous tree before update; fall back for a new anchor, <32,768 code units, or a changed range wider than one third of current text. Cold edits still parse normally. Re-run differential tests on TypeScript upgrades. |
| B. Reuse structural indexes of unchanged top-level statements. | Even with incremental parse, the current index visited every AST node. Compare `statement-reuse.patch` against A; this variant applies the reuse to all inputs. | Use the exact statement identity supplied by TypeScript, not text hashes. Keep on large inputs with A. Relative declaration paths, candidate order, and current hunk locations are recomputed when aggregating. | Fresh per-statement maps/arrays add overhead on small or cold inputs; namespace scope, sibling order and offsets may change even if nodes are reused. | Preserve the original single traversal for small files; use weak keys from only the last index; rebuild relative-path prefixes and interface grouping for each current tree. Never cache checker symbols or semantic results across revisions. |
| C. Move prediction work off the main thread. | Prototype sends both input strings and returns real hunks via Node `worker_threads` `postMessage`; also measure echo and same-process synchronous prediction. | **Do not ship a worker yet.** It moves compute off the caller but adds a cold start and transfer/scheduling cost; this was not a browser input-to-paint measurement. The editor requires a synchronous final-accept result to make baseline advancement part of the same undoable transaction. | Async predictions can land after undo, switching drawers/scenarios, or later edits; a worker-only predictor would force asynchronous accept or duplicate parsing. | If browser traces justify it, version and cancel obsolete work, send incremental changes, and design explicit undoable acceptance reconciliation. Keep small edits synchronous; measure input-to-paint separately from time to first usable suggestion. |
| D. Cache the declared type used to format each added field within one prediction. | A type lookup ran at every affected object. Compare `field-types.patch` against the final engine. | **Do not ship on current evidence.** It adds a map lookup per hunk to replace a checker query that TypeScript can already memoize, and still needs location-dependent defaults for enums and guest contexts. | Maps add allocations; a larger change that caches the rendered default can silently emit a wrong enum qualification or role. | If this lookup dominates a real trace, cache the type only, retain per-location defaults, and require repeatable p95 and median improvements (not a one-run win). |

The 32 Ki code-unit/one-third gates are conservative workload boundaries, not proven crossover constants. The benchmark favors a highly reusable history: the declaration edit is already present and each sample changes a trailing comment. A large paste and the first edit after changing anchors still reparse. A broad edit with many hunks still spends most of its time outside parsing. Tree-sitter and a Rust/WASM lexer cannot replace the contextual checks without implementing TypeScript name and type resolution; no second grammar/runtime was introduced. On this evidence, changing CodeMirror rendering or limiting emitted hunks was not justified by the engine-only benchmark.

### Experimental variant timings

The following screens (160 samples each) report **median / p95 in µs**. A/B show a repeat screen of each variant; A ran on CPU 0, B and D on CPU 2. Treat small differences across CPUs or processes as inconclusive. An earlier CPU 2 screen of both A and B produced 1,000-line medians of 16,851.02 / 7,919.39 µs and 3,000-line medians of 53,093.87 / 36,510.12 µs respectively. The five final runs below, not the screens, are the adoption check.

| Workload | A: incremental everywhere | B: A + index reuse everywhere | D: final + field type cache |
|---|---:|---:|---:|
| Interface field | 1,097.08 / 3,855.27 | 1,076.18 / 3,507.81 | 1,036.82 / 4,282.06 |
| Function signature | 746.18 / 2,048.99 | 625.23 / 2,524.11 | 870.30 / 3,335.77 |
| Parameter rename | 505.40 / 4,866.21 | 499.32 / 4,026.62 | 514.40 / 3,651.61 |
| Union & switch | 392.59 / 2,945.26 | 290.55 / 1,848.45 | 248.62 / 1,754.60 |
| Property rename | 340.95 / 1,529.48 | 335.49 / 1,786.75 | 333.50 / 2,067.66 |
| 20-keystroke burst | 6,411.62 / 42,108.89 | 6,147.67 / 40,081.15 | 6,030.88 / 37,344.70 |
| 1,000-line prediction | 8,710.35 / 18,919.07 | 7,887.29 / 16,977.22 | 7,190.77 / 16,646.91 |
| 3,000-line prediction | 39,433.97 / 66,878.75 | 29,757.92 / 37,682.41 | 38,630.38 / 69,555.95 |

Worker prototype, final engine, CPU 0: cold startup was **281,325.759 µs** including module imports and the first echo. Each row uses 160 post-warmup requests and checks equality with synchronous results. The differences are not assigned entirely to serialization: they include transfer, scheduling and two V8 instances. Echo sends input strings without large hunk output. Values are **median / p95 in µs**.

| Workload | Synchronous | Worker round trip | Worker compute | Round trip minus compute | Echo |
|---|---:|---:|---:|---:|---:|
| Demo | 772.657 / 2,082.624 | 948.162 / 3,259.454 | 744.047 / 2,133.684 | 102.871 / 1,562.078 | 108.537 / 7,272.659 |
| 1,000 lines | 7,382.461 / 18,008.352 | 8,392.131 / 21,893.975 | 7,191.187 / 19,701.305 | 1,169.890 / 3,394.346 | 121.772 / 255.113 |
| 3,000 lines | 32,212.715 / 68,137.986 | 35,869.404 / 72,542.738 | 32,298.450 / 65,812.203 | 3,812.768 / 6,851.186 | 519.577 / 828.915 |

### Five-run adoption check

CPU 1, five fresh Node processes per engine. Original and final were interleaved; round one was measured in a separate five-run series before changing the predictor. Each cell is the median of that metric across runs: **median µs / mean µs / p95 µs / ops/sec**. The parse-only control always calls the full parser, not the new incremental path. Counts matched on all 15 runs.

| Workload | Original | Round one | Final | Original / final median |
|---|---:|---:|---:|---:|
| Interface field | 923.292 / 1,683.204 / 4,632.066 / 594.105 | 804.738 / 1,635.416 / 4,320.529 / 611.465 | 988.205 / 1,986.817 / 5,259.249 / 503.318 | 0.93× |
| Function signature | 696.356 / 1,260.735 / 3,423.965 / 793.188 | 628.871 / 1,256.038 / 3,104.120 / 796.154 | 666.286 / 1,208.516 / 3,079.016 / 827.461 | 1.05× |
| Parameter rename | 459.941 / 1,534.816 / 4,085.507 / 651.544 | 566.575 / 1,730.094 / 6,283.693 / 578.003 | 750.666 / 1,651.462 / 5,165.168 / 605.524 | 0.61× |
| Union & switch | 332.357 / 911.578 / 2,311.305 / 1,096.999 | 286.235 / 1,099.946 / 2,036.202 / 909.136 | 274.278 / 880.795 / 2,130.491 / 1,135.338 | 1.21× |
| Property rename | 452.608 / 1,095.389 / 2,596.017 / 912.918 | 398.456 / 927.628 / 2,641.588 / 1,078.018 | 371.188 / 818.273 / 2,469.645 / 1,222.086 | 1.22× |
| 20-keystroke burst | 7,915.411 / 14,972.348 / 46,511.378 / 66.790 | 6,708.774 / 13,043.475 / 41,389.078 / 76.667 | 7,783.054 / 14,309.844 / 52,776.529 / 69.882 | 1.02× |
| 1,000 lines / prediction | 27,752.486 / 29,816.124 / 45,828.686 / 33.539 | 16,793.725 / 23,972.330 / 50,981.950 / 41.715 | 7,684.863 / 10,879.428 / 20,558.931 / 91.917 | 3.61× |
| 1,000 lines / parse only | 4,903.485 / 4,948.915 / 5,470.238 / 202.064 | 5,085.230 / 5,308.962 / 5,747.551 / 188.361 | 4,834.478 / 4,959.254 / 5,547.980 / 201.643 | 1.01× |
| 3,000 lines / prediction | 93,725.432 / 104,984.323 / 174,472.543 / 9.525 | 62,308.766 / 73,516.962 / 130,770.143 / 13.602 | 34,831.006 / 34,122.931 / 50,698.873 / 29.306 | 2.69× |
| 3,000 lines / parse only | 15,890.293 / 17,170.496 / 28,252.545 / 58.239 | 16,187.454 / 16,743.805 / 17,750.678 / 59.724 | 15,748.992 / 17,242.698 / 22,079.209 / 57.996 | 1.01× |
| Repeat exact pair | 350.874 / 794.661 / 1,627.003 / 1,258.398 | 0.495 / 0.807 / 0.841 / 1,239,800.702 | 0.428 / 0.616 / 0.776 / 1,622,438.322 | 819.80× |
| Identical input | 0.171 / 0.256 / 0.279 / 3,905,925.777 | 0.131 / 0.161 / 0.230 / 6,197,010.717 | 0.111 / 0.135 / 0.213 / 7,389,139.811 | 1.54× |

The **1,000-line p95** passed the specific adoption gate: the slowest final p95 was below the fastest original and the fastest round-one p95. It was also below both single-run figures from round one. The data do **not** establish zero regressions for all workloads: in this sequence, Interface field and Parameter rename had worse final medians than the original; the burst's final median improved slightly over the original but its p95 was higher. The large-file branch does not execute for these small inputs.

As a check against workload order, five fresh CPU 1 processes per revision also ran **Parameter rename alone** (`BENCH_ONLY='Parameter rename' BENCH_SAMPLES=400`). The median-of-medians reversed the full-suite result: original **647.667 µs**, round one **540.357 µs**, final **550.281 µs**; median p95 was **3,857.095 / 3,250.462 / 3,460.199 µs** respectively. This weakens the claim that the full-suite slowdown versus the original is intrinsic to that edit, but final p95 remained above round one in the isolated comparison. Treat the small-workload results as mixed, not as a blanket guarantee.

| 1,000-line p95, µs | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | Median | Min | Max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Original | 64,287.413 | 45,828.686 | 39,794.302 | 54,803.588 | 45,385.734 | 45,828.686 | 39,794.302 | 64,287.413 |
| Round one | 30,883.158 | 33,504.175 | 54,372.997 | 50,981.950 | 56,602.310 | 50,981.950 | 30,883.158 | 56,602.310 |
| Final | 20,558.931 | 16,669.610 | 27,911.661 | 24,882.333 | 16,904.310 | 20,558.931 | 16,669.610 | 27,911.661 |

Production JS: **665,293 raw / 221,466 gzip bytes initial**; **3,610,022 raw / 1,035,458 gzip bytes lazy**. The compiler chunk grew by 1,239 raw bytes / 587 gzip bytes versus round one; the initial chunk stayed the same size raw.

### Remaining work and the limit of the claim

The profiler below uses exclusive buckets assigned by sampled stack ownership in separate CPU 0 processes. It covers 160 warm steady-state predictions after 30 warmups. Sampled time is not the same as benchmark wall time, and a stack category is not a causal allocation profile. Even eliminating the current parser/diff category entirely would leave about 90% of sampled time in these workloads. There is no machine-independent microsecond floor: the defensible constraints are the work that must still occur to preserve today’s behavior. Localized edits can reuse syntax, but a global edit can change every semantic match, and sending or producing N hunks already takes work proportional to N.

### Round 2 per-hot-spot summary (historical)

Shares are **1,000 lines / 3,000 lines** of attributed profile duration. No exact zero-headroom claim is made for untested optimizations.

| Hot spot | Sampled share | Attempt and disposition | Remaining constraint / credible next check |
|---|---:|---|---|
| Current parser and change range | 9.81% / 9.56% | A kept behind the large/local-edit gate; ungated 1,000-line screen 8,710.35 µs median, down from round one's five-run 16,793.72 µs. | The predictor receives strings and must discover the changed range; worst-case O(text length) comparison. CodeMirror change ranges could remove that scan in the app, not syntax validation or reparse after a whole-file replacement. |
| AST candidate indexing and interface grouping | 7.17% / 9.78% | B kept behind the large-file gate. CPU 2 screening at 3,000 lines: 53,093.87 → 36,510.12 µs median for A → B. | Every reused statement may move; merge in source order with correct declaration paths and scopes. A different index representation or targeted querying may reduce this further. |
| Program creation and syntax diagnostics | 1.15% / 0.73% | A keeps TypeScript’s parser; round one's lazy checker is retained. No new program-reuse path shipped. | A syntactically invalid current document must still report diagnostics. Versus a faster program host or a versioned language service, the measured share bounds the upside of eliminating this bucket alone. |
| Checking, binding and object matching | 31.10% / 32.19% | D lookup cache rejected: 3,000-line screen 38,630.38 µs median and 69,555.95 µs p95; it does not show a stable win. | An interface/alias or enclosing scope edit can invalidate contextual types across the file. Reusing semantic results requires a dependency-aware checker or a proved syntactic subset with fallback. |
| Hunk construction and formatting | 14.52% / 15.06% | D preserves per-object formatting; caching the full default was not safe to generalize to context-sensitive enum/guest choices. | Each hunk needs exact offsets/replacement content, so producing N hunks is Ω(N); streaming or virtualization could improve paint but would not eliminate this engine work. |
| GC and memory churn | 21.60% / 19.97% | Reduced parsing/index work kept. Raising young-generation size 1,000-line p95 44,832.029 → 39,768.725 µs, with 9/9 tail samples overlapping GC both times; flag rejected for production. | Allocation/GC variance remains in both versions; a heap/retention trace is required to justify a different data shape or cache policy. |
| Rule dispatch, allocation and unclassified predictor work | 7.95% / 8.38% | Round-one exact-pair cache and declaration gates retained. No new unsafe text-only shortcut. | Cannot skip pending rules solely because the most recent edit is in trivia: the original baseline delta may still imply hunks. Finer sampling can identify any substantial residual bucket. |
| Harness and other sampled time | 6.70% / 4.34% | Separated from predictor attribution, not treated as removable engine cost. | Clock/profiler overhead, engine/runtime scheduling and input setup affect measurements. Chrome input-to-paint and rendering were not measured. |
| Main-thread placement / worker IPC | Not in synchronous profile | C rejected for production: 1,000-line median 7,382.461 µs direct vs 8,392.131 µs end-to-end worker; latter frees compute time on caller. | Offloading cannot remove the computation and needs result transfer/versioning and an undo-safe final acceptance path. A browser trace could still justify selectively offloading large documents. |

## Round 3 — compiler reuse and allocation

On Node 24.24.0 with the lockfile installed:

```sh
BENCH_CPU=1 npm run --silent perf:audit
```

The audit reconstructs the round-two source and experimental variants from the supplied patches, without Git history. It compares every hunk field and syntax issue count against the original predictor for the same 1,537 edits, then runs each round-three variant five times in separate pinned processes, alternating variant order. The default report contains all rows with median, mean, p95, per-run p95s, throughput and bundle bytes; GC overlap, allocation sampling, and worker/CPU profiles run separately so instrumentation does not affect the primary timing runs. Add `-- --history` to also benchmark previous rounds. A standalone production run is `BENCH_JSON=1 taskset -c 1 node scripts/bench.mjs` after building.

### What reuse means in this compiler

The previous program is supplied to the TypeScript 5.9.3 implementation for successive large documents on the same anchor. It is a real compiler reuse path: the compiler compares its roots/options and calls `tryReuseStructureFromOldProgram` to reconcile source files. However, `getTypeChecker` initializes a checker per new program, and `initializeTypeChecker` visits every source file. The binder skips a source file when it already has `locals`, not when one of its statements was reused. A changed single document is one new source file, including when its parser reused most statements. The only other root is the fixed two-interface mini-lib, whose bound source file is already shared without `oldProgram`. The locked compiler’s language-service implementation itself calls `createProgram` with `oldProgram: program` and then `program.getTypeChecker()` for changed versions; adding a language-service wrapper with these same roots does not introduce statement-level checking. These are properties of the compiler version and this host, not assertions about multi-file TypeScript projects.

### Decisions and failure modes

| Candidate | Goal and problem | Why this design | Risk and remedy |
|---|---|---|---|
| Previous program (`round3-program.patch`) | Avoid rebuilding project structure and semantic state on repeated large edits; prior checker/binder/object matching represented 31–32% of sampled time. | Use the compiler-supported invalidation path, keeping at most one previous program and never passing it between anchors or into small files. | Holding the program pins its checker and source graph until the next prediction. Do not retain it if there is no measured win; never force old symbols or reuse a checker after changing its source. Partitioning arbitrary pasted source would change module/scope semantics without a separate equivalence proof. |
| Direct annotated initializer (`round3-context.patch`) | Skip contextual resolution for object literals directly initialized as the target interface; leave the general checker path for nested, inferred and generic applications. | Require a direct initializer, a reference without explicit type arguments, and the compiler-resolved declaration symbol, not a name comparison. | A successful corpus does not establish equivalence for all contextual typing, merging, defaults, and invalid programs. Reject unless it consistently wins on the target tail; keep the general checker as the reference. |
| Canonical boolean literal spelling (`round3-alloc.patch`) | Avoid allocating a TypeScript printer, writer and type-node graph per boolean placeholder. A sampling run identified these stacks under `defaultFor`; a large field addition reaches that code once per matching object. | Only bypass formatting for the two exact canonical objects exposed by the checker (`getFalseType` / `getTrueType`). Keep the old formatter for all other BooleanLiteral-flagged representations, and preserve earlier enum/union logic. No cross-edit type state. | If another representation appears after a compiler upgrade, it falls back to the formatter. Re-run parity and explicit `true`/`false` tests before changing the compiler. Heap estimates are not live or retained heap, and do not by themselves prove lower p95. |

### Five-run adoption check

CPU 1, Node 24.24.0, 160 samples per distinct-edit row per process. Values are median-of-five **median / p95 in µs**. The audit printed `Matched all hunk fields and syntax diagnostics on 1537 edits for each of 5 candidate(s)` (round one, round two, both rejected round-three experiments, and the kept final source). All three prototypes independently ran `npm run check` with 61 tests; the final source with the two literal tests ran 63.

| Workload | Round two | Previous program | Annotated initializer | Canonical boolean (final) |
|---|---:|---:|---:|---:|
| Interface field | 795.783 / 3,791.714 | 812.751 / 4,016.975 | 807.223 / 3,763.067 | 847.033 / 3,818.873 |
| Function signature | 622.298 / 2,323.610 | 649.047 / 2,557.445 | 616.051 / 2,368.198 | 647.610 / 2,754.028 |
| Parameter rename | 535.841 / 3,705.209 | 555.569 / 4,845.110 | 534.589 / 3,841.760 | 558.775 / 4,429.139 |
| Union & switch | 254.269 / 2,191.635 | 262.682 / 1,900.421 | 258.479 / 2,024.871 | 255.214 / 1,755.733 |
| Property rename | 355.551 / 2,557.232 | 365.741 / 2,099.082 | 353.967 / 2,510.588 | 374.802 / 2,499.103 |
| 20-keystroke burst | 6,471.436 / 41,358.645 | 6,714.053 / 38,094.326 | 6,278.450 / 39,346.125 | 6,628.978 / 42,180.244 |
| 1,000 lines | 7,172.459 / 16,799.138 | 7,149.963 / 15,984.967 | 7,116.860 / 13,555.651 | **6,302.509 / 16,432.962** |
| 3,000 lines | 30,101.801 / 41,195.441 | 30,106.921 / 39,982.693 | 25,961.017 / 37,381.899 | **22,690.438 / 40,263.590** |
| Exact repeat | 0.419 / 0.739 | 0.408 / 0.745 | 0.430 / 0.731 | 0.433 / 0.755 |
| Identical input | 0.106 / 0.211 | 0.111 / 0.208 | 0.117 / 0.196 | 0.118 / 0.202 |

| 1,000-line p95 | Median of five (µs) | Min–max (µs) |
|---|---:|---:|
| Round two | 16,799.138 | 16,457.514–19,423.457 |
| Previous program | 15,984.967 | 13,331.213–22,972.114 |
| Annotated initializer | 13,555.651 | 13,109.786–29,889.501 |
| Canonical boolean (final) | 16,432.962 | 15,371.864–20,028.945 |

- **Reject previous program.** The 1,000-line median changed by only 0.31%, and 3,000-line median was flat. The overlapping 1,000-line p95 ranges and higher worst observed p95 do not justify pinning a prior checker. A separate exploratory allocation sample with the previous program still found 234,622,104 sampled bytes in `createTextWriter ← defaultFor`; compiler reuse did not remove that path.
- **Reject the contextual shortcut despite its lower median p95.** An extra parity check found an actual behavior change outside the 1,537 edits. Use baseline `interface Item<T> { count: number }\nconst item: Item = { count: 1 };` and add `; active: boolean` after `count: number`. The baseline has no syntax issues, but omits a required type argument; round two returns no hunks, while the shortcut emits an insertion at offset 82. Try this case side by side when revisiting any syntactic subset; using the symbol alone is insufficient.
- **Keep canonical boolean formatting.** The two large medians fell **12.1% / 24.6%**, and median 1,000-line p95 fell **2.18%**. That p95 result is not a universal guard: the final worst run is 605.488 µs higher, and several small-workload medians and p95s also increased. Even the unaffected 1,000-line parse-only control varied (4,864.837 → 4,623.560 µs median), so the harness cannot assign every small difference to the product change. In separate GC-instrumented runs, 1,000-line p95 increased 17,325.248 → 19,011.302 µs while GC-overlapping samples fell 27/160 → 17/160; tail overlap was 7/9 → 9/9. Do not treat fewer allocations as a guarantee of less tail latency.
- **Allocation evidence.** Heap sampling uses 16 KiB intervals including allocations later collected by minor/major GC, after 30 warmups for 160 predictions. Profile estimates fell from **1,590,069,696 to 1,047,089,848 bytes** (34.15%); `createTextWriter ← defaultFor` and `typeToTypeNodeWorker ← withContext2` went from 234,159,480 and 180,342,320 bytes to outside the 16 largest stacks. Attribution is sampled and aggregate, not exact allocated or retained heap. The product skips only canonical literals, not general type formatting.

Final production JavaScript: **665,293 raw / 221,466 gzip bytes initial**, unchanged; **3,610,111 raw / 1,035,516 gzip bytes lazy**, +89 / +58 bytes. On the pinned large fixtures the final distinct edit still costs **6,302.509 / 22,690.438 µs** against round one's original 100× budgets of **279.533 / 935.118 µs** (from the historical baseline run). Eliminating even the entire final checker bucket in a conditional percentage calculation would not approach 100×. It is not possible to prove an absolute latency lower bound from sampled stacks or finite benchmarks.

### Final per-hot-spot summary

Shares are sampled CPU-profile duration in separate 1,000-/3,000-line runs of the final source. The table closes the measured engine candidates; it does not claim to measure browser input-to-paint or exhaust all possible designs.

| Hot spot | Final share | Measured decision | Remaining work required for equivalent output |
|---|---:|---|---|
| Current parser and change range | 11.67% / 10.78% | Kept incremental TypeScript parsing on localized large edits. Round-two 1,000-line five-run p95 fell 50,981.950 → 20,558.931 µs. | With only two strings, finding the change range can require inspecting the full input; a replaced span still needs TypeScript syntax and offsets. A lexer-only parse is not equivalent to the checker and diagnostic contract. |
| AST indexing and interface grouping | 7.42% / 9.27% | Kept identity reuse of unchanged statements; 3,000-line A→B screen 53,093.87 → 36,510.12 µs median. | Source order, changed declaration paths, merges, and affected candidate positions still have to be represented, regardless of indexing layout. |
| Program creation and diagnostics | 1.33% / 0.63% | Rejected old-program retention after direct compiler prototype. | Distinct invalid documents still need the exact syntax count. No public statement-granularity invalidation path in this single-file compiler host. |
| Checking, binding and object matching | 37.88% / 32.73% | Rejected field-type cache in round two, old program for negligible median payoff, and contextual shortcut for a concrete parity discrepancy. | A change to an interface, a type alias or an enclosing scope can change matches across unrelated-looking statements. The remaining checker must resolve these dependencies rather than infer them solely from syntax identity. |
| Hunk formatting | 11.39% / 11.18% | Kept canonical boolean fast path; rejected caching context-sensitive defaults indiscriminately. | For N suggestions the API produces N concrete ranges, replacement texts, IDs and reasons. Removing formatting work for context-sensitive enums or generic values must not change those results. |
| GC and memory churn | 13.56% / 22.16% | Kept allocation reduction above; rejected V8 young-generation tuning as a product fix. | The API allocates results and the compiler owns source/binder state; sampled overhead is runtime- and workload-dependent, not a guaranteed floor in microseconds. |
| Dispatch, allocation and unclassified work | 9.98% / 8.89% | Kept declaration gates and exact-pair cache; no wholesale trivia-only skip. | Hunks from the original baseline delta must survive a later trivia edit. Result isolation currently requires independent hunk records even on cache hits. |
| Harness and other sampled time | 6.78% / 4.37% | Excluded from predictor optimization claims. | Includes clock, profiler, runtime and scheduling effects; benchmark differences do not identify browser rendering costs. |
| Main-thread placement / IPC | Not in the sync profile | Worker still rejected for this synchronous path: 1,000-line median 6,994.015 µs direct vs. 7,839.112 µs worker end-to-end. | Offloading moves work, does not remove it, and needs edit-version and accept/undo synchronization. No browser responsiveness or rendering claim follows from the Node measurements. |
