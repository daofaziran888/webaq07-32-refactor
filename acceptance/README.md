# 云杉中学（虚构）印次验收证据目录

本目录由 `frontend/scripts/accept-scenario.mjs`（`npm run accept-scenario`）生成，
用虚构学校「云杉中学」的印次 `YUNSHAN-MATH-2026-A` 对印次签发、离线复验、
交接条与印务接收、维修准入和按回执定位做端到端验收。

- `验收报告.md` —— 中文验收报告：演练设置、七条业务结论、42 项断言明细、复现命令。
- `summary.json` —— 机读结果：全部检查项 `{id,name,ok,detail}` 与摘要/坐标。
- `scenario/` —— 本次演练的全部交付件与证据：
  - `machine-sign/releases/` —— 签发机产物：`YUNSHAN-MATH-2026-A`（原印次）、
    `YUNSHAN-MATH-2026-B`（更新印次干扰）、`LATEST.json` 指针、`latest-edition/` 快照；
  - `machine-verify/release-A/` —— 第二台机器上的离线整包副本及其验包/准入记录；
  - `shift-handover/inbox/` —— 换班交接目录收到的同印次同名（被改动脚本）副本；
  - `track-1-formal-to-printing/` —— 办法一：公开包已正式交印务组保管，
    含验证凭据、印务签署的保管确认、台账、对照验包、定位根与结果；
  - `track-2-credential-only-retained/` —— 办法二：只交验证凭据、交付方自留，
    含交付方自签保管确认、首次移交印务的复制包、台账与定位结果；
  - `evidence/` —— 各窗口验包记录（含人类可读 txt）、同名副本验包/定位反例、
    篡改交接条、`command-runs.json`（每条命令的完整 stdout/stderr/退出码）。

重新执行会清空并重建 `scenario/`，并刷新 `验收报告.md` 与 `summary.json`：

```bash
cd frontend
npm run accept-scenario
```

核对内核的单元测试：`cd frontend && npm test`（`src/proof/proof-checks.test.ts`）。
