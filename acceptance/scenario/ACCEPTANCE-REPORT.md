# 云杉中学（虚构） 印次签发与离线复验验收报告

- 验收时间：2026-12-12T05:39:19.988Z → 2026-12-12T05:39:26.446Z
- 原印次：`YUNSHAN-MATH-2026-A`；干扰用最新印次：`YUNSHAN-MATH-2026-B`
- 原公开包同一有效摘要：`sha256:b152e82ed0e3c62f10f1b9fbee3b7fec48bbbabceb1b05957ce627ab18d38e90`
- 报错坐标：`assets/desk-DDY6u7uB.js 1 595` → `../../desk.js:6:1`
- 断言结果：**42/42 通过**

## 演练设置

用真实 `INTERNAL_DEBUG=1 npm run build` 产物执行 `publish-proof` 签发；以目录隔离模拟两台机器：

- 签发机/交付方/维修侧：`/workspace/acceptance/scenario/machine-sign`（含 A 原印次、B 最新印次、latest-edition 快照）
- 离线验包机：`/workspace/acceptance/scenario/machine-verify`（A 整包离线副本）
- 换班交接目录：`/workspace/acceptance/scenario/shift-handover/inbox`（同印次同名副本）
- 办法一（正式移交印务）：`/workspace/acceptance/scenario/track-1-formal-to-printing`
- 办法二（只交凭据、交付方自留）：`/workspace/acceptance/scenario/track-2-credential-only-retained`
- 命令证据与验包记录：`/workspace/acceptance/scenario/evidence`

## 关键业务结论

1. **签发与离线验包共用核对内核** `frontend/scripts/proof-core.mjs`：印次校验、文件枚举、回执摘要核对、公开包无 `.map`、脚本无 `sourceMappingURL`、内部映射摘要/解析、维修准入判定全部同源；`publish-proof` 与 `verify-proof` 都调用它。
2. **指定脚本仍按签发回执定位**：即使签发机上存在更新印次 B 的公共网页与内部映射，`locate-proof <A 目录> …` 仍返回 A 回执的 `云杉…A` 印次与 `../../desk.js:6:1`；对 B 目录定位则返回 B。命令参数与原有输出格式不变。
3. **两个验包窗口接班前都显示通过**：签发机窗口与离线机副本窗口对原公开包均判定 `PUBLIC_VERIFIED_MAPPING_PENDING`（退出 0），摘要同为 D；报告明确“私有映射来源待查、不授权定位”；`--require-mapping-admission` 闸门在补证前以退出码 3 拦截，公开包通过不能代替维修准入。
4. **换班同名副本被识破**：交接目录收到的同印次同名公开包页面可开、无映射文件与私有调试引用，但 `assets/desk-*.js` 摘要与 A 回执不符；`verify-proof` 退出 2（`PUBLIC_MISMATCH`），凭交接条办理接收时退出 3（`PACKAGE_DIGEST_MISMATCH`），用它组装定位根时 `locate-proof` 报“与签发回执不符”。
5. **办法一（先正式交印务带走）**：印务组实际保管份摘要=D；印务签署的保管确认经 `receive` 核对为换班前早已领件（`ALREADY_RECEIVED`，台账仅一条接收记录）；接班人拿验证凭据办理被拒并被告知向印务保管位置取回；重复办理不重复首领；维修以印务保管份对照验包通过，找回 dist 原映射并准入后只办维修补证，用印务保管份+原映射定位到 `desk.js:6:1`。
6. **办法二（只交验证凭据、包留交付方）**：凭据办理接收被拒（`CREDENTIAL_CANNOT_EFFECT_RECEIPT`，台账无接收）；交付方自签 `self-retained` 保管确认；接班人出示交付方原包复核后，本次才首次移交印务（`RECEIPT_RECORDED`，复制到印务保管目录且摘要不变）；之后重复办理幂等、凭据不再能办理；补证准入后用首次移交份+原映射定位成功。
7. **两张交接条不能互相代替**：验证凭据（只证明验包）与保管确认（证明保管/领件）封印均有效且引用同一 D，但 `receive` 按类型与台账状态分别裁定；印务已领的不能重复首领，交付方自留的不会被算成印务领件；任何分支都不能用同名副本完成领取或定位。

## 验收断言明细

| 编号 | 验收点 | 结果 | 证据/细节 |
| --- | --- | --- | --- |
| A1 | INTERNAL_DEBUG=1 npm run build 成功并产出 .map | ✅ 通过 | exit=0 maps=app-CX5VmhxY.js.map |
| A2 | 印次 A 签发成功，回执与 public/private 布局生成 | ✅ 通过 | {"edition":"YUNSHAN-MATH-2026-A","publicFiles":6,"privateMaps":3,"publicDirectory":"/workspace/acceptance/scenario/machine-sign/releases/YUNSHAN-MATH-2026-A/public"} |
| A2b | 公开包摘要可由磁盘清单稳定计算 | ✅ 通过 | sha256:b152e82ed0e3c62f10f1b9fbee3b7fec48bbbabceb1b05957ce627ab18d38e90 |
| A3-pre | 可构造与 A 不同的最新公共网页 | ✅ 通过 |  |
| A3 | 最新印次 B 已签发，且其公共网页摘要与 A 不同 | ✅ 通过 | A index=787d5b337cf5 B index=e12a90ab6f80 |
| A4-pre | 回执中存在 desk 公开脚本 | ✅ 通过 | assets/desk-DDY6u7uB.js |
| A4-pre | 可从原映射找到报错坐标 -> desk.js:6:1 | ✅ 通过 | {"file":"assets/desk-DDY6u7uB.js","line":1,"column":595,"source":"../../desk.js","sourceLine":6,"sourceColumn":1} |
| B1 | 签发机验包窗口：公开包通过（退出 0，PENDING） | ✅ 通过 | PUBLIC_VERIFIED_MAPPING_PENDING |
| B1b | 两个窗口引用同一有效摘要 D | ✅ 通过 | sha256:b152e82ed0e3c62f10f1b9fbee3b7fec48bbbabceb1b05957ce627ab18d38e90 |
| B2 | 离线验包窗口：原公开包通过签发回执核对（退出 0） | ✅ 通过 | PUBLIC_VERIFIED_MAPPING_PENDING |
| B3 | 两个窗口的人类可读报告都显示“公开包核对通过”且明示不得凭待查映射定位 | ✅ 通过 | 两份报告均含通过与准入警示 |
| B4 | 公开包通过不能代替维修侧准入：--require-mapping-admission 退出码 3 | ✅ 通过 | exit=3 |
| B5 | 存在更新印次 B 时，locate-proof 仍按 A 回执定位到原源文件 desk.js:6:1 | ✅ 通过 | {"edition":"YUNSHAN-MATH-2026-A","source":"../../desk.js","line":6,"column":1} |
| B5b | 对 B 目录定位则按 B 自己的回执返回印次 B（定位严格跟随回执目录） | ✅ 通过 | {"edition":"YUNSHAN-MATH-2026-B","source":"../../desk.js","line":6,"column":1} |
| C1 | 同名副本构造完成：仍无 .map，入口页面存在，改动仅落在一个脚本 | ✅ 通过 |  |
| C2 | 同名副本验包被拒：退出 2，判定 PUBLIC_MISMATCH，改动脚本摘要不符 | ✅ 通过 | assets/desk-DDY6u7uB.js:bce0f25791≠2a4666bd5c |
| C3 | 同名副本公开卫生本身合格（无映射文件、无私有调试引用）——问题只在摘要 | ✅ 通过 | {"clean":true,"mapFiles":[],"debugReferences":[]} |
| D1 | 印务组实际领到并保管的公开包与原包同一有效摘要 | ✅ 通过 | sha256:b152e82ed0e3c62f10f1b9fbee3b7fec48bbbabceb1b05957ce627ab18d38e90 |
| D2 | 验证凭据签发且封印有效，绑定 D，且如实标注不可定位 | ✅ 通过 | VC-3dc6f1a6a7eb |
| D3 | 印务保管确认签发且封印有效：holder=printing/basis=formal-handover，引用同一 D | ✅ 通过 | CC-473e7f361c20 |
| D4 | 保管确认办理结果：印务换班前早已领件（ALREADY_RECEIVED，补登唯一接收记录） | ✅ 通过 | ALREADY_RECEIVED |
| D5 | 验证凭据不能代替保管确认办理接收；台账同时报出印务早已领件与取回位置 | ✅ 通过 | CREDENTIAL_REJECTED_RECEIPT_ALREADY_RECORDED |
| D6 | 印务已领件后重复办理一律 ALREADY_RECEIVED，接收记录仍只有一条、无重复首领 | ✅ 通过 | events=4 |
| D7 | 印务保管份与原签发回执核对一致（维修据此只办补证，不重办接收） | ✅ 通过 | PUBLIC_VERIFIED_MAPPING_PENDING |
| D8 | 同名副本不能凭同一摘要的交接条完成领取：PACKAGE_DIGEST_MISMATCH（退出 3） | ✅ 通过 | PACKAGE_DIGEST_MISMATCH |
| E1 | 交付方自留原公开包，摘要与 D 一致（原包可向交付方取回） | ✅ 通过 |  |
| E2 | 办法二验证凭据独立签发（与办法一 slipId 不同），同引 D | ✅ 通过 |  |
| E3 | 交付方保管确认签发且封印有效：holder=deliverer/self-retained，同引 D | ✅ 通过 |  |
| E4 | 仅持验证凭据不能办理接收：NOT_RECEIVED，台账未生成接收记录，包仍在交付方 | ✅ 通过 | CREDENTIAL_CANNOT_EFFECT_RECEIPT |
| E5 | 换班同名副本同样被摘要核对拦下，不能算交付方保管的原包 | ✅ 通过 |  |
| E6 | 凭交付方保管确认完成首次印务接收：RECEIPT_RECORDED，包复制到印务保管目录且摘要不变 | ✅ 通过 | RECEIPT_RECORDED |
| E7 | 办法二闭环：重复保管确认=ALREADY_RECEIVED；凭据被拒并指向印务新保管位；接收仅一次 | ✅ 通过 | receipts=FIRST_HANDOVER_FROM_DELIVERER |
| E8 | 办法二实际交给印务的公开脚本与回执一致 | ✅ 通过 |  |
| E9 | 同一摘要下两类交接条各自独立、不可互代（凭据无接收效力，保管确认才有保管/接收语义） | ✅ 通过 |  |
| F1 | 原私有映射找回并核过：准入记录签发、封印有效、覆盖 3 份映射且与 dist 原物一致 | ✅ 通过 | maps=3 |
| F2 | A 原印次验包判定 VERIFIED_AND_LOCATABLE，准入闸门通过 | ✅ 通过 | VERIFIED_AND_LOCATABLE |
| F3 | 离线验包窗口补证后同样 VERIFIED_AND_LOCATABLE | ✅ 通过 |  |
| F4 | 维修真正拿到原包坐标定位结果：desk.js:6:1（经签发回执核对脚本与映射） | ✅ 通过 | {"edition":"YUNSHAN-MATH-2026-A","source":"../../desk.js","line":6,"column":1} |
| F5 | 办法一（印务已领）：以印务实际保管脚本对照后定位成功，只办维修补证未重办接收 | ✅ 通过 | {"edition":"YUNSHAN-MATH-2026-A","source":"../../desk.js","line":6,"column":1} |
| F6 | 办法二（凭据+交付方自留）：首次移交的实际公开脚本与原映射完成内部定位 | ✅ 通过 | {"edition":"YUNSHAN-MATH-2026-A","source":"../../desk.js","line":6,"column":1} |
| F7 | 同名副本不能完成定位：locate 报“与签发回执不符”（不能用副本顶替原包） | ✅ 通过 | Error: 印制产物或私有调试资料与签发回执不符 |
| F8 | 交接条封印/内容篡改被拒绝（SLIP_SEAL_INVALID，退出 1） | ✅ 通过 | 交接办理失败 [SLIP_SEAL_INVALID]：交接条封印与声明内容不符，记录可能被篡改 |

## 复现方式

```bash
cd frontend
INTERNAL_DEBUG=1 npm run build
npm run accept-scenario   # 重新执行本报告对应的全套演练与断言
```

单独使用新核对命令：

```bash
# 离线验包（release 根目录或公开包目录 + --receipt）
npm run verify-proof -- /path/to/EDITION --json --record verify-record.json
npm run verify-proof -- /path/to/public --receipt /path/to/private/receipt.json --require-mapping-admission

# 交接条与接收裁定
npm run handover-proof -- credential --record verify-record.json --out credential.json
npm run handover-proof -- custody --edition EDITION --digest sha256:... --holder printing \
  --signed-by 印务组·某某 --basis formal-handover --location /path/to/public --out custody.json
npm run handover-proof -- receive --slip custody.json --package /path/to/public --ledger ./ledger

# 维修侧映射找回与准入，然后仍由指定脚本按回执定位
npm run handover-proof -- admit --release proof-releases/EDITION --source-root dist --admitted-by 维修组
npm run locate-proof -- proof-releases/EDITION assets/desk-*.js 1 595
```
