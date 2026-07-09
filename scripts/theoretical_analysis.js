/**
 * 理论复杂度分析 + Gas 模型估算 (用于网络不可用时的初步验证)
 *
 * 重要说明:
 * - 本脚本的 Gas 数据基于 EVM opcode 成本模型估算，不是实测值
 * - 正式论文应以 test/formal_comparison.js 的实测 gasUsed 为准
 * - 本脚本的价值在于: 理论复杂度推导 + 趋势预测 + 参数敏感性分析
 *
 * 运行: node scripts/theoretical_analysis.js
 */

const { keccak256, toUtf8Bytes } = require("ethers");

// ==================== 理论复杂度定义 ====================

/**
 * 定理1 (SMDAG 注册复杂度):
 * 注册一个新数据资产到 SMDAG 系统的链上开销为 O(1)。
 *
 * 证明:
 *   注册操作只需一次 SSTORE 更新对应层的 Merkle root。
 *   无论资产有多少父节点(k)，链上操作都是:
 *     1. SLOAD: 读取当前 root (1次)
 *     2. SSTORE: 写入新 root (1次)
 *   父节点承诺(parentCommitment)在链下计算并编码到 leafHash 中，
 *   不影响链上操作数量。
 *   因此链上 Gas = C₁ (常数)，与 n 和 k 无关。 □
 */

/**
 * 定理2 (SMDAG 验证复杂度):
 * 验证谱系关系 "asset Y descends from asset X" 的链上开销为 O(d·(log n + k))。
 * 其中 d = 谱系深度, n = 对应层资产数, k = 每层最大父节点数。
 *
 * 证明:
 *   验证分为 d 步(每步跨越一层)。每步包含:
 *   (a) Child 成员证明: Merkle proof 验证, 需 ⌈log₂ n⌉ 次哈希 → O(log n)
 *   (b) Parent 成员证明: 同上 → O(log n)
 *   (c) parentCommitment 验证: 重算 H(sort(p₁||p₂||...||pₖ)) → O(k)
 *   (d) 在 allParentHashes 中搜索 parent → O(k)
 *
 *   单步开销: O(log n) + O(log n) + O(k) + O(k) = O(log n + k)
 *   总开销: d × O(log n + k) = O(d·(log n + k))
 *
 *   在数据要素三级模型约束下, d ≤ 3 (常数),
 *   因此实际复杂度为 O(log n + k)。 □
 */

/**
 * 定理3 (SMDAG 存储复杂度):
 * SMDAG 方案的链上状态存储为 O(1)。
 *
 * 证明:
 *   链上仅存储三层的 Merkle root:
 *     rawRoot (32 bytes) + procRoot (32 bytes) + derivedRoot (32 bytes) = 96 bytes
 *   无论系统中注册了多少资产(n)，链上状态大小不变。
 *   完整的树结构存储在链下，由 proof 生成服务维护。 □
 */

/**
 * 定理4 (Proof 大小):
 * SMDAG 谱系证明的大小为 O(d·(⌈log₂ n⌉ + k)) bytes。
 *
 * 证明:
 *   每步证明包含:
 *   - child Merkle siblings: ⌈log₂ n⌉ × 32 bytes
 *   - parent Merkle siblings: ⌈log₂ n⌉ × 32 bytes
 *   - allParentHashes: k × 32 bytes
 *   - 固定字段(leafHash, index, commitment): 4 × 32 bytes
 *
 *   单步大小: (2·⌈log₂ n⌉ + k + 4) × 32 bytes
 *   总大小: d × (2·⌈log₂ n⌉ + k + 4) × 32 bytes
 *
 *   对于 d=2, n=10000, k=5:
 *   size = 2 × (2×14 + 5 + 4) × 32 = 2 × 37 × 32 = 2,368 bytes ≈ 2.3 KB □
 */

// ==================== 各方案复杂度函数 ====================

function complexityTable() {
    console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
    console.log("║              THEORETICAL COMPLEXITY ANALYSIS                                 ║");
    console.log("╚══════════════════════════════════════════════════════════════════════════════╝\n");

    console.log("Table VII: ASYMPTOTIC COMPLEXITY (with proof sketches above)");
    console.log("┌───────────────────────┬────────────────┬─────────────────────┬──────────────┬────────────────────┐");
    console.log("│ Scheme                │ Register       │ Verify Lineage      │ State Storage│ Proof Size         │");
    console.log("├───────────────────────┼────────────────┼─────────────────────┼──────────────┼────────────────────┤");
    console.log("│ A. Naive              │ O(k)           │ O(d·k)              │ O(n·k)       │ O(d) *no proof*    │");
    console.log("│ B. Merkle+Relation    │ O(1)           │ O(d·(log n+log k))  │ O(n)         │ O(d·(log n+log k)) │");
    console.log("│ C. Hash Accumulator   │ O(1)           │ O(d·n)              │ O(n)         │ O(d·n)             │");
    console.log("│ D. SMDAG (Ours)       │ O(1)           │ O(d·(log n + k))    │ O(1)         │ O(d·(log n + k))   │");
    console.log("└───────────────────────┴────────────────┴─────────────────────┴──────────────┴────────────────────┘");
    console.log("");
    console.log("Key insight: SMDAG is the only scheme with O(1) state storage while maintaining");
    console.log("             sublinear verification. This is enabled by the stratified (3-level)");
    console.log("             data model — each level has its own Merkle root.");
    console.log("");
    console.log("Comparison of SMDAG vs Merkle+Relation:");
    console.log("  - SMDAG verify: O(d·(log n + k))     — k enters linearly (scan parentHashes)");
    console.log("  - Merkle+R verify: O(d·(log n + log k)) — k enters logarithmically");
    console.log("  - BUT: Merkle+R storage is O(n) vs SMDAG's O(1)");
    console.log("  - Trade-off: SMDAG trades slightly worse verification (linear in k vs log k)");
    console.log("    for dramatically better storage (constant vs linear in n)");
    console.log("  - When k < 50 (typical), the practical difference is negligible");
    console.log("");

    // 数值实例化
    console.log("─────────────────────────────────────────────────────────────────────────────");
    console.log("NUMERICAL INSTANTIATION (n=10000, k=5, d=2, tree_depth=14):");
    console.log("─────────────────────────────────────────────────────────────────────────────");

    const n = 10000, k = 5, d = 2, td = 14;

    const naiveReg = k; // O(k) SSTOREs
    const naiveVer = d * k; // O(d·k) SLOADs + compares
    const naiveStorage = n * (6 + k) * 32;
    const naiveProof = (d + 1) * 32;

    const merkleReg = 1; // O(1) root update + parentSetRoot
    const merkleVer = d * (td + Math.ceil(Math.log2(k)) + td); // 2 main proofs + 1 parentSet proof
    const merkleStorage = 32 + n * 32;
    const merkleProof = d * (2 * td + Math.ceil(Math.log2(k))) * 32;

    const accReg = 1; // O(1) accumulator update
    const accVer = d * n; // must traverse all elements
    const accStorage = 32 + n * 64;
    const accProof = d * (n + k) * 32;

    const smdagReg = 1; // O(1) root update
    const smdagVer = d * (2 * td + k + k); // 2 Merkle proofs + parentCommitment + search
    const smdagStorage = 96;
    const smdagProof = d * (2 * td + k + 4) * 32;

    console.log("┌───────────────────────┬────────────────┬────────────────┬────────────────┬────────────────┐");
    console.log("│ Metric                │ A. Naive       │ B. Merkle+R    │ C. HashAcc     │ D. SMDAG       │");
    console.log("├───────────────────────┼────────────────┼────────────────┼────────────────┼────────────────┤");
    console.log(`│ Register (ops)        │ ${String(naiveReg).padStart(12)}   │ ${String(merkleReg).padStart(12)}   │ ${String(accReg).padStart(12)}   │ ${String(smdagReg).padStart(12)}   │`);
    console.log(`│ Verify (hash ops)     │ ${String(naiveVer).padStart(12)}   │ ${String(merkleVer).padStart(12)}   │ ${String(accVer).padStart(12)}   │ ${String(smdagVer).padStart(12)}   │`);
    console.log(`│ Storage (bytes)       │ ${String(naiveStorage).padStart(12)}   │ ${String(merkleStorage).padStart(12)}   │ ${String(accStorage).padStart(12)}   │ ${String(smdagStorage).padStart(12)}   │`);
    console.log(`│ Proof size (bytes)    │ ${String(naiveProof).padStart(12)}   │ ${String(merkleProof).padStart(12)}   │ ${String(accProof).padStart(12)}   │ ${String(smdagProof).padStart(12)}   │`);
    console.log("└───────────────────────┴────────────────┴────────────────┴────────────────┴────────────────┘");
    console.log("");
    console.log("Observations:");
    console.log(`  1. Storage: SMDAG (${smdagStorage} B) vs Naive (${(naiveStorage/1024).toFixed(0)} KB) — ${Math.round(naiveStorage/smdagStorage)}x reduction`);
    console.log(`  2. Verify ops: SMDAG (${smdagVer}) vs HashAcc (${accVer}) — ${Math.round(accVer/smdagVer)}x fewer operations`);
    console.log(`  3. Proof: SMDAG (${smdagProof} B) vs HashAcc (${(accProof/1024/1024).toFixed(1)} MB) — HashAcc impractical`);
    console.log(`  4. SMDAG vs Merkle+R: similar verify cost, but SMDAG saves ${Math.round(merkleStorage/smdagStorage)}x storage`);

    // 参数敏感性
    console.log("\n─────────────────────────────────────────────────────────────────────────────");
    console.log("PARAMETER SENSITIVITY: When does each scheme degrade?");
    console.log("─────────────────────────────────────────────────────────────────────────────");
    console.log("┌─────────────────────────┬──────────────────────────────────────────────────┐");
    console.log("│ Parameter increase       │ Impact on each scheme                            │");
    console.log("├─────────────────────────┼──────────────────────────────────────────────────┤");
    console.log("│ n (total assets) ↑      │ Naive: storage explodes                          │");
    console.log("│                         │ Merkle+R: storage grows, verify slowly grows     │");
    console.log("│                         │ HashAcc: verify & proof become impractical        │");
    console.log("│                         │ SMDAG: only proof size grows (logarithmically)    │");
    console.log("├─────────────────────────┼──────────────────────────────────────────────────┤");
    console.log("│ k (parents per asset) ↑ │ Naive: register & verify both explode            │");
    console.log("│                         │ Merkle+R: slight increase (log k)                │");
    console.log("│                         │ HashAcc: no impact on verify (n dominates)       │");
    console.log("│                         │ SMDAG: verify grows linearly (this is the cost)  │");
    console.log("├─────────────────────────┼──────────────────────────────────────────────────┤");
    console.log("│ d (lineage depth) ↑     │ All schemes: linear growth (unavoidable)         │");
    console.log("│                         │ In practice: d ≤ 3 (fixed by 3-level model)      │");
    console.log("└─────────────────────────┴──────────────────────────────────────────────────┘");

    console.log("\n─────────────────────────────────────────────────────────────────────────────");
    console.log("HONEST LIMITATIONS OF SMDAG:");
    console.log("─────────────────────────────────────────────────────────────────────────────");
    console.log("1. Verification includes O(k) term — for very large k (>100 parents),");
    console.log("   Merkle+R (which has O(log k)) may have lower verification Gas.");
    console.log("   Crossover point: when k·C_compare > log₂(k)·C_hash, i.e., k > ~64.");
    console.log("");
    console.log("2. O(1) storage relies on the 3-level model assumption.");
    console.log("   If data levels are unbounded (arbitrary DAG depth), storage becomes");
    console.log("   O(L) where L = number of levels — still constant if L is bounded.");
    console.log("");
    console.log("3. Requires a trusted off-chain proof generation service.");
    console.log("   If this service is unavailable, users cannot generate proofs.");
    console.log("   (Same limitation as Merkle+R and all proof-based schemes.)");
    console.log("");
    console.log("4. Proof size is O(d·(log n + k)) — for very large n AND k,");
    console.log("   may exceed transaction calldata budget. In practice, at n=1M and k=50:");
    console.log(`   size ≈ ${2 * (2*20 + 50 + 4) * 32} bytes ≈ ${(2*(2*20+50+4)*32/1024).toFixed(1)} KB — well within limits.`);
}

complexityTable();
