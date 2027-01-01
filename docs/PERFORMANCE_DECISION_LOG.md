# NextEdit performance decision log

## Goal and verdict

Generate the same context-aware TypeScript suggestions for distinct edits, avoid repeating work on identical requests, and let the editor start without waiting for the compiler. **100× was measured for exact replay, not distinct edits or the browser.** An exact cache hit and computing a new suggestion are different workloads. There is no claim that the remaining hot spots are irreducible, or that all worthwhile designs have been tried.

## Reproduce

With Node 24.24.0, npm 11.21.3, TypeScript 5.9.3 (locked), Git, and an available logical CPU:

```sh
npm ci
npm run check
BENCH_CPU=1 npm run --silent perf:audit
```

- `-- --history` adds the reconstructed pre-optimization, round-one, round-two and round-three engines, the older rejected prototypes, and paired GC configurations. It rebuilds the historical app bundles and profiles the round-two and round-three engines in addition to the current engine. `-- --bundles-only` just rebuilds the four historical apps. Package contents suffice; these reconstructions require no Git history or network after dependency installation.
- `-- --quick` is a parity and wiring check, not a performance sample. `-- --structural` adds moving/editing a declaration and broad source-replacement workloads. Run separately from the historical comparison; these rows add compiler and GC activity to the process.
- `BENCH_JSON=1 taskset -c 1 node scripts/bench.mjs` is a one-process snapshot using the current built `dist/`. `BENCH_SKIP_BUNDLE=1` excludes bundle sizes when benchmarking only an engine. Omit `BENCH_CPU` and `taskset` on non-Linux systems.

The legacy suite uses fresh processes per variant, 30 warmups and 160 timed samples per workload or 1,600 for repeat/no-op. A burst is 20 calls. Each workload is timed with input preparation outside the measured interval. Throughput is 1,000,000 divided by mean microseconds; p95 uses nearest rank. Report the median across process medians or process p95s and the corresponding min–max observed across processes, not a single run. No fixed “within noise” tolerance is asserted: evidence includes paired directions, absolute magnitudes, ranges, unaffected controls, correctness and allocation profiles. The ordinary large-file rows trigger edits once and vary only a trailing comment before each timed call; this is favorable to valid incremental reuse, not representative of every keystroke, a cold edit, large paste, general refactor or browser input-to-paint.

The first review and local follow-ups used Ubuntu 22.04.5 LTS, Linux 6.8.0-1060-aws, x86-64 Intel(R) Xeon(R) Processor under KVM (four guest logical CPUs), Node 24.24.0, npm 11.21.3 and TypeScript 5.9.3. The second reviewer reported the same guest software and generic virtual CPU model but eight guest CPUs. This does not identify the physical host. Unless noted, all series are pinned to logical CPU 1; pinning does not isolate VM scheduling or normalize JIT/GC behavior.

## Historical comparison (independent five-run repeat)

This replaces the original Round 1 single-run claims and the earlier historical timing tables. It is the reviewer's `perf-history.json` at main `3a7d2d6`, CPU 1; archive `compare-history.log` compares it with the old figures. Each cell is **median µs [min–max of run medians]**. The intermediate unpublished Round 1 snapshots were not retained; their individual speedup claims are withdrawn rather than attributed to stages that cannot be replayed precisely.

| Workload | Original | Round 1 | Round 2 | Round 3 |
|---|---:|---:|---:|---:|
| Interface field | 866.228 [797.096–888.326] | 764.418 [675.923–1115.801] | 733.335 [685.807–870.558] | 701.089 [688.658–831.020] |
| Function signature | 630.318 [625.276–649.316] | 580.102 [548.131–650.531] | 584.465 [562.575–616.044] | 569.009 [551.103–611.814] |
| Parameter rename | 449.305 [428.088–558.318] | 497.156 [487.472–517.518] | 485.868 [373.485–522.957] | 496.839 [471.520–541.454] |
| Union & switch | 328.636 [311.108–372.904] | 244.322 [227.808–284.204] | 239.385 [238.655–275.488] | 235.385 [232.113–240.061] |
| Property rename | 438.646 [410.894–490.405] | 329.079 [324.819–375.789] | 332.493 [322.457–344.108] | 319.673 [310.406–342.760] |
| 20-keystroke burst | 7249.846 [7026.269–7644.116] | 6105.940 [5576.256–6748.323] | 6413.599 [5643.611–7505.224] | 5831.536 [5700.872–6437.078] |
| 1000 lines / prediction | 27638.772 [26680.324–30877.704] | 14513.516 [12962.080–16531.079] | 7044.950 [6618.881–7948.887] | 6131.302 [6044.720–6571.551] |
| 1000 lines / parse only | 4659.315 [4297.018–4979.896] | 4694.001 [4451.954–4956.918] | 4746.909 [4232.954–5038.645] | 4618.855 [4272.377–4849.926] |
| 3000 lines / prediction | 90575.788 [85529.007–94039.606] | 57508.765 [54057.516–63620.069] | 29611.144 [27159.856–46795.782] | 21400.223 [20150.203–25732.679] |
| 3000 lines / parse only | 15402.747 [15065.180–16062.682] | 15354.702 [14655.937–18663.839] | 14531.389 [14298.769–29053.302] | 14128.246 [13575.758–15231.353] |
| Repeat exact pair | 321.397 [301.425–416.862] | 0.419 [0.390–0.475] | 0.409 [0.385–0.853] | 0.406 [0.385–0.422] |
| Identical input | 0.147 [0.137–0.176] | 0.112 [0.104–0.120] | 0.113 [0.088–0.257] | 0.105 [0.093–0.107] |

- Mixed-suite parameter rename was slower in Rounds 1 and 2 (see the historical table); discard the original single-run speedup. In the second auditor’s separate 400-sample isolation series, Rounds 1 and 2 improved the median against the original, but Round 2 p95 again exceeded Round 1. These are different workload arrangements.
- Round 2 1,000-line p95 improved directionally: **15,767.067 µs [13,590.295–24,810.943]**, below the original **41,906.400 [39,134.459–58,312.803]** and Round 1 **35,790.543 [27,791.087–48,083.776]** in this comparison. In the second auditor’s replay, Round 2 **15,920.565 [14,125.560–80,719.544]** vs. Round 1 **50,346.688 [29,766.327–184,054.333]** still improved centrally but had overlapping ranges.
- The second auditor’s replay of incremental-only parsing, statement-index reuse and field-type caching again favored statement reuse over the other candidates for the large-file medians; the incremental-only vs. reuse difference was small at 3k. Compare the three screens with `--history`, not with the parser-only controls.
- The `--max-semi-space-size=64` p95 improvement remains withdrawn. In the second auditor’s five-pair, CPU-1 instrumented replay of the Round 1 1k workload, default p95 was **41,074.299 µs [40,189.227–127,991.960]** vs. **51,321.723 [44,151.049–96,892.643]** with the flag. The flag was faster in only one pair. GC overlap is correlation, not a demonstration that GC caused all slow samples.
- Round 2 → Round 3 canonical-boolean median gains reproduced directionally, not to identical percentages. In the second historical replay the 1k p95 direction reversed. Heap samples describe allocations (including collected allocations), not retained memory or a stable percentage reduction.
- The parser-only rows are controls, not a per-prediction phase breakdown. A full parser at the observed cost alone exceeds the 100× budget for those stress cases, but localized revisions no longer necessarily perform a full parse. Sampled CPU percentages and arithmetic from historical timings are not hardware-independent bounds.

## Decisions from rounds 1–3

| Decision and goal | Problem / evidence | Why this approach | Possible problems and remedy |
|---|---|---|---|
| Keep one indexed baseline. | The same anchor was parsed and walked again on each distinct request. | Key by exact text; do not bind or incrementally update the retained baseline. | Alternating anchors miss; measure hit rate and retention before considering a per-editor bounded cache. |
| Consolidate AST traversal. | Separate rules repeated structural walks and allocated declaration paths. | Pre-order traversal preserves order and function-local resolution. | Eager candidate arrays still cost allocation; see lazy-index experiment below. Any index change needs order and scope parity. |
| Gate checker creation on declaration deltas. | Unchanged interfaces, aliases and signatures do not need their semantic rules. | Compare syntax structures before requesting the checker; never skip just because the last edit is trivia. | Pending hunks may originate earlier; retain comparisons with the stable anchor and supplement with targeted rule tests. |
| Exact replay and no-op bypass. | Repeated requests previously recomputed; large exact-repeat win independently replicated. | Key on both strings, preserve syntax count, copy flat hunks in and out, and never reuse LLM history/settings. | Cache pins one pair and performs copies; verify hit rate and isolation. Equal invalid inputs intentionally report zero issues, as before. |
| Retain TypeScript's line-map lookup. | There is no whole-document newline split per hunk to remove. | Preserve offsets and indentation rule behavior. | Backward scans on very long lines can still cost time; profile actual line distributions before adding another index. |
| Load compiler after editor startup. | A static entry import moved the compiler into initial JavaScript. | One shared import then synchronous Tab; revision gating ignores stale predictions. | First suggestion can wait; the lazy compiler still downloads and runs. A missing chunk needs retry or reload; measure browser editor-ready and first-hunk times separately. |
| Incrementally parse large, localized edits. | Large files were fully reparsed on every distinct string. | Reuse TypeScript's tree via a minimal UTF-16 change range; fall back on wide changes, small files and new anchors. | Tree nodes and positions can be mutated; keep baseline independent, compare against a full-parse control on moving scopes, invalid edits, Unicode/CRLF and undo-like edits. |
| Reuse indexes of unchanged top-level statements. | Incremental parse alone still traversed each unchanged statement. | Cache by actual statement identity; aggregate in source order and rebuild keys/positions after moves. | Retention or cold-file overhead; use weak keys and keep one pass on small files; never cache binding state by syntax identity alone. |
| Reject synchronous-path worker offloading. | Worker round trips cost more end to end on the benchmark, even though they can free the caller thread. | Exercise real transfer separately; no worker shipped. | Node IPC is not browser paint. A browser-only responsiveness change must handle request versions and synchronize final Tab/undo, then be measured in Chromium. |
| Reject per-interface type cache. | The call-site cache for `getTypeAtLocation` did not show stable large-edit wins. | Prototype shared only field types and retained per-object behavior. | Extra map work and location-dependent defaults; do not cache values that depend on object scope or enum spelling. |
| Reject retaining the previous `ts.Program`. | Median was effectively flat on 1k/3k, with inconsistent tail wins. | Exercise TypeScript 5.9.3's supported `oldProgram` path. It shares program structure but initializes a checker per new program; the binder skips only a source file with `locals`. The editable file is changed as a whole even if statements are reused. The only other source is the unchanged mini-lib; the language service also calls `createProgram` with `oldProgram`. | Retaining the checker pins the prior graph; leave it out. Splitting arbitrary pasted source would need a separate scope/module-equivalence proof. |
| Reject bypassing contextual typing for direct annotated initializers. | Lower tail but wrong prediction for `interface Item<T> { count: number }\nconst item: Item = { count: 1 };` with a newly required field; the missing generic argument suppresses matching in the reference. | The shortcut checked the symbol, which was insufficient without contextual resolution. | Keep the general type-checker path; include invalid-semantic cases when checking any future subset. |
| Keep canonical boolean formatting. | The TypeScript type printer allocated a writer and transient nodes per boolean default. | Bypass it only for the exact checker `getTrueType()` / `getFalseType()` objects; retain printer fallback for other representations. | Compiler changes need parity checks. Reviewer's extended check and local repeat matched 70 cases, 105 hunks, and all 69 canonical spellings; allocation sampling is not retained heap or guaranteed p95. |

## Independent audit follow-up

### Correctness fixes

1. **CRLF Tab acceptance at EOF.** The supplied model-reply repro produced `RangeError: Selection points outside of document`; the LF control succeeded. CodeMirror's change normalizes CRLF, so the raw model string length places the cursor too far. Use the applied change's mapping from the old hunk end with right association, only when there is no next hunk. The supplied repro after the fix printed `Editor: accepted model CRLF hunk at EOF correctly.` Unit coverage checks LF and CRLF content and caret positions. Risk: next-hunk navigation must still use its mapped start; preserve the existing preference.
2. **Shadowed array names.** Running the supplied source/controls with automatic ambient types disabled (to match the app's strict regression harness) reproduced TS2353 only after the unrelated hunk was applied; the pre-accept code compiled and changing the shadowing name was the negative control. The fallback now checks that the resolved symbol includes a declaration from the predictor's standard-library stub. This excludes lexical lookalikes without rejecting global augmentations of the library symbol; contextual matches and `T[]` are still handled separately. The exact reviewer fixture now has zero diagnostics and zero hunks in both parse paths. Strict compiler regressions cover standard and globally augmented `Array` and `ReadonlyArray` and negative namespace-shadowed versions. If a legitimate alias needs more support, add a contextual matching case rather than restoring the spelling-only fallback.

### Coverage and scope

The 1,537 historical edits remain unchanged. The additional 1,130-revision full-parse control (whose edit corpus comes from the independent reviewer) uses separate module instances, disables incremental parsing and exact replay in the reference, and exercises 226 revisions each at 16, 24, 40, 1,000 and 3,000 lines. It checks every hunk field, the syntax count and that each removal equals the current source slice. The original reviewer harness observed 181 incremental parses on each large fixture, with 73,739 / 263,268 statement-index hits. Neither suite proves correctness for every TypeScript input. The deliberate correction to shadowed arrays is tested separately rather than requiring equality with the original buggy behavior.

The reviewer also verified exact-cache isolation, model requests with changed history/settings, stale-request rejection and lazy loader sharing. No production changes were needed for those paths. `npm ci` in the review reported three advisories and an esbuild postinstall warning; these are existing environment/dependency findings, not part of this performance change. The Vite large-chunk warning remains. Bundle sizes describe bytes, not download, evaluation or paint times.

### Reconstructed bundles

`npm run --silent perf:audit -- --bundles-only` rebuilt historical JS assets with the lockfile's build dependencies. The four historical versions matched the published raw and gzip sizes; no historical binary or digest was compared. The audit-fixes row below is the first follow-up snapshot, not a size guarantee for future builds. The second auditor found its initial bytes unchanged and lazy bytes −1 raw / +1 gzip. Raw / gzip bytes:

| Version | Initial JS | Lazy predictor |
|---|---:|---:|
| Original | 4,296,672 / 1,264,131 | — |
| Round 1 | 665,293 / 221,467 | 3,608,783 / 1,034,871 |
| Round 2 | 665,293 / 221,466 | 3,610,022 / 1,035,458 |
| Round 3 | 665,293 / 221,466 | 3,610,111 / 1,035,516 |
| Audit fixes | 665,287 / 221,466 | 3,610,402 / 1,035,550 |

### Paired prototype results and decisions

Local CPU 1 follow-up: five rotating pairs using the reviewer’s runner (baseline includes the two correctness fixes), 160 samples per ordinary row. Each cell gives the median of run medians or run p95s, followed by the min–max across runs (µs). The VM was busy: even the unchanged 3,000-line parse control moved by a median **+74.60%** across lazy-context pairs. Treat aggregate effect sizes as descriptive, not stable estimates. In particular, the ratios of aggregate medians are not the medians of within-round ratios.

| Workload | Variant | Median [range] | p95 [range] | Faster pairs, median / p95 |
|---|---|---:|---:|---:|
| Burst | Fixed baseline | 12,255.294 [6,843.104–13,638.663] | 71,216.964 [44,469.465–76,550.756] | — |
| Burst | Field plan | 11,289.777 [10,308.496–12,071.731] | 67,771.435 [65,153.627–72,569.442] | 4/5 / 3/5 |
| 1,000 lines | Fixed baseline | 14,204.123 [7,381.178–15,163.232] | 34,428.357 [19,951.749–41,418.518] | — |
| 1,000 lines | Lazy context | 11,652.042 [6,707.788–16,841.593] | 30,532.416 [18,761.357–54,179.581] | 3/5 / 3/5 |
| 1,000 lines | Field plan | 13,543.905 [7,363.516–14,729.096] | 33,346.065 [24,177.067–47,090.896] | 2/5 / 2/5 |
| 3,000 lines | Fixed baseline | 49,966.456 [28,832.101–125,963.283] | 87,005.802 [56,100.977–230,379.306] | — |
| 3,000 lines | Lazy context | 42,743.539 [25,397.709–74,537.033] | 70,662.111 [65,208.015–146,117.433] | 3/5 / 3/5 |
| 3,000 lines | Field plan | 47,110.179 [40,322.834–55,094.178] | 77,703.914 [76,371.424–103,438.444] | 3/5 / 3/5 |

- **Keep lazy context:** It avoids the enclosing AST walk and token split when no string-literal choice can use them. The repeated large-file median signal is documented below; tails and sampled whole-process allocations differ across series. Preserve token order and scoped enum fallback; check guest/member and nonstring defaults against the parity reference if this changes.
- **Keep the field plan:** It moves selection work out of the per-object loop and stops after the first applicable required field. The initial burst benefit did not reproduce in the second auditor’s isolated test; retain the plan in the combined implementation without claiming a stable burst or tail gain. Preserve rename/removal precedence, optional-field handling, property spelling and order; do not cache destination-dependent values.
- **Reject precomputing printed field names and reasons on top of the field plan:** Reduces repeated static string construction without hoisting enum spelling or defaults. In five local CPU-2 pairs (burst plus 1k/3k only), burst medians changed **10,469.84 [8,654.16–12,668.71] → 10,570.35 [8,937.11–11,747.85] µs**, and 3k medians **41,154.72 [28,758.34–46,083.89] → 43,375.72 [39,081.37–46,316.18] µs**. Although 1k median improved in aggregate, the trade-off did not justify retaining additional eager work. Keep exact quoted/numeric property spelling if testing a narrower version.
- **Reject lazy index and chunked prefix:** Lazy indexing trades eager flattening for dispatch work and risks reordering; chunking trades an exact scan for substring comparisons and can worsen tails. Neither shows stable general benefit across runs. Keep the eager ordered index and exact UTF-16 scan; both variants retain replayable patches.
- **Leave GC policy unchanged:** Five local CPU-3 pairs of the Round 1 1k row with GC instrumentation gave default p95 **200,018.188 [169,242.463–225,307.587] µs** vs. 64 MiB semi-space **203,566.368 [167,044.536–227,571.302] µs**. The machine was running other audit processes; these absolute figures are not comparable to the reviewer's idle-series values. The ranges overlap and neither repeat confirms the old p95 win. GC overlap alone does not isolate the cause; avoid trading memory for an unsupported timing result.

Both prototypes were tested together on the historical and adversarial parity corpora. The standalone benchmark is a smoke check, not evidence of the interaction between the two changes.

### Combined engine, five-run audit

`BENCH_CPU=1 npm run --silent perf:audit` compared the correctness-only baseline with both optimizations together, alternating run order. Cells show µs as the median of five process statistics [min–max].

| Workload | Fixed baseline median | Combined median | Fixed baseline p95 | Combined p95 |
|---|---:|---:|---:|---:|
| Interface field | 859.987 [821.014–1,321.293] | 1,012.086 [827.513–1,272.690] | 4,584.993 [3,904.907–5,236.587] | 4,492.877 [3,979.150–5,401.099] |
| Function signature | 693.555 [651.058–998.161] | 748.111 [660.163–972.633] | 2,811.389 [2,724.528–3,947.013] | 3,083.103 [2,606.110–3,731.449] |
| Parameter rename | 625.294 [555.394–948.113] | 599.506 [421.816–907.258] | 4,688.741 [4,136.001–5,933.057] | 5,081.970 [3,018.628–5,881.639] |
| Union & switch | 296.639 [270.328–511.795] | 382.501 [297.226–516.439] | 2,612.479 [1,833.627–3,417.304] | 2,237.133 [1,534.138–2,912.180] |
| Property rename | 398.505 [372.033–639.103] | 500.673 [385.530–664.016] | 2,725.502 [2,585.006–3,520.456] | 2,797.286 [2,401.772–3,305.859] |
| 20-keystroke burst | 9,514.076 [9,408.165–11,499.476] | 11,056.338 [6,806.268–12,050.402] | 68,436.283 [58,063.678–74,993.708] | 68,582.831 [45,592.668–69,335.220] |
| 1000 lines / prediction | 12,861.437 [7,391.772–13,477.505] | 6,823.551 [6,402.199–12,068.926] | 31,763.265 [20,513.124–35,575.188] | 23,740.124 [20,340.929–33,618.902] |
| 1000 lines / parse only | 9,897.244 [5,377.323–10,755.971] | 5,303.044 [4,948.427–8,741.546] | 11,002.405 [6,300.907–11,567.002] | 7,645.266 [5,658.584–11,138.224] |
| 3000 lines / prediction | 45,021.674 [24,782.159–46,132.633] | 37,669.423 [23,201.856–40,939.622] | 69,494.800 [61,223.591–75,327.366] | 68,580.025 [46,258.479–73,500.373] |
| 3000 lines / parse only | 29,291.498 [17,595.681–31,495.938] | 16,698.609 [15,547.797–30,772.197] | 32,984.574 [32,268.766–57,334.758] | 31,649.789 [16,896.107–35,891.864] |
| Repeat exact pair | 0.812 [0.479–0.959] | 0.446 [0.394–0.956] | 1.105 [0.814–1.848] | 0.773 [0.730–1.212] |
| Identical input | 0.227 [0.121–0.269] | 0.128 [0.092–0.286] | 0.276 [0.224–0.614] | 0.225 [0.162–0.352] |

This earlier series is retained as an observed distribution, not a reference tolerance. In particular, it does not establish a burst or p95 gain for the combined engine. See the second audit repeat below for the contradiction and the current-engine measurements.

One-process CPU and heap profiles identify candidate work, not repeated timing or allocation statistics. Node worker round-trip median finished behind synchronous execution in both the earlier run and the second auditor’s run; neither measured browser responsiveness.

## Second outside audit of PR #8

The audit reviewed `73c790d` against `3a7d2d6`. The dispositions below distinguish observed defects, rejected candidates and open coverage. The first auditor’s historical archive matched the published 48 median/range cells at printed precision. The second auditor’s fresh historical run placed 31/48 medians inside those old ranges; only 9/48 process-statistic summaries from its current comparison fit the first follow-up’s ranges. Neither result is a statistical equivalence test. The parse-only controls also moved. Use each run’s own controls and ranges; do not use these observations as throughput guarantees.

| Finding and goal | Problem and reason for decision | Possible new problem and mitigation |
|---|---|---|
| M1: Restore safe local structural and augmented-array suggestions. | The library guard rejects valid array element intersections whose contextual type has no direct `Item` symbol. Keep the standard-library guard; when an array literal gives its item an intersection contextual type, match a constituent by the edited declaration’s symbol. Reject the new match if another constituent constrains a changed field or has an index signature; otherwise a wrapper with, for example, `active?: string` could receive an incompatible boolean default. The new match also recovers qualified and aliased augmented arrays. The reviewer matrix, retaining the original guard-only variant as a control, improved from 69 to 75/84 expected counts, with no introduced TypeScript diagnostics. | Do not infer a dependency’s semantics from its imported name or an argument’s spelling. The public API takes two strings and its compiler host supplies only the editable file and mini-lib. An omitted import could define `Foreign<T> = T[]` or `Foreign<T> = { count: number }[]` for the same `[{ count: 1 }]` input; applying an `active` default is valid only for the former. The two imported array-wrapper regressions and six other missing imported-alias edits remain. Keep local-shadow and overlap controls and require versioned project sources plus true positive and negative imported controls for future project support. Reverting the guard alone restored eight invalid suggestions. |
| M2: Keep model edits well-formed UTF-16. | The reviewer split the rocket surrogate pair or inserted a lone surrogate; redo then replayed the corrupt edit. Reject a response if either endpoint splits a pair or the insert contains an unpaired surrogate. The model-provider fallback remains AST, so none of those changes reach history. | Do not use code-point indexing for CodeMirror offsets, reject valid paired insertions, or silently replace payload bytes. Test both split endpoints, both lone-surrogate classes and an astral replacement. Grapheme clusters remain outside this UTF-16 guarantee. |
| L3: Restore the accepted caret on redo without changing undo. | Stock CodeMirror redid the correct text but used a different caret in 57 of 111 accepts. Store the caret as an inverted history effect on ghost acceptance. The editor’s keyboard and native redo paths use the recorded caret if present; history retains control of document changes and undo. The adapted reviewer matrix verified 111 accepts, undos and redos across 75 cases, with both malformed inputs rejected. | Do not overwrite the caret for ordinary history entries. If a non-history document edit remaps an entry, discard its stored caret rather than treating an old offset as valid; use stock behavior. Keep multiline and repeated-redo controls. Raw CodeMirror redo commands used outside the editor’s bindings still use CodeMirror’s selection policy. |
| L3: Account for the eleven previously missed valid edits. | Four qualified/aliased augmented-array cases now work via M1. The six imported cases need project sources; the namespace-qualified type rename still lacks a rule for qualified names. Neither is covered by the existing single-source lexical rename guarantee. | Treat a qualified rename as a separate rule that validates the owning namespace and candidate export before changing a reference. Do not enable spelling-only rewrites. A project-wide rename must also account for other files and aliases. |
| L1: Investigate Property rename p95 without changing semantics. | Two five-pair reviewer comparisons show a tail signal, but the fixture does not use new default rendering and the lazy-context-only control also moved. The ten-round local comparison did not reproduce the magnitude. A scratch plan that skips unused add/removal allocations on rename and hoists the old name had mixed results (below); no causal attribution or production timing fix is justified. | Keeping the existing path leaves a possible measurable tail cost. Revisit with a representative trace, a matched small-workload control and engine-level GC/JIT evidence rather than interpreting a selected p95 as causation. |
| L2: Report reproducible ranges and what was compared. | Keep older ranges as historical observations, separate the fresh reviewer and local comparisons, and report per-pair distributions and byte counts without claiming binary identity. Retain the exact-repeat distinction and list which engines are profiled. | Build-size equality is not binary identity, scheduled VMs differ, and samples are not true latency bounds. Rebuild with the lockfile, use the same CPU and method when comparing, and compare archived artifact bytes if identity matters. |
| L4: Evaluate explicit cached-hunk copies. | Copy the nine fields explicitly to reduce exact-hit overhead while preserving object isolation. The reviewer’s exact-hit improvement was sub-microsecond and the distinct Property rename median worsened in all five pairs. Retain spread copies rather than treating exact-hit performance as a general win. | An explicit projection could silently omit new fields. Require cache mutation/field coverage if revisited. The original performance fixture is replayable in the audit. |
| L4: Evaluate direct index-list append calls. | Remove dynamic list dispatch and iterator overhead while retaining source-order appends. The auditor’s large medians improved slightly but tails worsened; a small-file control also moved even though it uses a different path. Keep dynamic iteration. | A manual list can omit new index categories and reorder nodes. Regenerate/verify the list against the full-parse parity reference before revisiting. The prototype is replayable in the audit. |

### Reviewer repeat and targeted local tail investigation

Cells are µs medians of process statistics [observed min–max], or medians of within-pair percentage changes [observed min–max]; negative is faster. Auditor rows are five fresh CPU-1 pairs from `r2-paired-pre-post.json`, `perf-audit.json` and `r2-paired-prototypes.json` in the second audit. Local rows use ten rotating fresh-process rounds on CPU 1, with only Parameter rename (control) and Property rename (target), 30 warmups and 160 samples per workload; their absolute timings are not comparable with the twelve-workload run.

| Comparison / workload | Median µs, baseline → candidate | Paired median % | p95 µs, baseline → candidate | Paired p95 % |
|---|---:|---:|---:|---:|
| Auditor: pre-PR → PR #8, Property rename | 340.436 [337.684–360.069] → 331.782 [318.324–409.535] | -1.920 [-7.856–19.331] | 1,878.926 [1,767.335–2,095.265] → 2,145.375 [1,783.631–2,355.988] | 14.883 [-14.873–31.577] |
| Auditor: fixed → combined, Property rename | 351.618 [326.335–377.777] → 341.818 [323.807–360.818] | -0.811 [-4.489–-0.265] | 2,119.610 [1,456.290–2,293.312] → 2,191.382 [1,951.787–2,441.627] | 15.192 [-14.422–42.496] |
| Auditor: field plan, burst | 5,954.254 [5,832.260–6,535.507] → 5,961.885 [5,691.326–6,178.728] | 0.425 [-12.917–3.105] | 34,399.848 [33,859.668–40,148.112] → 36,744.407 [35,313.176–39,531.559] | 6.632 [-8.478–11.725] |
| Auditor: combined, burst | 5,954.254 [5,832.260–6,535.507] → 5,983.952 [5,763.249–6,650.980] | 0.499 [-3.085–1.767] | 34,399.848 [33,859.668–40,148.112] → 38,280.226 [37,047.950–42,719.284] | 10.071 [4.706–20.572] |
| Auditor: combined, 1k | 6,234.527 [6,083.777–6,402.186] → 5,565.378 [5,369.298–6,005.114] | -11.744 [-13.071–-3.680] | 15,669.028 [15,274.111–18,431.769] → 16,879.386 [16,376.587–19,006.913] | 6.848 [-8.422–16.949] |
| Auditor: combined, 3k | 21,336.660 [20,897.021–32,962.433] → 18,161.228 [17,859.399–19,352.666] | -16.037 [-45.381–-9.189] | 37,989.399 [33,086.433–66,727.175] → 37,457.158 [33,569.789–37,671.692] | -1.792 [-49.691–13.594] |
| Auditor: lazy context, 1k | 6,234.527 [6,083.777–6,402.186] → 5,694.059 [5,474.684–5,796.859] | -8.669 [-11.405–-6.917] | 15,669.028 [15,274.111–18,431.769] → 16,051.225 [14,447.514–17,623.323] | -3.809 [-11.969–15.380] |
| Auditor: lazy context, 3k | 21,336.660 [20,897.021–32,962.433] → 19,192.748 [18,553.722–20,068.269] | -11.429 [-41.774–-5.945] | 37,989.399 [33,086.433–66,727.175] → 34,697.609 [33,102.920–36,779.409] | -3.569 [-48.001–2.148] |
| Local: pre-PR → PR #8, Property rename | 741.531 [670.710–1,114.484] → 747.737 [681.581–1,130.592] | 2.031 [-23.917–8.864] | 3,659.245 [2,907.571–5,440.232] → 3,787.338 [2,839.356–8,718.317] | 1.126 [-23.324–88.635] |
| Local: rename-plan only, Property rename | 747.737 [681.581–1,130.592] → 772.343 [681.612–1,020.607] | 0.581 [-12.118–42.755] | 3,787.338 [2,839.356–8,718.317] → 3,735.277 [2,593.262–6,338.388] | -7.404 [-52.998–26.262] |
| Auditor: hunk copy, exact hit | 0.397 [0.378–0.437] → 0.336 [0.295–0.355] | -13.402 [-25.693–-12.698] | 0.688 [0.448–0.788] → 0.435 [0.379–0.614] | -22.081 [-44.622–-12.121] |
| Auditor: hunk copy, Property rename | 343.515 [338.470–393.430] → 371.912 [347.659–422.580] | 7.409 [2.715–19.232] | 1,946.816 [1,799.125–2,359.858] → 2,006.427 [1,671.808–2,164.355] | -7.077 [-14.977–15.797] |
| Auditor: index merge, 1k | 5,564.130 [5,401.569–5,669.644] → 5,359.266 [5,197.860–5,509.370] | -2.436 [-8.321–0.764] | 15,770.215 [15,238.462–18,935.182] → 18,171.446 [15,328.166–19,424.021] | 9.766 [-2.803–15.630] |
| Auditor: index merge, 3k | 19,088.784 [17,811.494–19,706.867] → 18,570.570 [16,942.924–20,210.769] | -2.715 [-12.604–11.254] | 35,940.876 [31,719.270–43,905.338] → 37,453.922 [30,215.375–40,149.758] | 7.798 [-31.181–26.578] |

The combined large-file median direction reproduced. The earlier field-plan burst, combined burst and combined 1k p95 gains did not reproduce in the reviewer’s isolated comparison. That comparison is not the direct pre-/post-PR test. Neither the observed range nor the sampled allocations establish that further improvements are impossible.

To replay the targeted rename screen without Git history, copy `src/engine/predictor.ts` into `src/engine/` in a scratch directory with access to the same `node_modules`. Reverse `audit-r2-array-wrapper.patch` there to get the PR #8 engine. On one copy, reverse `audit-field-plan.patch`, `audit-lazy-context.patch`, and `audit-fixed-array.patch` in that order to get the pre-PR engine. On another PR #8 copy, apply `audit-r2-rename-plan.patch` to get the rejected prototype. In the repository root, use `BENCH_PREDICTOR=/absolute/scratch/src/engine/predictor.ts BENCH_JSON=1 BENCH_SKIP_BUNDLE=1 BENCH_ONLY='Property rename|Parameter rename' taskset -c 1 node scripts/bench.mjs` for each variant in ten rounds. Start each round with the next variant in the pre-PR, PR #8, prototype cycle.

### Current engine versus PR #8

The local CPU-1 full audit ran five fresh processes per engine, reversing variant order every round. Here `auditR1` is the PR #8 predictor, reconstructed by reversing the array-wrapper patch, and `final` is the Round 2 audit fix. The timings exercise the engine, not editor redo or the model backend. Cells are µs, as median of process statistics [observed min–max].

| Workload | PR #8 median | Final median | PR #8 p95 | Final p95 |
|---|---:|---:|---:|---:|
| Interface field | 869.443 [839.911–978.140] | 948.812 [770.357–1149.887] | 4838.032 [4171.069–5186.080] | 4339.183 [4240.126–14940.871] |
| Function signature | 695.310 [646.909–778.054] | 716.636 [624.714–1329.598] | 3071.137 [2670.344–3653.547] | 3316.818 [2603.610–9259.696] |
| Parameter rename | 608.006 [562.799–648.112] | 663.553 [578.922–827.396] | 4874.652 [4499.581–10520.263] | 5292.473 [4516.703–8452.468] |
| Union & switch | 298.004 [267.503–313.232] | 315.105 [262.209–356.083] | 2174.980 [1493.279–5379.149] | 3211.803 [1816.185–3386.450] |
| Property rename | 414.576 [387.658–420.122] | 415.153 [359.604–449.449] | 2823.141 [2596.185–3102.363] | 2759.001 [1923.085–3541.421] |
| 20-keystroke burst | 7847.952 [7063.332–9112.056] | 7836.240 [6511.679–8746.520] | 48241.465 [43755.764–64521.336] | 59668.262 [42579.172–60985.734] |
| 1000 lines / prediction | 6745.357 [6169.636–7675.559] | 6589.537 [6537.454–6914.397] | 21957.442 [20651.085–29197.149] | 20135.450 [19597.566–24527.255] |
| 1000 lines / parse only | 5623.567 [5272.051–5913.780] | 5387.172 [5190.771–5717.166] | 8791.382 [6272.550–16523.751] | 6630.606 [5540.115–16018.132] |
| 3000 lines / prediction | 25387.967 [23336.288–32525.859] | 24988.339 [23687.567–27608.327] | 64612.700 [46308.771–64732.469] | 54515.962 [45984.858–58862.304] |
| 3000 lines / parse only | 17432.734 [16702.694–19269.677] | 17249.922 [16032.352–18207.585] | 22131.639 [18009.942–36395.950] | 21643.226 [17558.779–30912.686] |
| Repeat exact pair | 0.485 [0.445–0.512] | 0.453 [0.396–0.500] | 0.822 [0.817–0.834] | 0.786 [0.755–0.915] |
| Identical input | 0.127 [0.107–0.132] | 0.128 [0.099–0.145] | 0.218 [0.135–0.241] | 0.214 [0.145–0.245] |

Within-pair Property rename p95 changed by −6.771% [−25.927% to +25.443%] versus PR #8; this does not resolve the different pre-PR → PR #8 comparison. Burst p95 changed by +5.981% [−8.939% to +26.418%], while the unchanged 1k parse-only p95 moved by −16.963% [−45.647% to +28.363%]. These observed shifts do not isolate a cause. The audit matched all hunk fields and syntax counts on 1,537 edits for eleven candidates, and full parsing on 1,130 adversarial revisions for ten candidates. The current build's raw / gzip JS bytes were 665,960 / 221,689 initially and 3,610,678 / 1,035,551 for the lazy predictor.

## Remaining hot spots and evidence limits

Use the audit JSON’s CPU phase and allocation reports to see sampled work, not as stable timing statistics or lower bounds. “Keep” and “reject” apply to these implementations and workloads.

| Hot spot | Measured disposition | What the result does not rule out |
|---|---|---|
| Checker, binding and matching | Prior program: no stable win. Direct annotation shortcut: parity failure. Keep symbol-checked array fallback and conservative intersection handling. | Changed source still needs a fresh checker under the tested compiler API; a different semantic architecture is outside this comparison. |
| GC | Keep boolean printer bypass and lower-work paths; reject GC flag and field-text hoist. | Sampled bytes and GC-overlap counts are not retained heap or a causal decomposition of p95. |
| Index aggregation | Keep identity reuse; reject lazy flattening and direct list appends with mixed tails. | A measured unchanged-statement win is not a guarantee on broad replacements. |
| Object insertion and default formatting | Keep lazy context and field plan with the workload caveats above; no demonstrated rename-plan tail fix. | Remaining edit construction and checked defaults are required by existing behavior, but the implementation is not an optimality proof. |
| Exact-cache copy | Keep spread copies; explicit copy is not a general distinct-edit win. | Shape-specific or runtime changes could alter the exact-hit trade-off. |
| Edit-range discovery | Reject chunked prefix; keep minimal incremental range and full-parse fallback. | Direct editor-coordinate APIs were not part of this string-only predictor comparison. |
| Main-thread responsiveness and startup | Keep async compiler loading; Node worker transport did not improve synchronous completion in the prior audit. | Browser startup, responsiveness and worker scheduling require browser traces, not an assumption based on bytes or Node wall time. |
