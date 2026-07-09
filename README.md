# SMDAG: Stratified Merkle DAG

面向层级数据谱系的分层Merkle-DAG链上验证方案

## 概述

SMDAG（Stratified Merkle DAG）是一种面向数据要素"原始—加工—衍生"三级模型的链上高效谱系验证方案。链上仅存储 3 个 Merkle 根（96 字节），通过跨层谱系承诺编码机制，在不存储任何关系列表的前提下实现纯链上谱系验证。

### 核心特性

- **恒定链上存储**：无论资产规模多大，链上状态始终为 96 字节（3 × 32 bytes）
- **亚线性验证**：验证复杂度 O(d·(log n + k))，d为谱系深度，k为父节点数
- **多父节点DAG支持**：原生支持多源数据融合的 DAG 结构
- **纯链上可验证**：不依赖任何链下节点的诚实性

## 项目结构

```
SMDAG/
├── contracts/                    # Solidity 智能合约
│   ├── SmdagVerifier.sol         # SMDAG 主验证合约（三层SMT根管理 + 验证逻辑）
│   ├── NaiveLineage.sol          # 对比方案A：链上完整存储父节点列表
│   ├── BaseMerkleVerifier.sol    # 对比方案B：Merkle Tree + 链上关系映射
│   └── AccumulatorVerifier.sol   # 对比方案C：哈希累加器
├── lib/                          # JavaScript 链下索引库
│   ├── sparse_merkle_tree.js     # 稀疏Merkle树实现（与链上验证一致的哈希逻辑）
│   └── smdag.js                  # SMDAG 核心库（注册、proof生成、谱系查询）
├── test/                         # 实验与测试
│   ├── experiment_benchmark.js   # 完整对比实验（论文第6节数据来源）
│   └── formal_comparison.js      # 形式化对比测试
├── scripts/                      # 辅助脚本
│   ├── predicted_results.js      # 理论预测结果
│   └── theoretical_analysis.js   # 复杂度理论分析
├── hardhat.config.js             # Hardhat 配置
└── package.json
```

## 快速开始

### 环境要求

- Node.js >= 16.0
- npm >= 8.0

### 安装

```bash
npm install
```

### 编译合约

```bash
npx hardhat compile
```

### 运行完整实验

```bash
npx hardhat test test/experiment_benchmark.js --timeout 300000
```

运行后将输出 6 组实验结果：

| 实验 | 内容 | 对应论文章节 |
|------|------|-------------|
| 实验1 | 注册Gas vs 父节点数量 | 6.2 |
| 实验2 | 谱系验证Gas对比 | 6.3 |
| 实验3 | SMDAG可扩展性（DAG规模） | 6.4 |
| 实验4 | 增量更新开销 | 6.2 |
| 实验5 | Proof大小分析 | 6.5 |
| 实验6 | 共同祖先查询验证 | 4.5 |

### 查看Gas报告

```bash
REPORT_GAS=true npx hardhat test
```

## 技术方案说明

### 跨层谱系承诺编码

```
parentCommitment = keccak256(sort(leafHash(p1) || leafHash(p2) || ... || leafHash(pk)))
leafHash(a) = keccak256(a.id || a.fp || a.owner || parentCommitment || a.level)
```

关键性质：篡改任何父节点信息 → parentCommitment 变化 → leafHash 变化 → 根哈希变化 → 链上可检测。

### 验证协议

1. **成员证明**：验证资产存在于对应层 SMT，O(log n)
2. **父子证明**：验证直接父子关系，O(log n + k)
3. **跨层谱系证明**：沿路径逐段验证，O(d·(log n + k))
4. **共同祖先证明**：两条独立谱系证明组合

## 实验结果摘要

| 指标 | Naive | Merkle+R | HashAcc | SMDAG |
|------|-------|----------|---------|-------|
| 注册Gas (k=50) | ~2.6M | ~65K | ~68K | ~118K |
| 链上存储 | O(n·k) | O(n) | O(1) | **O(1) = 96B** |
| 验证复杂度 | O(n·k) | O(log n + log k) | O(n) | O(d·(log n+k)) |
| DAG支持 | Yes | Yes | Yes | **Yes** |
| 纯链上验证 | Yes | No* | Yes | **Yes** |

*Merkle+R 依赖链上 parentSetRoot 映射存储

## 许可证

MIT
