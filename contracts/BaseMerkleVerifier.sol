// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/**
 * 方案B: Standard Merkle Tree (基线方案)
 * 代表思路: Certificate Transparency / Ethereum State Trie
 *
 * 设计: 所有资产放入一棵 Merkle Tree，支持成员证明
 *       但不编码 DAG 关系 → 谱系验证需要额外的关系存储
 *
 * 变体选择: 为了公平比较，我们采用 "Merkle Tree + 链上关系映射" 的组合
 *          即: 用 Merkle Tree 做成员证明, 用 mapping 存父子关系
 *          这是 Standard Merkle Tree 应用于谱系场景时的最佳实践
 */
contract BaseMerkleVerifier {

    // 单棵 Merkle Tree 的 root (所有层混合)
    bytes32 public root;

    // 额外的关系存储: child leafHash => parent leafHashes 集合的 root
    // 这是 Standard Merkle Tree 方案处理 DAG 关系的必要补充
    mapping(bytes32 => bytes32) public parentSetRoots;

    uint256 public assetCount;

    event AssetRegistered(bytes32 leafHash, uint256 index);
    event LineageVerified(bytes32 descendant, bytes32 ancestor, bool result);

    /**
     * @dev 注册资产: 更新主树 root + 存储 parentSetRoot
     * 开销 = 1 SSTORE(root) + 1 SSTORE(parentSetRoot) + calldata
     */
    function registerAsset(
        bytes32 _newRoot,
        bytes32 _leafHash,
        bytes32 _parentSetRoot
    ) external {
        root = _newRoot;
        parentSetRoots[_leafHash] = _parentSetRoot;
        assetCount++;
        emit AssetRegistered(_leafHash, assetCount);
    }

    /**
     * @dev 成员证明: 验证某 leaf 在主树中
     */
    function verifyMembership(
        bytes32 _leafHash,
        bytes32[] calldata _siblings,
        uint256 _index
    ) external view returns (bool) {
        return _computeRoot(_leafHash, _siblings, _index) == root;
    }

    /**
     * @dev 谱系验证 (直接父子):
     *   1. 验证 child 在主树中 (Merkle proof)
     *   2. 验证 parent 在 child 的 parentSet 中 (Merkle proof against parentSetRoot)
     *   3. 验证 parent 在主树中 (Merkle proof)
     */
    function verifyParentChild(
        bytes32 _childLeaf,
        bytes32[] calldata _childSiblings,
        uint256 _childIndex,
        bytes32 _parentLeaf,
        bytes32[] calldata _parentSiblings,
        uint256 _parentIndex,
        bytes32[] calldata _parentInSetSiblings,
        uint256 _parentInSetIndex
    ) external view returns (bool) {
        // Step 1: child 在主树中
        if (_computeRoot(_childLeaf, _childSiblings, _childIndex) != root) {
            return false;
        }

        // Step 2: parent 在 child 的 parentSetRoot 中
        bytes32 psRoot = parentSetRoots[_childLeaf];
        if (_computeRoot(_parentLeaf, _parentInSetSiblings, _parentInSetIndex) != psRoot) {
            return false;
        }

        // Step 3: parent 在主树中
        if (_computeRoot(_parentLeaf, _parentSiblings, _parentIndex) != root) {
            return false;
        }

        return true;
    }

    /**
     * @dev 跨层谱系验证: 逐步验证路径上每对父子关系
     */
    function verifyLineage(LineageStep[] calldata _steps) external view returns (bool) {
        for (uint i = 0; i < _steps.length; i++) {
            LineageStep calldata step = _steps[i];

            // 验证 child membership
            if (_computeRoot(step.childLeaf, step.childSiblings, step.childIndex) != root) {
                return false;
            }
            // 验证 parent in child's parentSet
            bytes32 psRoot = parentSetRoots[step.childLeaf];
            if (_computeRoot(step.parentLeaf, step.parentInSetSiblings, step.parentInSetIndex) != psRoot) {
                return false;
            }
            // 验证 parent membership
            if (_computeRoot(step.parentLeaf, step.parentSiblings, step.parentIndex) != root) {
                return false;
            }
        }
        return true;
    }

    function _computeRoot(
        bytes32 _leaf,
        bytes32[] calldata _siblings,
        uint256 _index
    ) internal pure returns (bytes32) {
        bytes32 hash = _leaf;
        for (uint i = 0; i < _siblings.length; i++) {
            if (_index % 2 == 0) {
                hash = _efficientHash(hash, _siblings[i]);
            } else {
                hash = _efficientHash(_siblings[i], hash);
            }
            _index /= 2;
        }
        return hash;
    }

    function _efficientHash(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        if (a <= b) return keccak256(abi.encodePacked(a, b));
        return keccak256(abi.encodePacked(b, a));
    }

    struct LineageStep {
        bytes32 childLeaf;
        bytes32[] childSiblings;
        uint256 childIndex;
        bytes32 parentLeaf;
        bytes32[] parentSiblings;
        uint256 parentIndex;
        bytes32[] parentInSetSiblings;
        uint256 parentInSetIndex;
    }
}
