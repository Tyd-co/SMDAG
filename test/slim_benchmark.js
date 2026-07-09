/**
 * 精简版实验脚本 - 快速获取论文所需数据
 * 运行: npx hardhat test test/slim_benchmark.js
 */
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { SMDAG, DataLevel } = require("../lib/smdag");

describe("SMDAG 精简实验", function () {
    this.timeout(600000);

    let smdagVerifier, naiveLineage, baseMerkle, accumulator;
    let deployer;

    before(async function () {
        [deployer] = await ethers.getSigners();

        const SmdagVerifier = await ethers.getContractFactory("SmdagVerifier");
        smdagVerifier = await SmdagVerifier.deploy();
        await smdagVerifier.waitForDeployment();

        const NaiveLineage = await ethers.getContractFactory("NaiveLineage");
        naiveLineage = await NaiveLineage.deploy();
        await naiveLineage.waitForDeployment();

        const BaseMerkle = await ethers.getContractFactory("BaseMerkleVerifier");
        baseMerkle = await BaseMerkle.deploy();
        await baseMerkle.waitForDeployment();

        const Accumulator = await ethers.getContractFactory("AccumulatorVerifier");
        accumulator = await Accumulator.deploy();
        await accumulator.waitForDeployment();
    });

    // ========== 实验1: 注册Gas vs k ==========
    describe("实验1: 注册Gas vs 父节点数量 (四方案对比)", function () {
        it("测量", async function () {
            const parentCounts = [1, 2, 5, 10, 20, 50, 100];
            console.log("\n  === 实验1: 注册Gas vs k ===");
            console.log("  k, Naive, Merkle+R, HashAcc, SMDAG");

            for (const k of parentCounts) {
                // --- Naive ---
                const parentIds = [];
                for (let i = 0; i < k; i++) {
                    const rawId = `R1-${k}-${i}`;
                    await (await naiveLineage.registerAsset(rawId, ethers.keccak256(ethers.toUtf8Bytes(rawId)), 0, [])).wait();
                    parentIds.push(rawId);
                }
                const procId = `P1-${k}`;
                const naiveReceipt = await (await naiveLineage.registerAsset(procId, ethers.keccak256(ethers.toUtf8Bytes(procId)), 1, parentIds)).wait();
                const naiveGas = Number(naiveReceipt.gasUsed);

                // --- Merkle+R ---
                const smdag4mr = new SMDAG(16);
                for (let i = 0; i < k; i++) smdag4mr.registerAsset(`R1-${k}-${i}`, ethers.keccak256(ethers.toUtf8Bytes(`R1-${k}-${i}`)), deployer.address, DataLevel.RAW, []);
                smdag4mr.registerAsset(procId, ethers.keccak256(ethers.toUtf8Bytes(procId)), deployer.address, DataLevel.PROCESSED, parentIds.map((_, i) => `R1-${k}-${i}`));
                const procAsset = smdag4mr.assets.get(procId);
                const mrReceipt = await (await baseMerkle.registerAsset(smdag4mr.procTree.getRoot(), procAsset.leafHash, procAsset.parentCommitment)).wait();
                const mrGas = Number(mrReceipt.gasUsed);

                // --- HashAccumulator ---
                const accReceipt = await (await accumulator.registerAsset(procAsset.leafHash, procAsset.parentCommitment)).wait();
                const accGas = Number(accReceipt.gasUsed);

                // --- SMDAG ---
                const smdag = new SMDAG(16);
                for (let i = 0; i < k; i++) smdag.registerAsset(`R1-${k}-${i}`, ethers.keccak256(ethers.toUtf8Bytes(`R1-${k}-${i}`)), deployer.address, DataLevel.RAW, []);
                smdag.registerAsset(procId, ethers.keccak256(ethers.toUtf8Bytes(procId)), deployer.address, DataLevel.PROCESSED, parentIds.map((_, i) => `R1-${k}-${i}`));
                const roots = smdag.getRoots();
                const smdagReceipt = await (await smdagVerifier.updateRoot(1, roots.procRoot)).wait();
                const smdagGas = Number(smdagReceipt.gasUsed);

                console.log(`  ${k}, ${naiveGas}, ${mrGas}, ${accGas}, ${smdagGas}`);
            }
        });
    });

    // ========== 实验2: 验证Gas vs k ==========
    describe("实验2: 谱系验证Gas vs k (d=2)", function () {
        it("测量", async function () {
            const parentCounts = [1, 2, 5, 10, 20];
            console.log("\n  === 实验2: 谱系验证Gas vs k (d=2, DERIVED→RAW) ===");
            console.log("  k, Naive, SMDAG");

            for (const k of parentCounts) {
                // 构建 RAW(k) → PROC → DERIVED
                const rawIds = [];
                for (let i = 0; i < k; i++) {
                    const rawId = `R2-${k}-${i}`;
                    await (await naiveLineage.registerAsset(rawId, ethers.keccak256(ethers.toUtf8Bytes(rawId)), 0, [])).wait();
                    rawIds.push(rawId);
                }
                const procId = `P2-${k}`;
                await (await naiveLineage.registerAsset(procId, ethers.keccak256(ethers.toUtf8Bytes(procId)), 1, rawIds)).wait();
                const derivedId = `D2-${k}`;
                await (await naiveLineage.registerAsset(derivedId, ethers.keccak256(ethers.toUtf8Bytes(derivedId)), 2, [procId])).wait();

                // Naive 验证
                const path = [derivedId, procId, rawIds[0]];
                const naiveGas = Number(await naiveLineage.verifyLineage.estimateGas(derivedId, rawIds[0], path));

                // SMDAG 验证
                const smdag = new SMDAG(16);
                for (let i = 0; i < k; i++) smdag.registerAsset(`R2-${k}-${i}`, ethers.keccak256(ethers.toUtf8Bytes(`R2-${k}-${i}`)), deployer.address, DataLevel.RAW, []);
                smdag.registerAsset(procId, ethers.keccak256(ethers.toUtf8Bytes(procId)), deployer.address, DataLevel.PROCESSED, rawIds);
                smdag.registerAsset(derivedId, ethers.keccak256(ethers.toUtf8Bytes(derivedId)), deployer.address, DataLevel.DERIVED, [procId]);

                const roots = smdag.getRoots();
                await (await smdagVerifier.batchUpdateRoots(roots.rawRoot, roots.procRoot, roots.derivedRoot)).wait();

                const lineageProof = smdag.generateLineageProof(derivedId, rawIds[0]);
                const steps = lineageProof.proofSteps.map(step => ({
                    childLeafHash: step.childProof.leafHash,
                    childLevel: step.childProof.level,
                    childIndex: step.childProof.index,
                    childSiblings: step.childProof.siblings,
                    parentLeafHash: step.parentProof.leafHash,
                    parentLevel: step.parentProof.level,
                    parentIndex: step.parentProof.index,
                    parentSiblings: step.parentProof.siblings,
                    allParentHashes: step.parentHashes,
                    expectedParentCommitment: step.childParentCommitment
                }));

                const smdagGas = Number(await smdagVerifier.verifyLineage.estimateGas(steps));

                console.log(`  ${k}, ${naiveGas}, ${smdagGas}`);
            }
        });
    });

    // ========== 实验3: 可扩展性 (DAG规模) ==========
    describe("实验3: SMDAG可扩展性 vs DAG规模", function () {
        it("测量", async function () {
            const dagSizes = [10, 50, 100, 500, 1000];
            console.log("\n  === 实验3: 验证Gas & Proof大小 vs DAG规模 n ===");
            console.log("  n, 成员验证Gas, 谱系验证Gas, Proof大小(bytes)");

            for (const size of dagSizes) {
                const smdag = new SMDAG(20);
                const rawCount = Math.floor(size * 0.6);
                const procCount = Math.floor(size * 0.3);
                const derivedCount = size - rawCount - procCount;

                for (let i = 0; i < rawCount; i++) {
                    smdag.registerAsset(`R3-${size}-${i}`, ethers.keccak256(ethers.toUtf8Bytes(`r${size}-${i}`)), deployer.address, DataLevel.RAW, []);
                }
                for (let i = 0; i < procCount; i++) {
                    const numP = Math.min(1 + (i % 5), rawCount);
                    const parents = [];
                    for (let j = 0; j < numP; j++) parents.push(`R3-${size}-${(i * 3 + j) % rawCount}`);
                    smdag.registerAsset(`P3-${size}-${i}`, ethers.keccak256(ethers.toUtf8Bytes(`p${size}-${i}`)), deployer.address, DataLevel.PROCESSED, parents);
                }
                for (let i = 0; i < derivedCount; i++) {
                    const numP = Math.min(1 + (i % 3), procCount);
                    const parents = [];
                    for (let j = 0; j < numP; j++) parents.push(`P3-${size}-${(i * 2 + j) % procCount}`);
                    smdag.registerAsset(`D3-${size}-${i}`, ethers.keccak256(ethers.toUtf8Bytes(`d${size}-${i}`)), deployer.address, DataLevel.DERIVED, parents);
                }

                const roots = smdag.getRoots();
                await (await smdagVerifier.batchUpdateRoots(roots.rawRoot, roots.procRoot, roots.derivedRoot)).wait();

                // 成员验证
                const testId = `D3-${size}-${derivedCount - 1}`;
                const memberProof = smdag.generateMembershipProof(testId);
                const memberGas = Number(await smdagVerifier.verifyMembership.estimateGas(
                    memberProof.leafHash, memberProof.level, memberProof.index, memberProof.siblings
                ));

                // 谱系验证
                const derivedAsset = smdag.assets.get(testId);
                const procParent = derivedAsset.parents[0];
                const procAsset = smdag.assets.get(procParent);
                const rawAncestor = procAsset.parents[0];

                const lineageProof = smdag.generateLineageProof(testId, rawAncestor);
                const proofSize = SMDAG.getProofSize(lineageProof);

                const steps = lineageProof.proofSteps.map(step => ({
                    childLeafHash: step.childProof.leafHash,
                    childLevel: step.childProof.level,
                    childIndex: step.childProof.index,
                    childSiblings: step.childProof.siblings,
                    parentLeafHash: step.parentProof.leafHash,
                    parentLevel: step.parentProof.level,
                    parentIndex: step.parentProof.index,
                    parentSiblings: step.parentProof.siblings,
                    allParentHashes: step.parentHashes,
                    expectedParentCommitment: step.childParentCommitment
                }));

                const lineageGas = Number(await smdagVerifier.verifyLineage.estimateGas(steps));

                console.log(`  ${size}, ${memberGas}, ${lineageGas}, ${proofSize}`);
            }
        });
    });

    // ========== 实验4: 增量更新恒定性 ==========
    describe("实验4: 增量更新Gas恒定性", function () {
        it("测量", async function () {
            const checkpoints = [1, 10, 50, 100, 500, 1000];
            console.log("\n  === 实验4: 已有资产数 vs updateRoot Gas ===");
            console.log("  已有资产数, updateRoot Gas");

            const smdag = new SMDAG(20);
            let count = 0;

            for (const target of checkpoints) {
                while (count < target - 1) {
                    smdag.registerAsset(`F-${count}`, ethers.keccak256(ethers.toUtf8Bytes(`f${count}`)), deployer.address, DataLevel.RAW, []);
                    count++;
                }
                smdag.registerAsset(`M-${target}`, ethers.keccak256(ethers.toUtf8Bytes(`m${target}`)), deployer.address, DataLevel.RAW, []);
                count++;

                const roots = smdag.getRoots();
                const receipt = await (await smdagVerifier.updateRoot(0, roots.rawRoot)).wait();
                console.log(`  ${target}, ${Number(receipt.gasUsed)}`);
            }
        });
    });

    // ========== 实验5: 超大k优化对比 ==========
    describe("实验5: 超大k下SMDAG验证Gas (k=1~500)", function () {
        it("测量", async function () {
            const largeCounts = [1, 5, 10, 20, 50, 100, 200, 300, 500];
            console.log("\n  === 实验5: 验证Gas vs 超大k (d=1, PROC→RAW) ===");
            console.log("  k, SMDAG验证Gas");

            for (const k of largeCounts) {
                const smdag = new SMDAG(16);
                const rawIds = [];
                for (let i = 0; i < k; i++) {
                    const id = `R5-${k}-${i}`;
                    smdag.registerAsset(id, ethers.keccak256(ethers.toUtf8Bytes(id)), deployer.address, DataLevel.RAW, []);
                    rawIds.push(id);
                }
                const procId = `P5-${k}`;
                smdag.registerAsset(procId, ethers.keccak256(ethers.toUtf8Bytes(procId)), deployer.address, DataLevel.PROCESSED, rawIds);

                const roots = smdag.getRoots();
                await (await smdagVerifier.batchUpdateRoots(roots.rawRoot, roots.procRoot, roots.derivedRoot)).wait();

                const lineageProof = smdag.generateLineageProof(procId, rawIds[0]);
                const steps = lineageProof.proofSteps.map(step => ({
                    childLeafHash: step.childProof.leafHash,
                    childLevel: step.childProof.level,
                    childIndex: step.childProof.index,
                    childSiblings: step.childProof.siblings,
                    parentLeafHash: step.parentProof.leafHash,
                    parentLevel: step.parentProof.level,
                    parentIndex: step.parentProof.index,
                    parentSiblings: step.parentProof.siblings,
                    allParentHashes: step.parentHashes,
                    expectedParentCommitment: step.childParentCommitment
                }));

                const gas = Number(await smdagVerifier.verifyLineage.estimateGas(steps));
                console.log(`  ${k}, ${gas}`);
            }
        });
    });
});
