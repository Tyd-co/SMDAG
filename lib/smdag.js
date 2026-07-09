/**
 * Stratified Merkle DAG (SMDAG) 实现
 * 分层默克尔有向无环图 — 数据谱系的链下管理工具
 *
 * 核心设计:
 * - 三层分别维护一棵 SMT: rawTree, procTree, derivedTree
 * - 每个节点的 leafHash 中编码了 parentCommitment（谱系绑定）
 * - 提供跨层谱系证明的生成能力
 */

const { ethers } = require("hardhat");
const { SparseMerkleTree, ZERO_VALUE } = require("./sparse_merkle_tree");

const TREE_DEPTH = 20; // 2^20 = 1M 最大资产数/层

// 数据级别常量
const DataLevel = {
    RAW: 0,
    PROCESSED: 1,
    DERIVED: 2
};

class SMDAG {
    constructor(depth = TREE_DEPTH) {
        this.depth = depth;
        this.rawTree = new SparseMerkleTree(depth);
        this.procTree = new SparseMerkleTree(depth);
        this.derivedTree = new SparseMerkleTree(depth);

        // 资产注册表 (链下完整数据)
        this.assets = new Map(); // assetId => { level, fingerprint, owner, parents, leafHash, index }
    }

    /**
     * 获取对应层级的树
     */
    _getTree(level) {
        switch (level) {
            case DataLevel.RAW: return this.rawTree;
            case DataLevel.PROCESSED: return this.procTree;
            case DataLevel.DERIVED: return this.derivedTree;
            default: throw new Error("Invalid data level");
        }
    }

    /**
     * 计算父节点承诺
     * parentCommitment = keccak256(sort(parentHash1 || parentHash2 || ...))
     * 如果无父节点，返回 ZERO_VALUE
     */
    computeParentCommitment(parentAssetIds) {
        if (parentAssetIds.length === 0) {
            return ZERO_VALUE;
        }

        // 获取各父节点的 leafHash
        const parentHashes = parentAssetIds.map(pid => {
            const parent = this.assets.get(pid);
            if (!parent) throw new Error(`Parent asset ${pid} not found`);
            return parent.leafHash;
        });

        // 排序后拼接哈希（确保不同顺序产生相同承诺）
        parentHashes.sort();
        const packed = ethers.concat(parentHashes);
        return ethers.keccak256(packed);
    }

    /**
     * 计算叶子节点哈希
     * leafHash = keccak256(assetId || fingerprint || owner || parentCommitment || level)
     */
    computeLeafHash(assetId, fingerprint, owner, parentCommitment, level) {
        return ethers.keccak256(
            ethers.AbiCoder.defaultAbiCoder().encode(
                ["string", "bytes32", "address", "bytes32", "uint8"],
                [assetId, fingerprint, owner, parentCommitment, level]
            )
        );
    }

    /**
     * 注册数据资产
     * @returns {object} { leafHash, index, newRoot }
     */
    registerAsset(assetId, fingerprint, owner, level, parentAssetIds = []) {
        if (this.assets.has(assetId)) {
            throw new Error(`Asset ${assetId} already registered`);
        }

        // 验证父节点存在（加工/衍生数据必须有父节点）
        if ((level === DataLevel.PROCESSED || level === DataLevel.DERIVED) && parentAssetIds.length === 0) {
            throw new Error("Processed/Derived data must have parent assets");
        }

        // 计算 parentCommitment
        const parentCommitment = this.computeParentCommitment(parentAssetIds);

        // 计算 leafHash
        const leafHash = this.computeLeafHash(assetId, fingerprint, owner, parentCommitment, level);

        // 确定叶子在对应层 SMT 中的位置
        const index = SparseMerkleTree.keyToIndex(assetId, this.depth);

        // 插入对应层的 SMT
        const tree = this._getTree(level);
        tree.insert(index, leafHash);

        // 记录到本地注册表
        this.assets.set(assetId, {
            assetId,
            level,
            fingerprint,
            owner,
            parents: parentAssetIds,
            parentCommitment,
            leafHash,
            index
        });

        return {
            leafHash,
            index,
            newRoot: tree.getRoot()
        };
    }

    /**
     * 获取三层根 (链上只需存储这3个bytes32)
     */
    getRoots() {
        return {
            rawRoot: this.rawTree.getRoot(),
            procRoot: this.procTree.getRoot(),
            derivedRoot: this.derivedTree.getRoot()
        };
    }

    /**
     * 生成成员证明: 证明某资产存在于对应层 SMT 中
     */
    generateMembershipProof(assetId) {
        const asset = this.assets.get(assetId);
        if (!asset) throw new Error(`Asset ${assetId} not found`);

        const tree = this._getTree(asset.level);
        const proof = tree.generateProof(asset.index);

        return {
            assetId,
            level: asset.level,
            leafHash: asset.leafHash,
            index: asset.index,
            siblings: proof.siblings,
            root: proof.root
        };
    }

    /**
     * 生成直接父子证明: 证明 childId 的父节点包含 parentId
     * 返回: membership proof of child + parent list + membership proof of parent
     */
    generateParentProof(childId, parentId) {
        const child = this.assets.get(childId);
        const parent = this.assets.get(parentId);
        if (!child) throw new Error(`Child asset ${childId} not found`);
        if (!parent) throw new Error(`Parent asset ${parentId} not found`);

        // 验证确实是父子关系
        if (!child.parents.includes(parentId)) {
            throw new Error(`${parentId} is not a parent of ${childId}`);
        }

        // 1. child 的成员证明
        const childProof = this.generateMembershipProof(childId);

        // 2. parent 的成员证明
        const parentProof = this.generateMembershipProof(parentId);

        // 3. 父节点列表（用于重新计算 parentCommitment 验证）
        const parentHashes = child.parents.map(pid => this.assets.get(pid).leafHash);
        parentHashes.sort();

        return {
            childProof,
            parentProof,
            parentHashes, // 完整父节点哈希列表（验证者重算 parentCommitment）
            childParentCommitment: child.parentCommitment
        };
    }

    /**
     * 生成跨层谱系证明: 证明 descendantId 源自 ancestorId
     * 沿着谱系路径，逐层提供父子证明
     *
     * @returns {object} { path: [{childProof, parentProof, parentHashes}], ... }
     */
    generateLineageProof(descendantId, ancestorId) {
        const descendant = this.assets.get(descendantId);
        const ancestor = this.assets.get(ancestorId);
        if (!descendant) throw new Error(`Descendant ${descendantId} not found`);
        if (!ancestor) throw new Error(`Ancestor ${ancestorId} not found`);

        // BFS 找到从 descendant 到 ancestor 的路径
        const path = this._findPath(descendantId, ancestorId);
        if (!path) {
            throw new Error(`No lineage path from ${descendantId} to ${ancestorId}`);
        }

        // 逐段生成父子证明
        const proofSteps = [];
        for (let i = 0; i < path.length - 1; i++) {
            const childId = path[i];
            const parentId = path[i + 1];
            proofSteps.push(this.generateParentProof(childId, parentId));
        }

        return {
            descendantId,
            ancestorId,
            pathLength: path.length,
            path,
            proofSteps
        };
    }

    /**
     * BFS 查找从 descendant 到 ancestor 的路径（沿 parents 方向）
     */
    _findPath(fromId, toId) {
        if (fromId === toId) return [fromId];

        const queue = [[fromId]];
        const visited = new Set();

        while (queue.length > 0) {
            const currentPath = queue.shift();
            const currentId = currentPath[currentPath.length - 1];

            if (visited.has(currentId)) continue;
            visited.add(currentId);

            const current = this.assets.get(currentId);
            if (!current) continue;

            for (const parentId of current.parents) {
                const newPath = [...currentPath, parentId];
                if (parentId === toId) return newPath;
                queue.push(newPath);
            }
        }

        return null; // 不可达
    }

    /**
     * 生成共同祖先证明: 证明 assetA 和 assetB 有共同祖先 commonAncestorId
     */
    generateCommonAncestorProof(assetAId, assetBId, commonAncestorId) {
        const proofA = this.generateLineageProof(assetAId, commonAncestorId);
        const proofB = this.generateLineageProof(assetBId, commonAncestorId);

        return {
            assetA: assetAId,
            assetB: assetBId,
            commonAncestor: commonAncestorId,
            lineageProofA: proofA,
            lineageProofB: proofB
        };
    }

    /**
     * 找到两个资产的所有共同祖先
     */
    findCommonAncestors(assetAId, assetBId) {
        const ancestorsA = this._getAllAncestors(assetAId);
        const ancestorsB = this._getAllAncestors(assetBId);

        return [...ancestorsA].filter(id => ancestorsB.has(id));
    }

    /**
     * 获取某资产的所有祖先节点
     */
    _getAllAncestors(assetId) {
        const ancestors = new Set();
        const queue = [assetId];

        while (queue.length > 0) {
            const current = queue.shift();
            const asset = this.assets.get(current);
            if (!asset) continue;

            for (const parentId of asset.parents) {
                if (!ancestors.has(parentId)) {
                    ancestors.add(parentId);
                    queue.push(parentId);
                }
            }
        }

        return ancestors;
    }

    /**
     * 计算 proof 的字节大小（用于实验分析）
     */
    static getProofSize(lineageProof) {
        let totalBytes = 0;
        for (const step of lineageProof.proofSteps) {
            // 每个 sibling 是 32 bytes
            totalBytes += step.childProof.siblings.length * 32;
            totalBytes += step.parentProof.siblings.length * 32;
            // parentHashes
            totalBytes += step.parentHashes.length * 32;
            // leafHash, index 等固定开销
            totalBytes += 32 * 4; // leafHash x2, parentCommitment, index
        }
        return totalBytes;
    }
}

module.exports = { SMDAG, DataLevel, TREE_DEPTH };
