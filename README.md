# 试卷审校编辑台

编辑试卷题目，标注审校意见与修改痕迹，保存后可按版本对比审校过程。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 题目编辑 | `question` | 题目编辑 | 题目标题、题目正文、试卷编号 |
| 选项编排 | `option` | 选项编排 | 题目编号、选项编号、选项内容 |
| 答案设置 | `answer` | 答案设置 | 题目编号、正确答案、评分规则 |
| 审校意见 | `correction` | 审校意见 | 题目编号、意见类型、意见内容 |
| 知识点标注 | `knowledge` | 知识点标注 | 题目编号、知识点名称、认知层次 |
| 难度等级 | `difficulty` | 难度等级 | 题目编号、预估难度、区分度指标 |
| 试卷组合 | `paper` | 试卷组合 | 试卷编号、组卷方案、总分值 |
| 修改痕迹 | `trace` | 修改痕迹 | 题目编号、修改前文本、修改后文本 |
| 题目来源 | `origin` | 题目来源 | 题目编号、来源年份、原始出处 |
| 复核记录 | `review` | 复核记录 | 题目编号、复核结论、复核日期 |
| 题型分类 | `type` | 题型分类 | 分类名称、答题方式、计分规则 |
| 版面排布 | `layout` | 版面排布 | 试卷编号、题目顺序、页面对应 |
| 密封信息 | `seal` | 密封信息 | 试卷编号、密级标签、启用时间 |
| 印制登记 | `print` | 印制登记 | 试卷编号、印刷数量、领用单位 |
| 回收记录 | `recall` | 回收记录 | 试卷编号、回收数量、销毁日期 |
| 审校交接 | `handover` | 审校交接 | 试卷编号、交出审校员、接手审校员 |
| 统计报表 | `report` | 统计报表 | 试卷编号、审校通过率、平均难度 |
| 质量稽核 | `audit` | 质量稽核 | 试卷编号、稽核结论、稽核日期 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `exam-proof-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 印制校样与构建交付

在「印制校样」登记试卷号、题号、正文和用途。校样预览保留段落、强调和列表，按题准印或退回。选择签发试卷后，下载的考生校样只包含该卷用途为考生且已准印的题目，内部备注保留在本地工作台。

维护人员在 `frontend` 目录执行 `INTERNAL_DEBUG=1 npm run build`，然后执行 `npm run publish-proof -- EDITION-01` 生成一次印次交付。部署只使用 `proof-releases/EDITION-01/public`。同一印次的 `private` 保存构建调试资料和签发回执，应留在维护端。已签发印次目录不会被同名指令覆盖。维护人员可以执行 `npm run locate-proof -- proof-releases/EDITION-01 assets/<脚本名>.js <行号> <列号>`，按签发回执核对脚本和调试资料并定位源码。

### 印次签发与离线复验共用一套核对

`frontend/scripts/proof-core.mjs` 是签发（`publish-proof.mjs`）、离线验包（`verify-proof.mjs`）、交接裁定（`handover-proof.mjs`）和指定定位（`locate-proof.mjs`）共用的核对内核，统一规定：

- 印次编号规则 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`；
- 回执 `private/receipt.json` 的 `deployed`（公开产物）与 `maps`（内部映射）清单逐文件核对字节数与 sha256，并核对缺件、多件；
- 公开包卫生：`public` 内不得出现任何 `.map` 文件，`.js/.mjs/.cjs` 脚本不得含 `sourceMappingURL` 私有调试指向（正则与原签发检查一致）；
- 公开包有效摘要 `packageDigest` 由回执 `deployed` 清单规范化计算，交接条统一引用它；
- 内部映射除摘要一致外还要能被 `SourceMap` 解析；
- 私有映射的维修侧来源准入与“公开包是否通过”是两道独立闸门。

各命令的原有参数与输出保持兼容：`publish-proof` 仍是 `npm run publish-proof -- <印次编号> [交付根目录]`，`locate-proof` 仍是 `npm run locate-proof -- <印次目录> <发布脚本相对路径> <行> <列>`；定位只认传入印次目录下的 `private/receipt.json`，即使维护员机器上另有更新印次的公共网页和内部映射，也不会改按“最新印次”定位。

### 离线验包

```bash
# 验签发产物根目录（含 public/ 与 private/receipt.json）
npm run verify-proof -- proof-releases/EDITION-01 --json --record verify-record.json

# 只拿到公开包目录时，用同次签发回执交叉核对（映射默认在回执旁的 private 目录）
npm run verify-proof -- /path/to/EDITION-01-public --receipt proof-releases/EDITION-01/private/receipt.json
```

选项：`--edition <印次>` 要求与回执一致；`--private-dir <目录>` 指定映射目录；`--admission <准入记录>` 指定来源准入文件（默认 `<映射目录>/mapping-admission.json`）；`--record <文件>` 写结构化验包记录；`--json` 输出 JSON；`--require-mapping-admission` 启用维修侧准入闸门。

退出码：`0` 公开包核对通过；`2` 公开包核对失败（摘要不符、缺/多件、含映射或调试指向、印次不符）；`3` 公开包通过但映射未准入（仅在 `--require-mapping-admission` 下）；`4` 内部映射完整性失败或准入记录被拒绝；`1` 用法或读取错误。

报告用 `verdict` 与两个布尔量区分两件事：`publicVerified`（公开包与回执一致且卫生合格）和 `locationAuthorized`（映射摘要/解析通过 **且** 来源准入为 `verified`）。私有映射来源不明时判定为 `PUBLIC_VERIFIED_MAPPING_PENDING`：两个验包窗口都可以显示公开包通过、退出码 0，但报告明确“不授权定位”，接班人不能凭该结果声称可拿私有映射定位。

### 私有映射找回与维修准入

原私有映射找回并逐份与同次回执（及 `INTERNAL_DEBUG` 构建目录 `dist` 原物）核过后，由维修侧签发准入记录：

```bash
npm run handover-proof -- admit \
  --release proof-releases/EDITION-01 \
  --source-root dist \
  --admitted-by 维修组·<姓名> \
  --origin "从签发机构建目录找回原 sourcemap，sha256 与回执一致"
```

准入记录带自封印，写入 `private/mapping-admission.json`；之后 `verify-proof` 自动识别为 `VERIFIED_AND_LOCATABLE`。准入记录印次不符、封印失效、映射摘要与回执矛盾或包含回执外映射时一律 `rejected`（退出码 4，fail closed）。公开包验包通过不能代替这道维修准入。

### 交接条与印务接收裁定

同一印次的两张交接条互相独立、引用同一 `packageDigest`，不能互相代替：

| 交接条 | kind | 证明什么 | 能否办理实际接收 |
| --- | --- | --- | --- |
| 验证凭据 | `proof-verification-credential` | 来自验包记录的公开包核对结果（含当时准入状态） | 否，只是验包凭据 |
| 保管确认 | `proof-custody-confirmation` | 实际领件方签署的保管事实：印务正式移交（`holder=printing, basis=formal-handover`），或交付方自留（`holder=deliverer, basis=self-retained`） | 是，按台账状态裁定 |

```bash
# 1) 由验包记录签发验证凭据
npm run handover-proof -- credential --record verify-record.json --out credential.json

# 2a) 办法一：公开包已正式交印务组带走，由印务领件人签保管确认
npm run handover-proof -- custody --edition EDITION-01 --digest sha256:<packageDigest> \
  --holder printing --basis formal-handover --signed-by 印务组·<领件人> \
  --location /path/to/printing-custody/EDITION-01/public --out custody-printing.json

# 2b) 办法二：只交验证凭据、公开包留在交付方，由交付方自签保管确认
npm run handover-proof -- custody --edition EDITION-01 --digest sha256:<packageDigest> \
  --holder deliverer --basis self-retained --signed-by 交付方·<保管人> \
  --location /path/to/deliverer-retained/EDITION-01/public --out custody-deliverer.json

# 3) 接班人拿任意交接条 + 实际出示的包办理；台账防止重复首领
npm run handover-proof -- receive --slip custody-printing.json \
  --package /path/to/printing-custody/EDITION-01/public \
  --ledger ./handover-ledger --receipt proof-releases/EDITION-01/private/receipt.json
# 办法二首次移交时加 --custody-dir ./printing-custody，工具会把原包复制到印务保管目录并复核摘要
```

`receive` 先验交接条封印、再算出示包摘要并与条上摘要（及原回执）交叉核对：同名副本摘要不符直接 `PACKAGE_DIGEST_MISMATCH`（退出码 3），不能领取也不能定位。裁定结果包括 `RECEIPT_RECORDED`（交付方自留包首次移交）、`ALREADY_RECEIVED`（印务此前已领，向 `retrieveFrom` 指明的保管方取回核对）、`CREDENTIAL_CANNOT_EFFECT_RECEIPT` / `CREDENTIAL_REJECTED_RECEIPT_ALREADY_RECORDED`（凭据不能当领件凭证）。台账按“印次 + 摘要”隔离，接收记录只写一条，重复办理幂等。

### 虚构学校端到端验收

`npm run accept-scenario` 用虚构的「云杉中学」印次 `YUNSHAN-MATH-2026-A`（另造更新印次 `YUNSHAN-MATH-2026-B` 作干扰）跑完整验收：真实构建签发、两台机器（目录隔离模拟）两个验包窗口、换班同名摘要不符副本、办法一（正式移交印务保管）与办法二（凭据+交付方自留）两条分支、映射找回准入、接班人坐标定位、同名副本定位失败与交接条篡改拒绝，共 40 余项断言。产物与报告在仓库根 `acceptance/`（`验收报告.md`、`summary.json`、`scenario/` 下全部交付件与命令证据）。核对内核的单元测试在 `src/proof/proof-checks.test.ts`，随 `npm test` 运行。
