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

- `-- --history` adds the reconstructed pre-optimization, round-one, round-two and round-three engines, the older rejected prototypes, and paired GC configurations. It rebuilds the historical app bundles and profiles the actual corresponding engines, rather than substituting the current app for them. `-- --bundles-only` just rebuilds the four historical apps. Package contents suffice; these reconstructions require no Git history or network after dependency installation.
- `-- --quick` is a parity and wiring check, not a performance sample. `-- --structural` adds moving/editing a declaration and broad source-replacement workloads. Run separately from the historical comparison; these rows add compiler and GC activity to the process.
- `BENCH_JSON=1 taskset -c 1 node scripts/bench.mjs` is a one-process snapshot using the current built `dist/`. `BENCH_SKIP_BUNDLE=1` excludes bundle sizes when benchmarking only an engine. Omit `BENCH_CPU` and `taskset` on non-Linux systems.

The legacy suite uses fresh processes per variant, 30 warmups and 160 timed samples per workload or 1,600 for repeat/no-op. A burst is 20 calls. Each workload is timed with input preparation outside the measured interval. Throughput is 1,000,000 divided by mean microseconds; p95 uses nearest rank. Report the median across process medians or process p95s and the corresponding min–max observed across processes, not a single run. No fixed “within noise” tolerance is asserted: evidence includes paired directions, absolute magnitudes, ranges, unaffected controls, correctness and allocation profiles. The ordinary large-file rows trigger edits once and vary only a trailing comment before each timed call; this is favorable to valid incremental reuse, not representative of every keystroke, a cold edit, large paste, general refactor or browser input-to-paint.

Both the independent reviewer and the follow-up ran on Ubuntu 22.04.5 LTS, Linux 6.8.0-1060-aws, x86-64 Intel(R) Xeon(R) Processor under KVM (four logical CPUs), Node 24.24.0, npm 11.21.3. The reviewer pinned to logical CPU 1. Follow-up core and sample settings are stated with each run. A pinned core does not isolate VM scheduling or normalize JIT/GC behavior.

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

- Round 1 parameter rename reversed: **0.904×** in the mixed suite, not the originally published 1.33×. The other demo improvements were smaller than the originally reported single-run figures. Round 2 was **0.925×** on that same workload. In an isolated 400-sample run series (different warmup/GC population), original/Round 1/Round 2 medians were **587.956 / 477.474 / 490.207 µs**, and p95 **3,747.552 / 3,147.991 / 3,080.179 µs**. Its old Round 2 p95 disadvantage against Round 1 did not reproduce.
- Round 2 1,000-line p95 did reproduce directionally: **15,767.067 µs [13,590.295–24,810.943]**, below the original **41,906.400 [39,134.459–58,312.803]** and Round 1 **35,790.543 [27,791.087–48,083.776]** in this comparison. Round 3 was **15,244.650 [14,953.967–18,662.494]**. The reported Round 2 speedup is original → Round 2 (3.92× / 3.06× for 1k / 3k); isolating Round 1 → Round 2 gives 2.06× / 1.94×.
- The three replayable Round 2 screens supported statement reuse, but not the old magnitudes: reviewer CPU-1 1k / 3k medians were 8,484.201 / 32,543.690 µs for incremental-only, 7,076.647 / 28,225.901 µs with statement reuse, and 8,952.639 / 31,117.155 µs for the rejected field-type cache. These are screens, not standalone parser timings.
- The `--max-semi-space-size=64` p95 improvement is withdrawn. The auditor's controlled instrumented reproduction (1k Round 1) saw **29,643.366 → 29,757.435 µs**, with GC overlap **46/160 → 47/160**, including **7/9 → 6/9** tail samples. Earlier pairs on different runs/cores are not interchangeable. This is correlation, not a demonstration that all slow samples were caused by GC.
- Round 2 → Round 3 canonical-boolean median gains reproduced directionally, not to identical percentages. In the reviewer's non-historical aggregate they were **7,267.963 → 6,128.730 µs** and **30,445.807 → 20,774.148 µs**. Its 1k p95 changed **16,464.731 → 16,342.257 µs**; the separate GC-instrumented pair changed in the opposite direction from the historical Round 3 comparison. Sampled heap allocations were lower, but the magnitude varied in different sampling runs.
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

`npm run --silent perf:audit -- --bundles-only` rebuilt byte-identical historical JS assets with the lockfile's build dependencies. Raw / gzip bytes:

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

- **Keep lazy context:** It removes the enclosing AST walk and token split when no string-literal choice can use them. Local within-pair median changes on 1k and 3k were **−9.12% / −9.99%**, supporting the reviewer's primary median result. The 3k within-pair p95 improvement was **−4.61%** locally, not a repeat of the exact reviewer magnitude. Worst local 1k p95 was higher. The reviewer's sampled allocation estimate fell from **861,381,336 to 745,630,576 bytes**; a local exploratory sample instead rose from **885,218,096 to 961,608,880**, even though `split ← defaultFor` left the top 16. Do not claim a reproducible whole-process allocation reduction. Only string-literal unions use the context; preserve token order and scoped enum fallback. Check guest/member and nonstring defaults against the parity reference if this changes.
- **Keep the field plan:** It moves selection work out of the per-object loop and stops after the first applicable required field. Burst changes were **−3.31% median / −8.51% p95** on the within-pair metric. At 1k they were **+3.70% / +4.35%**; the burst result is not an across-the-board improvement. The independent review also saw a 1k p95 trade-off. Preserve rename/removal precedence, optional-field handling, property spelling and order; do not cache destination-dependent values.
- **Reject precomputing printed field names and reasons on top of the field plan:** Reduces repeated static string construction without hoisting enum spelling or defaults. In five local CPU-2 pairs (burst plus 1k/3k only), burst medians changed **10,469.84 [8,654.16–12,668.71] → 10,570.35 [8,937.11–11,747.85] µs**, and 3k medians **41,154.72 [28,758.34–46,083.89] → 43,375.72 [39,081.37–46,316.18] µs**. Although 1k median improved in aggregate, the trade-off did not justify retaining additional eager work. Keep exact quoted/numeric property spelling if testing a narrower version.
- **Reject lazy index and chunked prefix:** The reviewer measured lazy index at **−6.36% / −5.76%** aggregate 3k median/p95, but only two paired 3k p95 wins and **+2.71%** aggregate 1k p95; deferring list construction adds dispatch work and risks reordering. Chunking trades exact scans for substring comparison; 1k/3k median changes were **−0.68% / −2.30%**, with **+7.46% / +12.60%** p95. Keep the eager ordered index and exact UTF-16 scan unless a more representative trace shows a net win. Both variants retain replayable patches.
- **Leave GC policy unchanged:** Five local CPU-3 pairs of the Round 1 1k row with GC instrumentation gave default p95 **200,018.188 [169,242.463–225,307.587] µs** vs. 64 MiB semi-space **203,566.368 [167,044.536–227,571.302] µs**. The machine was running other audit processes; these absolute figures are not comparable to the reviewer's idle-series values. The ranges overlap and neither repeat confirms the old p95 win. GC overlap alone does not isolate the cause; avoid trading memory for an unsupported timing result.

Both prototypes were also tested together: all hunk fields and syntax diagnostics matched on 1,537 historical edits, and all seven current/reconstructed candidates in the adversarial suite matched full parsing on 1,130 revisions. The combined CPU-1 standalone snapshot was 11,124.589 / 30,111.105 µs at 1k and 48,114.360 / 82,384.637 µs at 3k (median / p95); this is a smoke measurement, not an estimate of the interaction between the two changes.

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

Median within-pair changes for burst/1k/3k were **−3.85% / −13.00% / −9.92%**, with p95 **−7.78% / −2.27% / −7.82%**. The aggregate burst median moved in the opposite direction; unrelated parse-only controls also moved substantially. These are workload-specific signals, not a no-regression claim. In this audit lazy context again favored large-file medians (−10.60% / −2.30% paired), and the field plan again favored the burst (−1.47% median / −1.96% p95); its 1k p95 was +9.47% paired. Lazy indexing and chunked prefix each won some workloads here, not consistently across the independent audit and this one; keep their fixtures for remeasurement.

The independent fixed / lazy-context / field-plan / combined allocation samples from the full audit were **850,475,920 / 951,501,128 / 744,002,296 / 639,958,064** estimated bytes. The field-text variant allocated **922,371,712** estimated bytes despite some faster workload rows; leave it out. The final 1k Node worker sample was **6,875.484 µs synchronous vs. 7,908.163 µs round trip** at the median, not a browser responsiveness result.

## Remaining hot spots and evidence limits

Shares below are the reviewer's exclusive-leaf or grouped CPU samples on the reviewed 1k/3k workloads, not additive guarantees or a lower bound. “Keep” and “reject” apply to these implementations and workloads.

| Hot spot | Observed share, 1k / 3k | Measured disposition | What the result does not rule out |
|---|---:|---|---|
| Checker, binding and matching | 36.42% / 32.12% grouped | Prior program: no stable win. Direct annotation shortcut: parity failure. Keep symbol-checked array fallback. | Changed source still needs a fresh checker under the tested compiler API; a different semantic architecture is outside this comparison. |
| GC | 14.24% / 21.66% grouped | Keep boolean printer bypass and lower-work paths; reject GC flag and field-text hoist. | Sampled bytes and GC-overlap counts are not retained heap or a causal decomposition of p95. |
| Index aggregation | 5.04% / 7.47% leaf | Keep identity reuse; reject lazy flattening with mixed tails. | A measured unchanged-statement win is not a guarantee on broad replacements. |
| Object insertion and default formatting | 3.48% / 3.78% and 3.28% / 3.80% leaves | Keep lazy context and field plan with the workload caveats above. | Remaining edit construction and checked defaults are required by existing behavior, but the implementation is not an optimality proof. |
| Edit-range discovery | 2.89% / 2.93% leaf | Reject chunked prefix; keep minimal incremental range and full-parse fallback. | Direct editor-coordinate APIs were not part of this string-only predictor comparison. |
| Main-thread responsiveness and startup | Not measured by these CPU shares | Keep async compiler loading; Node worker transport did not improve synchronous completion in the prior audit. | Browser startup, responsiveness and worker scheduling require browser traces, not an assumption based on bytes or Node wall time. |
