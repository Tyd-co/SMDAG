# SMDAG: Stratified Merkle DAG

**面向层级数据谱系的分层Merkle-DAG链上验证方案**

> 论文配套代码仓库 | Paper: *SMDAG：面向层级数据谱系的分层Merkle-DAG链上验证方案*

## 概述

SMDAG（Stratified Merkle DAG）是一种面向数据要素"原始—加工—衍生"三级模型的链上高效谱系验证方案。链上仅存储 3 个 Merkle 根（96 字节），通过跨层谱系承诺编码机制，在不存储任何关系列表的前提下实现纯链上谱系验证。

### 核心特性

| 特性 | 说明 |
|------|------|
| 恒定链上存储 | 无论资产规模多大，链上状态始终为 96 字节（3 × 32 bytes） |
| 亚线性验证 | 验证复杂度 O(d·(log n + k))，d为谱系深度，k为父节点数 |
| 多父节点DAG支持 | 原生支持多源数据融合的 DAG 结构 |
| 纯链上可验证 | 不依赖任何链下节点的诚实性 |
| O(1) 注册 | 注册Gas恒定（~72K），与父节点数量k无关 |

### 实验结果摘要

| 指标 | Naive | Merkle+R | HashAcc | SMDAG |
|------|-------|----------|---------|-------|
| 注册Gas (k=50) | 1,336,063 | 56,324 | 78,120 | **72,386** |
| 注册Gas (k=100) | 2,508,651 | 56,348 | 78,144 | **72,386** |
| 链上存储 | O(n·k) | O(n) | O(1) | **O(1) = 96B** |
| 验证复杂度 | O(d·k) | O(d·(logn+logk)) | O(d·n) | O(d·(logn+k)) |
| DAG支持 | Yes | Yes | Yes | **Yes** |
| 纯链上验证 | Yes | No* | Yes | **Yes** |

## 项目结构

```
SMDAG/
├── contracts/                    # Solidity 智能合约 (Solidity 0.8.19)
│   ├── SmdagVerifier.sol         # SMDAG 主验证合约（三层SMT根管理 + 谱系验证）
│   ├── NaiveLineage.sol          # 对比方案A：链上完整存储父节点列表
│   ├── BaseMerkleVerifier.sol    # 对比方案B：Merkle Tree + 链上关系映射
│   └── AccumulatorVerifier.sol   # 对比方案C：哈希累加器
├── lib/                          # JavaScript 链下索引库
│   ├── sparse_merkle_tree.js     # 稀疏Merkle树实现（keccak256，与链上一致）
│   └── smdag.js                  # SMDAG 核心库（注册、proof生成、谱系查询、共同祖先）
├── test/                         # 实验与测试
│   ├── experiment_benchmark.js   # 完整对比实验（论文第6节原始数据来源）
│   ├── slim_benchmark.js         # 精简版实验（快速复现，含超大k测试）
│   └── formal_comparison.js      # 形式化对比测试
├── scripts/                      # 辅助脚本
│   ├── predicted_results.js      # 理论预测结果
│   └── theoretical_analysis.js   # 复杂度理论分析
├── hardhat.config.js             # Hardhat 配置（viaIR=true, optimizer runs=200）
├── package.json                  # 项目依赖
├── .gitignore                    # Git 忽略规则
└── README.md                     # 本文件
```

## 快速开始

### 环境要求

- Node.js >= 16.0
- npm >= 8.0

### 安装与编译

```bash
# 安装依赖
npm install

# 编译合约
npx hardhat compile
```

### 运行实验

```bash
# 精简版实验（推荐，约10分钟完成）
# 包含：注册Gas对比(四方案)、验证Gas对比、可扩展性、增量恒定性、超大k测试
npx hardhat test test/slim_benchmark.js

# 完整版实验（约30分钟）
npx hardhat test test/experiment_benchmark.js
```

### 实验输出示例

```
=== 实验1: 注册Gas vs k ===
k, Naive, Merkle+R, HashAcc, SMDAG
1, 188228, 90536, 112332, 123686
2, 211644, 56348, 78144, 72386
5, 281857, 56348, 78144, 72386
10, 399011, 56336, 78144, 72374
20, 633263, 56324, 78144, 72362
50, 1336063, 56324, 78120, 72386
100, 2508651, 56348, 78144, 72386
```

## 技术方案

### 跨层谱系承诺编码

```
parentCommitment = keccak256(sort(leafHash(p1) || leafHash(p2) || ... || leafHash(pk)))
leafHash(a) = keccak256(encode(a.id, a.fp, a.owner, parentCommitment, a.level))
```

**核心性质**：篡改任何父节点 → parentCommitment变化 → leafHash变化 → SMT root变化 → 链上可检测

### 验证协议

| 协议 | 功能 | 复杂度 |
|------|------|--------|
| verifyMembership | 验证资产存在于对应层SMT | O(log n) |
| verifyParentChild | 验证直接父子关系 | O(log n + k) |
| verifyLineage | 跨层谱系证明（祖先关系） | O(d·(log n + k)) |
| 共同祖先证明 | 两条谱系证明组合 | O(2d·(log n + k)) |

### Root版本绑定

合约维护单调递增版本计数器，每次root更新记录至`rootHistory[v]`。Proof绑定特定版本，不可跨版本重放，支持历史审计。

## 合约接口

```solidity
contract SmdagVerifier {
    bytes32 public rawRoot;
    bytes32 public procRoot;
    bytes32 public derivedRoot;
    
    mapping(uint256 => bytes32[3]) public rootHistory;
    uint256 public rootVersion;

    function updateRoot(uint8 _level, bytes32 _newRoot) external;
    function verifyMembership(bytes32 _leafHash, uint8 _level, uint256 _index, bytes32[] calldata _siblings) external returns (bool);
    function verifyLineage(LineageStep[] calldata _steps) external returns (bool);
}
```

## 实验复现

实验数据可通过 `test/slim_benchmark.js` 完整复现。该脚本包含5组实验：

| 实验 | 内容 | 对应论文章节 |
|------|------|-------------|
| 实验1 | 注册Gas vs 父节点数量 k（四方案） | 6.2 |
| 实验2 | 谱系验证Gas vs k (d=2) | 6.3 |
| 实验3 | SMDAG可扩展性 vs DAG规模 n | 6.4 |
| 实验4 | 增量更新Gas恒定性验证 | 6.2/4.6 |
| 实验5 | 超大k(1~500)下验证Gas增长 | 6.8 |

实验环境：Hardhat本地以太坊网络，Solidity 0.8.19，optimizer runs=200，viaIR=true。

## 许可证

MIT
