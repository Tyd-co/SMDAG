// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/**
 * 方案C: Hash Accumulator (哈希累加器方案)
 * 代表思路: 基于哈希链的集合承诺
 *
 * 说明: 真正的 RSA Accumulator 需要可信设置且 EVM 中 modexp 开销极高
 *       为了公平对比，我们实现一种基于哈希的简化累加器:
 *       - 集合承诺 = H(H(H(seed || elem1) || elem2) || elem3)
 *       - 成员证明需要提供"从 seed 到当前值的完整哈希链"
 *       - proof size = O(n)，这是哈希累加器的固有限制
 *
 * 这代表了 "不使用 Merkle Tree，用累加器做集合承诺" 的技术路线
 * 与 vChain 使用的 ADS 思路类似但更适合 EVM 环境
 */
contract AccumulatorVerifier {

    // 全局资产累加器值
    bytes32 public globalAccumulator;

    // 每个资产的父节点集合累加器
    mapping(bytes32 => bytes32) public parentAccumulators;

    // 资产存在性快速检查 (辅助)
    mapping(bytes32 => bool) public assetExists;

    uint256 public assetCount;

    event AssetRegistered(bytes32 leafHash);

    /**
     * @dev 注册资产: 更新全局累加器 + 存父节点累加器
     * 全局累加器: acc_new = H(acc_old || newElement)
     */
    function registerAsset(
        bytes32 _leafHash,
        bytes32 _parentAccValue
    ) external {
        require(!assetExists[_leafHash], "Already exists");

        // 更新全局累加器
        globalAccumulator = keccak256(abi.encodePacked(globalAccumulator, _leafHash));

        // 存储父节点累加器值
        parentAccumulators[_leafHash] = _parentAccValue;

        assetExists[_leafHash] = true;
        assetCount++;

        emit AssetRegistered(_leafHash);
    }

    /**
     * @dev 成员证明: 验证某元素在全局累加器中
     * 需要提供从 seed 到 current accumulator 的完整哈希链
     * proof = [所有在 target 之前加入的元素, target, 所有在 target 之后加入的元素]
     *
     * 注意: 哈希累加器的成员证明是 O(n)，不是 O(log n)
     *       这是与 Merkle Tree 的本质区别
     */
    function verifyMembership(
        bytes32 _target,
        bytes32[] calldata _allElements,
        uint256 _targetIndex
    ) external view returns (bool) {
        require(_targetIndex < _allElements.length, "Index out of range");
        require(_allElements[_targetIndex] == _target, "Target mismatch");

        // 重算累加器
        bytes32 acc = bytes32(0);
        for (uint i = 0; i < _allElements.length; i++) {
            acc = keccak256(abi.encodePacked(acc, _allElements[i]));
        }

        return acc == globalAccumulator;
    }

    /**
     * @dev 谱系验证:
     *   1. 验证 child 存在 (全局累加器成员证明)
     *   2. 验证 parent 在 child 的 parentAccumulator 中
     *   3. 验证 parent 存在 (全局累加器成员证明)
     */
    function verifyParentChild(
        bytes32 _childLeaf,
        bytes32[] calldata _globalElements,
        uint256 _childGlobalIndex,
        bytes32 _parentLeaf,
        uint256 _parentGlobalIndex,
        bytes32[] calldata _parentSetElements,
        uint256 _parentInSetIndex
    ) external view returns (bool) {
        // Step 1: child 在全局累加器中
        require(_childGlobalIndex < _globalElements.length, "Child index OOB");
        require(_globalElements[_childGlobalIndex] == _childLeaf, "Child mismatch");

        bytes32 acc = bytes32(0);
        for (uint i = 0; i < _globalElements.length; i++) {
            acc = keccak256(abi.encodePacked(acc, _globalElements[i]));
        }
        if (acc != globalAccumulator) return false;

        // Step 2: parent 在 child 的父节点累加器中
        require(_parentInSetIndex < _parentSetElements.length, "Parent set index OOB");
        require(_parentSetElements[_parentInSetIndex] == _parentLeaf, "Parent set mismatch");

        bytes32 parentAcc = bytes32(0);
        for (uint i = 0; i < _parentSetElements.length; i++) {
            parentAcc = keccak256(abi.encodePacked(parentAcc, _parentSetElements[i]));
        }
        if (parentAcc != parentAccumulators[_childLeaf]) return false;

        // Step 3: parent 也在全局累加器中
        require(_parentGlobalIndex < _globalElements.length, "Parent index OOB");
        require(_globalElements[_parentGlobalIndex] == _parentLeaf, "Parent global mismatch");

        return true;
    }
}
