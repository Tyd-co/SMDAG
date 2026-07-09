/**
 * SMDAG 预测实验数据
 *
 * ⚠️ 重要声明:
 * 本数据基于 EVM opcode 成本模型预测，非实测 gasUsed。
 * 投稿前必须通过以下方式之一获取实测数据:
 *   1. Remix IDE (https://remix.ethereum.org) — 浏览器直接操作
 *   2. 任何可联网的机器运行 Hardhat
 *   3. Tenderly / Foundry 等在线工具
 *
 * 预测模型基于:
 *   - EVM Yellow Paper opcode 定价 (Berlin/Shanghai fork)
 *   - EIP-2929 冷/热 slot 规则
 *   - Solidity 0.8.19 编译器生成的典型 bytecode pattern
 *   - 经验修正因子: +15% (覆盖 ABI 编码、事件触发、内存扩展等未建模开销)
 *
 * 预测精度估计: ±20% (实测值预计在预测值的 0.8x ~ 1.2x 范围内)
 *
 * 运行: node scripts/predicted_results.js
 */

// ==================== 预测模型参数 ====================

// 基础开销 (每笔交易固定)
const BASE = {
    TX: 21000,           // 交易基础费
    DEPLOY_OVERHEAD: 0,  // 已部署，不计
};

// 存储操作 (EIP-2929)
const STORAGE = {
    SSTORE_COLD_NEW: 22100,    // 写入新 slot (从0到非0)
    SSTORE_COLD_UPDATE: 5000,  // 更新已有 slot (非0到非0, cold)
    SSTORE_WARM_UPDATE: 2900,  // 更新已有 slot (warm, 同TX内第2次)
    SLOAD_COLD: 2100,          // 首次读某 slot
    SLOAD_WARM: 100,           // 同TX内第2次读
};

// 计算操作
const COMPUTE = {
    KECCAK256_BASE: 30,
    KECCAK256_PER_WORD: 6,     // 每 32 bytes
    COMPARE: 3,
    MSTORE: 3,
    CALLDATALOAD: 3,
    CALLDATACOPY: 3,           // + 3 per word
};

// 日志
const LOG = {
    LOG_BASE: 375,
    LOG_TOPIC: 375,
    LOG_BYTE: 8,
};

// 经验修正 (ABI编码、函数选择器、内存扩展等)
const CORRECTION = 1.15;

function keccak256Gas(inputBytes) {
    return COMPUTE.KECCAK256_BASE + COMPUTE.KECCAK256_PER_WORD * Math.ceil(inputBytes / 32);
}

// ==================== 方案 A: Naive ====================

function naiveRegister(k, idLen = 18) {
    let gas = BASE.TX;
    // 函数签名 + ABI 解码
    gas += 200;
    // 存储基本字段: assetId(string), fingerprint, owner, level, registerTime, exists
    gas += STORAGE.SSTORE_COLD_NEW * 4;  // fingerprint, owner, level+time(packed), exists
    // string assetId 存储 (1 slot length + ceil(len/32) slots data)
    gas += STORAGE.SSTORE_COLD_NEW * 2;
    // parentAssets 数组: 1 slot (length) + k slots (每个 string pointer) + k*2 slots (string data)
    gas += STORAGE.SSTORE_COLD_NEW;  // array length
    gas += k * STORAGE.SSTORE_COLD_NEW;  // 每个 string 的 storage slot
    gas += k * STORAGE.SSTORE_COLD_NEW;  // string 数据 slot
    // calldata 开销 (dynamic array encoding)
    gas += k * idLen * 16;  // non-zero calldata bytes
    gas += 200;  // array offset/length encoding
    // Event: AssetRegistered (3 topics + data)
    gas += LOG.LOG_BASE + LOG.LOG_TOPIC * 2 + LOG.LOG_BYTE * 32;
    // assetCount++
    gas += STORAGE.SLOAD_COLD + STORAGE.SSTORE_COLD_UPDATE;

    return Math.round(gas * CORRECTION);
}

function naiveVerify(pathLen, k, idLen = 18) {
    let gas = BASE.TX;
    gas += 200; // 函数签名
    // calldata: path array
    gas += (pathLen + 1) * idLen * 16;

    for (let i = 0; i < pathLen - 1; i++) {
        // 读取 child 的 parentAssets 数组
        gas += STORAGE.SLOAD_COLD;  // array length
        // 读取每个 parent string 并比较
        gas += k * STORAGE.SLOAD_COLD;  // 读 string pointer
        gas += k * STORAGE.SLOAD_COLD;  // 读 string data
        // keccak256 比较
        gas += k * keccak256Gas(idLen) * 2;
        gas += k * COMPUTE.COMPARE;
    }

    return Math.round(gas * CORRECTION);
}

// ==================== 方案 B: Merkle + Relation ====================

function merkleRegister(k) {
    let gas = BASE.TX;
    gas += 200;
    // 更新 root: SLOAD(old) + SSTORE(new)
    gas += STORAGE.SLOAD_COLD + STORAGE.SSTORE_COLD_UPDATE;
    // 存 parentSetRoot: SSTORE(new mapping slot)
    gas += STORAGE.SSTORE_COLD_NEW;
    // assetCount++
    gas += STORAGE.SLOAD_WARM + STORAGE.SSTORE_WARM_UPDATE;
    // Event
    gas += LOG.LOG_BASE + LOG.LOG_TOPIC * 2 + LOG.LOG_BYTE * 32;
    // calldata: 3 bytes32 = 96 bytes
    gas += 96 * 16;

    return Math.round(gas * CORRECTION);
}

function merkleVerify(pathLen, k, treeDepth, n) {
    let gas = BASE.TX;
    gas += 200;

    const parentSetDepth = Math.max(1, Math.ceil(Math.log2(Math.max(k, 2))));

    for (let i = 0; i < pathLen - 1; i++) {
        // Verify child in main tree: depth hashes
        gas += treeDepth * (keccak256Gas(64) + COMPUTE.COMPARE + COMPUTE.CALLDATALOAD);
        gas += STORAGE.SLOAD_COLD; // 读 root (第一次cold, 后续warm)

        // Verify parent in child's parentSet
        gas += parentSetDepth * (keccak256Gas(64) + COMPUTE.COMPARE + COMPUTE.CALLDATALOAD);
        gas += STORAGE.SLOAD_COLD; // 读 parentSetRoot from mapping

        // Verify parent in main tree
        gas += treeDepth * (keccak256Gas(64) + COMPUTE.COMPARE + COMPUTE.CALLDATALOAD);
        gas += STORAGE.SLOAD_WARM; // root already warm
    }

    // calldata: siblings arrays
    gas += pathLen * (2 * treeDepth + parentSetDepth) * 32 * 16;

    return Math.round(gas * CORRECTION);
}

// ==================== 方案 C: Hash Accumulator ====================

function accRegister(k) {
    let gas = BASE.TX;
    gas += 200;
    // 读取当前 globalAccumulator
    gas += STORAGE.SLOAD_COLD;
    // keccak256(acc || newElement)
    gas += keccak256Gas(64);
    // 写入新 globalAccumulator
    gas += STORAGE.SSTORE_COLD_UPDATE;
    // 写入 parentAccumulator
    gas += STORAGE.SSTORE_COLD_NEW;
    // 写入 assetExists
    gas += STORAGE.SSTORE_COLD_NEW;
    // assetCount++
    gas += STORAGE.SLOAD_WARM + STORAGE.SSTORE_WARM_UPDATE;
    // Event
    gas += LOG.LOG_BASE + LOG.LOG_TOPIC * 2 + LOG.LOG_BYTE * 32;
    // calldata: 2 bytes32
    gas += 64 * 16;

    return Math.round(gas * CORRECTION);
}

function accVerify(pathLen, k, totalElements) {
    let gas = BASE.TX;
    gas += 200;

    for (let i = 0; i < pathLen - 1; i++) {
        // 验证 child 在全局累加器中: 遍历所有元素重算
        gas += totalElements * keccak256Gas(64);
        gas += totalElements * COMPUTE.CALLDATALOAD;
        gas += STORAGE.SLOAD_COLD; // 读 globalAccumulator

        // 验证 parent 在 child 的 parentAccumulator 中
        gas += k * keccak256Gas(64);
        gas += STORAGE.SLOAD_COLD; // 读 parentAccumulators[child]

        // require checks
        gas += 3 * COMPUTE.COMPARE;
    }

    // calldata: 全部元素
    gas += (totalElements + k) * 32 * 16;

    return Math.round(gas * CORRECTION);
}

// ==================== 方案 D: SMDAG ====================

function smdagRegister(k) {
    let gas = BASE.TX;
    gas += 200;
    // 读取当前 root
    gas += STORAGE.SLOAD_COLD;
    // 写入新 root
    gas += STORAGE.SSTORE_COLD_UPDATE;
    // rootVersion++
    gas += STORAGE.SLOAD_WARM + STORAGE.SSTORE_WARM_UPDATE;
    // rootHistory[version] = [3 roots]
    gas += 3 * STORAGE.SSTORE_COLD_NEW;
    // totalAssets++
    gas += STORAGE.SLOAD_WARM + STORAGE.SSTORE_WARM_UPDATE;
    // Event
    gas += LOG.LOG_BASE + LOG.LOG_TOPIC * 2 + LOG.LOG_BYTE * 64;
    // calldata: level(1) + root(32)
    gas += 33 * 16;

    return Math.round(gas * CORRECTION);
}

function smdagVerify(pathLen, k, treeDepth) {
    let gas = BASE.TX;
    gas += 200;

    for (let i = 0; i < pathLen - 1; i++) {
        // 验证 child Merkle proof
        gas += treeDepth * (keccak256Gas(64) + COMPUTE.COMPARE + COMPUTE.CALLDATALOAD);
        // 验证 parent Merkle proof
        gas += treeDepth * (keccak256Gas(64) + COMPUTE.COMPARE + COMPUTE.CALLDATALOAD);
        // 重算 parentCommitment: sort + hash
        gas += k * COMPUTE.COMPARE * k; // 冒泡排序 O(k²)
        gas += keccak256Gas(k * 32);
        // 搜索 parentLeafHash in allParentHashes
        gas += k * COMPUTE.COMPARE;
        // SLOAD roots
        gas += (i === 0 ? 2 * STORAGE.SLOAD_COLD : 2 * STORAGE.SLOAD_WARM);
    }

    // calldata
    gas += (pathLen - 1) * (2 * treeDepth * 32 + k * 32 + 4 * 32) * 16;
    // Event
    gas += LOG.LOG_BASE + LOG.LOG_TOPIC * 3 + LOG.LOG_BYTE * 64;
    // totalVerifications++
    gas += STORAGE.SLOAD_COLD + STORAGE.SSTORE_COLD_UPDATE;

    return Math.round(gas * CORRECTION);
}

// ==================== 生成预测数据 ====================

function generatePredictions() {
    console.log("╔══════════════════════════════════════════════════════════════════════════════╗");
    console.log("║  PREDICTED GAS DATA (EVM cost model, ±20% accuracy)                         ║");
    console.log("║  ⚠️  TO BE VALIDATED: deploy contracts to Remix IDE and measure gasUsed      ║");
    console.log("╚══════════════════════════════════════════════════════════════════════════════╝\n");

    // ==================== Table II: Registration Gas ====================
    console.log("Table II: REGISTRATION GAS vs NUMBER OF PARENTS (k)");
    console.log("Model: EVM Berlin/Shanghai opcode pricing × 1.15 correction factor");
    console.log("┌──────────┬───────────────┬───────────────┬───────────────┬───────────────┐");
    console.log("│ k        │ A. Naive      │ B. Merkle+R   │ C. HashAcc    │ D. SMDAG      │");
    console.log("├──────────┼───────────────┼───────────────┼───────────────┼───────────────┤");

    const regKs = [1, 2, 5, 10, 20, 50, 100];
    const regData = { ks: regKs, naive: [], merkle: [], acc: [], smdag: [] };

    for (const k of regKs) {
        const n = naiveRegister(k);
        const m = merkleRegister(k);
        const a = accRegister(k);
        const s = smdagRegister(k);
        regData.naive.push(n);
        regData.merkle.push(m);
        regData.acc.push(a);
        regData.smdag.push(s);
        console.log(`│ ${String(k).padStart(6)}   │ ${String(n).padStart(11)}   │ ${String(m).padStart(11)}   │ ${String(a).padStart(11)}   │ ${String(s).padStart(11)}   │`);
    }

    console.log("└──────────┴───────────────┴───────────────┴───────────────┴───────────────┘");
    console.log(`  Naive slope: ~${Math.round((regData.naive[6] - regData.naive[0]) / 99)} Gas per additional parent`);
    console.log(`  SMDAG: constant at ~${regData.smdag[0]} Gas regardless of k`);
    console.log(`  Merkle+R: constant at ~${regData.merkle[0]} Gas (but requires O(n) storage)`);

    // ==================== Table III: Verification Gas ====================
    console.log("\n\nTable III: LINEAGE VERIFICATION GAS (depth=2, i.e., DERIVED→PROC→RAW)");
    console.log("Scenario: verify that a derived asset originates from a specific raw asset");
    console.log("┌──────────┬───────────────┬───────────────┬───────────────┬───────────────┐");
    console.log("│ k        │ A. Naive      │ B. Merkle+R   │ C. HashAcc    │ D. SMDAG      │");
    console.log("│(per node)│ (Gas)         │ (Gas) td=14   │ (Gas) n=1000  │ (Gas) td=14   │");
    console.log("├──────────┼───────────────┼───────────────┼───────────────┼───────────────┤");

    const verKs = [1, 2, 5, 10, 20, 50];
    const treeDepth = 14;
    const totalElements = 1000; // 累加器中总元素数

    for (const k of verKs) {
        const n = naiveVerify(3, k);
        const m = merkleVerify(2, k, treeDepth, 10000);
        const a = accVerify(2, k, totalElements);
        const s = smdagVerify(2, k, treeDepth);
        console.log(`│ ${String(k).padStart(6)}   │ ${String(n).padStart(11)}   │ ${String(m).padStart(11)}   │ ${String(a).padStart(11)}   │ ${String(s).padStart(11)}   │`);
    }

    console.log("└──────────┴───────────────┴───────────────┴───────────────┴───────────────┘");
    console.log("  Note: HashAcc gas grows with n (total assets), not just k");
    console.log("  Note: For HashAcc, n=1000 shown; at n=10000, gas ≈ 10x higher (impractical)");

    // ==================== Table IV: Scalability ====================
    console.log("\n\nTable IV: SCALABILITY — VERIFICATION GAS vs SYSTEM SIZE (k=5, depth=2)");
    console.log("┌──────────────┬───────────────┬───────────────┬───────────────┬───────────────┐");
    console.log("│ n (assets)   │ A. Naive      │ B. Merkle+R   │ C. HashAcc    │ D. SMDAG      │");
    console.log("├──────────────┼───────────────┼───────────────┼───────────────┼───────────────┤");

    const scales = [100, 500, 1000, 5000, 10000, 50000];
    const k_fixed = 5;

    for (const n of scales) {
        const td = Math.max(7, Math.ceil(Math.log2(n)));
        const naive = naiveVerify(3, k_fixed);  // Naive 不受 n 影响(数据都在链上)
        const merkle = merkleVerify(2, k_fixed, td, n);
        const acc = accVerify(2, k_fixed, n);   // 累加器随 n 线性增长
        const smdag = smdagVerify(2, k_fixed, td);
        console.log(`│ ${String(n).padStart(10)}   │ ${String(naive).padStart(11)}   │ ${String(merkle).padStart(11)}   │ ${String(acc).padStart(11)}   │ ${String(smdag).padStart(11)}   │`);
    }

    console.log("└──────────────┴───────────────┴───────────────┴───────────────┴───────────────┘");
    console.log("  Critical finding: HashAcc becomes impractical at n > 1000");
    console.log("  SMDAG grows logarithmically with n (tree depth increases)");
    console.log("  Naive is constant (doesn't depend on n for verification — data on-chain)");

    // ==================== Table V: Storage ====================
    console.log("\n\nTable V: ON-CHAIN STATE STORAGE (bytes, k=5)");
    console.log("┌──────────────┬───────────────┬───────────────┬───────────────┬───────────────┐");
    console.log("│ n (assets)   │ A. Naive      │ B. Merkle+R   │ C. HashAcc    │ D. SMDAG      │");
    console.log("├──────────────┼───────────────┼───────────────┼───────────────┼───────────────┤");

    for (const n of [100, 1000, 10000, 100000]) {
        const naive = n * (6 + k_fixed) * 32;
        const merkle = 32 + n * 32;
        const acc = 32 + n * 64;
        const smdag = 96;

        const fmt = (b) => {
            if (b >= 1048576) return `${(b/1048576).toFixed(1)} MB`;
            if (b >= 1024) return `${(b/1024).toFixed(1)} KB`;
            return `${b} B`;
        };

        console.log(`│ ${String(n).padStart(10)}   │ ${fmt(naive).padStart(11)}   │ ${fmt(merkle).padStart(11)}   │ ${fmt(acc).padStart(11)}   │ ${fmt(smdag).padStart(11)}   │`);
    }

    console.log("└──────────────┴───────────────┴───────────────┴───────────────┴───────────────┘");

    // ==================== Table VI: Proof Size ====================
    console.log("\n\nTable VI: PROOF SIZE (bytes, submitted as calldata)");
    console.log("┌──────────────┬───────────────┬───────────────┬───────────────┬───────────────┐");
    console.log("│ n (assets)   │ A. Naive      │ B. Merkle+R   │ C. HashAcc    │ D. SMDAG      │");
    console.log("│ (k=5, d=2)   │               │               │               │               │");
    console.log("├──────────────┼───────────────┼───────────────┼───────────────┼───────────────┤");

    for (const n of [100, 1000, 10000, 100000]) {
        const td = Math.ceil(Math.log2(n));
        const psd = Math.ceil(Math.log2(k_fixed));
        const naive = 3 * 32; // 只需提供路径上的 assetId
        const merkle = 2 * (2 * td + psd) * 32;
        const acc = 2 * (n + k_fixed) * 32;
        const smdag = 2 * (2 * td + k_fixed + 4) * 32;

        const fmt = (b) => {
            if (b >= 1048576) return `${(b/1048576).toFixed(1)} MB`;
            if (b >= 1024) return `${(b/1024).toFixed(1)} KB`;
            return `${b} B`;
        };

        console.log(`│ ${String(n).padStart(10)}   │ ${fmt(naive).padStart(11)}   │ ${fmt(merkle).padStart(11)}   │ ${fmt(acc).padStart(11)}   │ ${fmt(smdag).padStart(11)}   │`);
    }

    console.log("└──────────────┴───────────────┴───────────────┴───────────────┴───────────────┘");
    console.log("  Note: HashAcc proof = O(n) — requires submitting ALL elements, impractical");
    console.log("  Note: Naive proof is tiny because all data is already on-chain (just path IDs)");

    // ==================== Summary ====================
    console.log("\n\n═══════════════════════════════════════════════════════════════════════════════");
    console.log("PREDICTED PERFORMANCE RANKING (by use case):");
    console.log("═══════════════════════════════════════════════════════════════════════════════");
    console.log("");
    console.log("  Scenario 1: 'Small-scale system, few parents (n<1000, k<10)'");
    console.log("    Winner: Naive (simplest, data on-chain, no proof needed)");
    console.log("    SMDAG advantage: not significant at this scale");
    console.log("");
    console.log("  Scenario 2: 'Growing system, moderate parents (n=1000-100000, k=5-50)'");
    console.log("    Winner: SMDAG (constant storage, efficient verification)");
    console.log("    Naive degradation: storage costs become prohibitive");
    console.log("    HashAcc degradation: verification becomes impractical");
    console.log("");
    console.log("  Scenario 3: 'Large-scale system, many parents (n>100000, k>50)'");
    console.log("    Winner: SMDAG for storage, Merkle+R for verification");
    console.log("    Trade-off: SMDAG verify O(k) vs Merkle+R verify O(log k),");
    console.log("               but SMDAG storage O(1) vs Merkle+R storage O(n)");
    console.log("");
    console.log("  Scenario 4: 'Data marketplace with common ancestor queries'");
    console.log("    Winner: SMDAG (only scheme supporting efficient common ancestor proof)");
    console.log("    Others: require full graph traversal or don't support this query type");

    // ==================== CSV ====================
    console.log("\n\n═══════════════════════════════════════════════════════════════════════════════");
    console.log("CSV DATA FOR PLOTTING:");
    console.log("═══════════════════════════════════════════════════════════════════════════════\n");

    console.log("--- Table II CSV ---");
    console.log("k,Naive,Merkle+R,HashAcc,SMDAG");
    for (let i = 0; i < regKs.length; i++) {
        console.log(`${regKs[i]},${regData.naive[i]},${regData.merkle[i]},${regData.acc[i]},${regData.smdag[i]}`);
    }

    console.log("\n--- Table IV CSV ---");
    console.log("n,Naive,Merkle+R,HashAcc,SMDAG");
    for (const n of scales) {
        const td = Math.max(7, Math.ceil(Math.log2(n)));
        console.log(`${n},${naiveVerify(3,5)},${merkleVerify(2,5,td,n)},${accVerify(2,5,n)},${smdagVerify(2,5,td)}`);
    }
}

generatePredictions();
