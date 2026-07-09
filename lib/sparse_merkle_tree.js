/**
 * Sparse Merkle Tree (SMT) 实现
 * 用于链下构建树、生成 Merkle proof
 *
 * 特点:
 * - 固定深度（160位，对应 address 空间）简化为可配置深度
 * - 支持 inclusion proof 和 exclusion proof
 * - 使用 keccak256 与 Solidity 链上验证保持一致
 */

const { ethers } = require("hardhat");

const ZERO_VALUE = "0x0000000000000000000000000000000000000000000000000000000000000000";

class SparseMerkleTree {
    /**
     * @param {number} depth - 树的深度 (决定最大叶子数 = 2^depth)
     */
    constructor(depth = 20) {
        this.depth = depth;
        this.leaves = new Map(); // key (uint) => value (bytes32)
        this.zeroHashes = this._computeZeroHashes();
        this.nodes = new Map(); // 缓存中间节点
    }

    /**
     * 预计算每一层的零值哈希
     * zeroHashes[0] = H(0x00...0 || 0x00...0) 最底层
     * zeroHashes[depth-1] = 空树的根
     */
    _computeZeroHashes() {
        const zeros = [ZERO_VALUE];
        for (let i = 1; i <= this.depth; i++) {
            zeros.push(this._hashPair(zeros[i - 1], zeros[i - 1]));
        }
        return zeros;
    }

    /**
     * Solidity 兼容的哈希: keccak256(abi.encodePacked(left, right))
     * 注意: 为了保证排序一致性，左小右大
     */
    _hashPair(left, right) {
        // 排序确保验证时无需额外信息确定左右位置
        if (left > right) {
            [left, right] = [right, left];
        }
        return ethers.keccak256(ethers.concat([left, right]));
    }

    /**
     * 将 assetId (string) 映射为叶子索引
     * 使用 keccak256 哈希后取模
     */
    static keyToIndex(key, depth) {
        const hash = ethers.keccak256(ethers.toUtf8Bytes(key));
        const bigIndex = BigInt(hash) % BigInt(2 ** depth);
        return Number(bigIndex);
    }

    /**
     * 插入/更新一个叶子节点
     * @param {number} index - 叶子位置
     * @param {string} value - bytes32 值
     */
    insert(index, value) {
        this.leaves.set(index, value);
        this._invalidateCache(index);
    }

    /**
     * 使缓存失效（从叶子到根的路径）
     */
    _invalidateCache(index) {
        let pos = index;
        for (let level = 0; level < this.depth; level++) {
            const parentPos = Math.floor(pos / 2);
            const cacheKey = `${level + 1}:${parentPos}`;
            this.nodes.delete(cacheKey);
            pos = parentPos;
        }
    }

    /**
     * 获取某层某位置的节点值
     */
    _getNode(level, index) {
        if (level === 0) {
            return this.leaves.get(index) || ZERO_VALUE;
        }

        const cacheKey = `${level}:${index}`;
        if (this.nodes.has(cacheKey)) {
            return this.nodes.get(cacheKey);
        }

        const left = this._getNode(level - 1, index * 2);
        const right = this._getNode(level - 1, index * 2 + 1);

        let hash;
        if (left === ZERO_VALUE && right === ZERO_VALUE) {
            hash = this.zeroHashes[level];
        } else {
            hash = this._hashPair(left, right);
        }

        this.nodes.set(cacheKey, hash);
        return hash;
    }

    /**
     * 计算当前树根
     */
    getRoot() {
        if (this.leaves.size === 0) {
            return this.zeroHashes[this.depth];
        }
        return this._getNode(this.depth, 0);
    }

    /**
     * 生成 Merkle inclusion proof
     * @param {number} index - 叶子位置
     * @returns {object} proof 对象 { leaf, index, siblings }
     */
    generateProof(index) {
        const siblings = [];
        let pos = index;

        for (let level = 0; level < this.depth; level++) {
            const siblingPos = pos % 2 === 0 ? pos + 1 : pos - 1;
            siblings.push(this._getNode(level, siblingPos));
            pos = Math.floor(pos / 2);
        }

        return {
            leaf: this.leaves.get(index) || ZERO_VALUE,
            index: index,
            siblings: siblings,
            root: this.getRoot()
        };
    }

    /**
     * 本地验证 proof (用于调试)
     */
    verifyProof(proof) {
        let hash = proof.leaf;
        let index = proof.index;

        for (let i = 0; i < proof.siblings.length; i++) {
            const sibling = proof.siblings[i];
            if (index % 2 === 0) {
                hash = this._hashPair(hash, sibling);
            } else {
                hash = this._hashPair(sibling, hash);
            }
            index = Math.floor(index / 2);
        }

        return hash === proof.root;
    }

    /**
     * 获取树中叶子数量
     */
    get size() {
        return this.leaves.size;
    }
}

module.exports = { SparseMerkleTree, ZERO_VALUE };
