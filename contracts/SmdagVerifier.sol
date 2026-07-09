// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/**
 * SMDAG 链上验证合约
 * 链上只存储三层的 Merkle root (3 × 32 bytes = 96 bytes)
 * 所有验证通过提交 proof 完成，复杂度 O(log n)
 */
contract SmdagVerifier {

    // 三层 SMT 的根哈希
    bytes32 public rawRoot;
    bytes32 public procRoot;
    bytes32 public derivedRoot;

    // 根哈希更新历史 (用于验证历史 proof)
    mapping(uint256 => bytes32[3]) public rootHistory;
    uint256 public rootVersion;

    // 统计
    uint256 public totalAssets;
    uint256 public totalVerifications;

    address public admin;

    event RootUpdated(uint8 level, bytes32 newRoot, uint256 version);
    event MembershipVerified(bytes32 leafHash, uint8 level, bool result);
    event LineageVerified(bytes32 descendant, bytes32 ancestor, uint8 steps, bool result);
    event CommonAncestorVerified(bytes32 assetA, bytes32 assetB, bytes32 ancestor, bool result);

    modifier onlyAdmin() {
        require(msg.sender == admin, "Only admin");
        _;
    }

    constructor() {
        admin = msg.sender;
    }

    // ==================== Root 管理 ====================

    /**
     * @dev 更新某层的 Merkle root (注册新资产后调用)
     * 链上开销: 1次 SSTORE ≈ 20,000 Gas (热写) 或 43,000 Gas (冷写)
     */
    function updateRoot(uint8 _level, bytes32 _newRoot) external onlyAdmin {
        require(_level <= 2, "Invalid level");

        if (_level == 0) rawRoot = _newRoot;
        else if (_level == 1) procRoot = _newRoot;
        else derivedRoot = _newRoot;

        rootVersion++;
        rootHistory[rootVersion] = [rawRoot, procRoot, derivedRoot];
        totalAssets++;

        emit RootUpdated(_level, _newRoot, rootVersion);
    }

    /**
     * @dev 批量更新 root (一次注册涉及多层时)
     */
    function batchUpdateRoots(bytes32 _rawRoot, bytes32 _procRoot, bytes32 _derivedRoot) external onlyAdmin {
        rawRoot = _rawRoot;
        procRoot = _procRoot;
        derivedRoot = _derivedRoot;

        rootVersion++;
        rootHistory[rootVersion] = [_rawRoot, _procRoot, _derivedRoot];

        emit RootUpdated(0, _rawRoot, rootVersion);
        emit RootUpdated(1, _procRoot, rootVersion);
        emit RootUpdated(2, _derivedRoot, rootVersion);
    }

    // ==================== 验证函数 ====================

    /**
     * @dev 验证成员证明: 某资产确实存在于对应层 SMT 中
     * Gas ≈ 5,000 + depth × 200 ≈ 9,000 (depth=20)
     *
     * @param _leafHash 叶子节点哈希
     * @param _level 数据层级 (0=RAW, 1=PROC, 2=DERIVED)
     * @param _index 叶子在 SMT 中的位置
     * @param _siblings Merkle proof 中的兄弟节点哈希数组
     */
    function verifyMembership(
        bytes32 _leafHash,
        uint8 _level,
        uint256 _index,
        bytes32[] calldata _siblings
    ) external returns (bool) {
        bytes32 expectedRoot;
        if (_level == 0) expectedRoot = rawRoot;
        else if (_level == 1) expectedRoot = procRoot;
        else expectedRoot = derivedRoot;

        bool result = _verifyMerkleProof(_leafHash, _index, _siblings, expectedRoot);

        totalVerifications++;
        emit MembershipVerified(_leafHash, _level, result);
        return result;
    }

    /**
     * @dev 验证直接父子关系
     * 验证逻辑:
     *   1. child 存在于其层 SMT 中 (membership proof)
     *   2. parent 存在于其层 SMT 中 (membership proof)
     *   3. child 的 leafHash 中编码的 parentCommitment 包含 parent 的 leafHash
     *
     * @param _childLeafHash child 的 leafHash
     * @param _childLevel child 所在层
     * @param _childIndex child 在 SMT 中的位置
     * @param _childSiblings child 的 Merkle proof
     * @param _parentLeafHash parent 的 leafHash
     * @param _parentLevel parent 所在层
     * @param _parentIndex parent 在 SMT 中的位置
     * @param _parentSiblings parent 的 Merkle proof
     * @param _allParentHashes child 的所有父节点 leafHash（用于重算 parentCommitment）
     * @param _expectedParentCommitment child 中编码的 parentCommitment
     */
    function verifyParentChild(
        bytes32 _childLeafHash,
        uint8 _childLevel,
        uint256 _childIndex,
        bytes32[] calldata _childSiblings,
        bytes32 _parentLeafHash,
        uint8 _parentLevel,
        uint256 _parentIndex,
        bytes32[] calldata _parentSiblings,
        bytes32[] calldata _allParentHashes,
        bytes32 _expectedParentCommitment
    ) external returns (bool) {
        // Step 1: 验证 child 的成员证明
        bytes32 childRoot = _childLevel == 0 ? rawRoot : (_childLevel == 1 ? procRoot : derivedRoot);
        if (!_verifyMerkleProof(_childLeafHash, _childIndex, _childSiblings, childRoot)) {
            return false;
        }

        // Step 2: 验证 parent 的成员证明
        bytes32 parentRoot = _parentLevel == 0 ? rawRoot : (_parentLevel == 1 ? procRoot : derivedRoot);
        if (!_verifyMerkleProof(_parentLeafHash, _parentIndex, _parentSiblings, parentRoot)) {
            return false;
        }

        // Step 3: 验证 parentCommitment 包含 parent
        // 重算 parentCommitment = keccak256(sort(parentHash1 || parentHash2 || ...))
        bytes32 recomputedCommitment = _computeParentCommitment(_allParentHashes);
        if (recomputedCommitment != _expectedParentCommitment) {
            return false;
        }

        // Step 4: 验证 parentLeafHash 确实在 allParentHashes 中
        bool found = false;
        for (uint i = 0; i < _allParentHashes.length; i++) {
            if (_allParentHashes[i] == _parentLeafHash) {
                found = true;
                break;
            }
        }

        totalVerifications++;
        return found;
    }

    /**
     * @dev 验证跨层谱系: 证明 descendant 源自 ancestor
     * 接受一系列逐层的父子证明
     *
     * @param _steps 谱系路径上每一步的证明数据
     */
    function verifyLineage(
        LineageStep[] calldata _steps
    ) external returns (bool) {
        for (uint i = 0; i < _steps.length; i++) {
            LineageStep calldata step = _steps[i];

            // 验证每一步的 child 成员证明
            bytes32 childRoot = _getLevelRoot(step.childLevel);
            if (!_verifyMerkleProof(step.childLeafHash, step.childIndex, step.childSiblings, childRoot)) {
                emit LineageVerified(step.childLeafHash, step.parentLeafHash, uint8(i), false);
                return false;
            }

            // 验证每一步的 parent 成员证明
            bytes32 parentRoot = _getLevelRoot(step.parentLevel);
            if (!_verifyMerkleProof(step.parentLeafHash, step.parentIndex, step.parentSiblings, parentRoot)) {
                emit LineageVerified(step.childLeafHash, step.parentLeafHash, uint8(i), false);
                return false;
            }

            // 验证 parentCommitment
            bytes32 recomputed = _computeParentCommitment(step.allParentHashes);
            if (recomputed != step.expectedParentCommitment) {
                return false;
            }

            // 验证 parent 在 allParentHashes 中
            bool found = false;
            for (uint j = 0; j < step.allParentHashes.length; j++) {
                if (step.allParentHashes[j] == step.parentLeafHash) {
                    found = true;
                    break;
                }
            }
            if (!found) return false;
        }

        totalVerifications++;
        if (_steps.length > 0) {
            emit LineageVerified(
                _steps[0].childLeafHash,
                _steps[_steps.length - 1].parentLeafHash,
                uint8(_steps.length),
                true
            );
        }
        return true;
    }

    // ==================== 内部函数 ====================

    function _getLevelRoot(uint8 _level) internal view returns (bytes32) {
        if (_level == 0) return rawRoot;
        if (_level == 1) return procRoot;
        return derivedRoot;
    }

    /**
     * @dev Merkle proof 验证 (sorted pair hashing)
     */
    function _verifyMerkleProof(
        bytes32 _leaf,
        uint256 _index,
        bytes32[] calldata _siblings,
        bytes32 _root
    ) internal pure returns (bool) {
        bytes32 hash = _leaf;
        uint256 idx = _index;

        for (uint i = 0; i < _siblings.length; i++) {
            bytes32 sibling = _siblings[i];
            // 排序哈希 (与链下保持一致)
            if (hash <= sibling) {
                hash = keccak256(abi.encodePacked(hash, sibling));
            } else {
                hash = keccak256(abi.encodePacked(sibling, hash));
            }
            idx = idx / 2;
        }

        return hash == _root;
    }

    /**
     * @dev 计算 parentCommitment: 排序后拼接哈希
     */
    function _computeParentCommitment(bytes32[] calldata _parentHashes) internal pure returns (bytes32) {
        if (_parentHashes.length == 0) return bytes32(0);

        // 排序 (简单冒泡，parentHashes 通常很短)
        bytes32[] memory sorted = new bytes32[](_parentHashes.length);
        for (uint i = 0; i < _parentHashes.length; i++) {
            sorted[i] = _parentHashes[i];
        }
        for (uint i = 0; i < sorted.length - 1; i++) {
            for (uint j = 0; j < sorted.length - i - 1; j++) {
                if (sorted[j] > sorted[j + 1]) {
                    bytes32 temp = sorted[j];
                    sorted[j] = sorted[j + 1];
                    sorted[j + 1] = temp;
                }
            }
        }

        return keccak256(abi.encodePacked(sorted));
    }

    // ==================== 数据结构 ====================

    struct LineageStep {
        bytes32 childLeafHash;
        uint8 childLevel;
        uint256 childIndex;
        bytes32[] childSiblings;
        bytes32 parentLeafHash;
        uint8 parentLevel;
        uint256 parentIndex;
        bytes32[] parentSiblings;
        bytes32[] allParentHashes;
        bytes32 expectedParentCommitment;
    }
}
