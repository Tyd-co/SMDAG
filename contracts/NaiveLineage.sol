// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/**
 * 朴素方案合约 (Baseline)
 * 直接在链上存储完整的父节点列表
 * 用于与 SMDAG 方案做 Gas 开销对比
 */
contract NaiveLineage {

    struct DataAsset {
        string assetId;
        bytes32 fingerprint;
        address owner;
        uint8 level; // 0=RAW, 1=PROCESSED, 2=DERIVED
        string[] parentAssets; // 完整的父节点ID列表（全部存链上）
        uint256 registerTime;
        bool exists;
    }

    mapping(string => DataAsset) public assets;
    uint256 public assetCount;

    event AssetRegistered(string assetId, uint8 level, uint256 parentCount);

    /**
     * @dev 注册资产 (朴素方式：父节点列表全部存链上)
     * Gas 随父节点数量线性增长
     */
    function registerAsset(
        string memory _assetId,
        bytes32 _fingerprint,
        uint8 _level,
        string[] memory _parentAssets
    ) external {
        require(!assets[_assetId].exists, "Already exists");

        assets[_assetId] = DataAsset({
            assetId: _assetId,
            fingerprint: _fingerprint,
            owner: msg.sender,
            level: _level,
            parentAssets: _parentAssets,
            registerTime: block.timestamp,
            exists: true
        });

        assetCount++;
        emit AssetRegistered(_assetId, _level, _parentAssets.length);
    }

    /**
     * @dev 验证谱系 (朴素方式：链上遍历查找)
     * 验证 _descendant 是否源自 _ancestor
     * 最坏 Gas = O(n × m)，n=中间节点数，m=每节点父节点数
     */
    function verifyLineage(
        string memory _descendant,
        string memory _ancestor,
        string[] memory _path // 调用者提供中间路径
    ) external view returns (bool) {
        // 验证路径首尾
        require(
            keccak256(bytes(_path[0])) == keccak256(bytes(_descendant)),
            "Path must start with descendant"
        );
        require(
            keccak256(bytes(_path[_path.length - 1])) == keccak256(bytes(_ancestor)),
            "Path must end with ancestor"
        );

        // 逐步验证路径上每对相邻节点的父子关系
        for (uint i = 0; i < _path.length - 1; i++) {
            string memory child = _path[i];
            string memory parent = _path[i + 1];

            // 检查 parent 是否在 child 的 parentAssets 中
            bool found = false;
            DataAsset storage childAsset = assets[child];
            for (uint j = 0; j < childAsset.parentAssets.length; j++) {
                if (keccak256(bytes(childAsset.parentAssets[j])) == keccak256(bytes(parent))) {
                    found = true;
                    break;
                }
            }

            if (!found) return false;
        }

        return true;
    }

    /**
     * @dev 查询资产的父节点数量
     */
    function getParentCount(string memory _assetId) external view returns (uint256) {
        return assets[_assetId].parentAssets.length;
    }
}
