// 虚构学校（云杉中学）印次端到端验收脚本。
//
// 用真实前端构建 + 真实签发/验包/交接/定位脚本，在同一台机器上用目录模拟
// “签发机”与“离线验包机”，完整演练任务说明中的两条交付办法与换班同名副本事件，
// 并对每一条验收点做断言。任何断言失败都会以非零退出码结束。
//
// 运行：npm run accept-scenario   （在 frontend 目录）
// 产物：<仓库根>/acceptance/scenario/ 下的全部交付件、记录与命令证据；
//       <仓库根>/acceptance/验收报告.md 与 summary.json 为汇总。

import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SourceMap } from 'node:module'
import {
  buildDirectoryManifest,
  verifySealedRecord,
} from './proof-core.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const FRONTEND = resolve(SCRIPT_DIR, '..')
const REPO_ROOT = resolve(FRONTEND, '..')
const ACCEPTANCE_DIR = process.env.ACCEPTANCE_DIR ? resolve(process.env.ACCEPTANCE_DIR) : join(REPO_ROOT, 'acceptance')
const WORK = join(ACCEPTANCE_DIR, 'scenario')

const SCHOOL = '云杉中学（虚构）'
const ED_A = 'YUNSHAN-MATH-2026-A'
const ED_B = 'YUNSHAN-MATH-2026-B'
const NODE = process.execPath

const checks = []
const commandRuns = []
const startedAt = new Date()
let stepNo = 0

// 调用约定：check('编号  验收点名称', 布尔条件, 可选细节)。
// 编号形如 A1 / A2b / A3-pre / B1b / D8 / E9 / F8，其后允许一个或多个空白。
function check(label, condition, detail = '') {
  const split = label.match(/^([A-Z]\d+[A-Za-z]*(?:-[A-Za-z]+)?)\s+(.+)$/)
  const id = split ? split[1] : label
  const name = split ? split[2] : label
  const ok = Boolean(condition)
  checks.push({ id, name, ok, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? `  —— ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
  return ok
}

function section(title) {
  stepNo += 1
  console.log(`\n===== 阶段 ${stepNo}：${title} =====`)
}

async function ensureDir(path) {
  await mkdir(path, { recursive: true })
}

async function writeJson(path, value) {
  await ensureDir(dirname(path))
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

// 运行 node 脚本（或 npm），记录完整命令证据。
function run(label, command, args, options = {}) {
  const cwd = options.cwd || FRONTEND
  const env = { ...process.env, ...(options.env || {}) }
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 120000,
  })
  const record = {
    label,
    command: [command, ...args].join(' '),
    cwd,
    exitCode: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    at: new Date().toISOString(),
  }
  commandRuns.push(record)
  if (options.verbose !== false && !options.quiet) {
    console.log(`$ ${record.command}  [exit=${result.status}]`)
  }
  if (result.status !== 0 && options.expectFail !== true) {
    console.log(result.stderr.trim().split('\n').slice(-8).join('\n'))
  }
  let json = null
  if (options.json !== false) {
    const text = (result.stdout || '').trim()
    const firstBrace = text.indexOf('{')
    const firstBracket = text.indexOf('[')
    const start = firstBrace === -1 ? firstBracket : firstBracket === -1 ? firstBrace : Math.min(firstBrace, firstBracket)
    if (start >= 0) {
      try {
        json = JSON.parse(text.slice(start))
      } catch {
        json = null
      }
    }
  }
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '', json, record }
}

function nodeScript(label, scriptName, args, options = {}) {
  return run(label, NODE, [join(SCRIPT_DIR, scriptName), ...args], options)
}

async function copyTree(src, dest) {
  await mkdir(dirname(dest), { recursive: true })
  await cp(src, dest, { recursive: true })
}

// 从 source map 中找一个映射到指定源文件/源行（1-based）的生成坐标。
async function findErrorCoordinate(releaseRoot, scriptPath, sourceSuffix, originalLine1Based) {
  const mapPath = join(releaseRoot, 'private', `${scriptPath}.map`)
  const map = JSON.parse(await readFile(mapPath, 'utf8'))
  const sourceMap = new SourceMap(map)
  const maxLine = Math.max(1, (map.mappings?.split(';').length ?? 1))
  for (let gl = 0; gl < maxLine; gl += 1) {
    for (let gc = 0; gc < 20000; gc += 1) {
      const entry = sourceMap.findEntry(gl, gc)
      if (entry?.originalSource && entry.originalSource.endsWith(sourceSuffix) && entry.originalLine + 1 === originalLine1Based) {
        return { file: scriptPath, line: gl + 1, column: gc + 1, source: entry.originalSource, sourceLine: entry.originalLine + 1, sourceColumn: entry.originalColumn + 1 }
      }
    }
  }
  throw new Error(`未在 ${mapPath} 找到 ${sourceSuffix}:${originalLine1Based} 的坐标`)
}

function countEvents(ledger, type) {
  return (ledger.events || []).filter((event) => event.type === type).length
}

async function main() {
  console.log(`云杉中学（虚构）印次签发 / 离线复验 / 交接接收 端到端验收`)
  console.log(`工作目录：${WORK}`)
  await rm(WORK, { recursive: true, force: true })
  await ensureDir(WORK)
  const evidence = join(WORK, 'evidence')
  await ensureDir(evidence)

  const machineSign = join(WORK, 'machine-sign')
  const machineVerify = join(WORK, 'machine-verify')
  const shiftDir = join(WORK, 'shift-handover', 'inbox')
  const t1 = join(WORK, 'track-1-formal-to-printing')
  const t2 = join(WORK, 'track-2-credential-only-retained')
  for (const dir of [machineSign, machineVerify, shiftDir, t1, t2, evidence]) await ensureDir(dir)

  // ---------------------------------------------------------------
  section('A. 签发机：真实构建并用虚构学校印次签发 A，另造更新印次 B 作干扰')
  const build = run('内部调试构建', 'npm', ['run', 'build'], {
    cwd: FRONTEND,
    env: { INTERNAL_DEBUG: '1' },
    json: false,
    verbose: true,
    timeout: 300000,
  })
  // spawnSync 不支持 timeout 选项透传？它支持 timeout；上面对象会被展开到 spawnSync options。
  const buildMaps = readdirSync(join(FRONTEND, 'dist', 'assets')).filter((name) => /^app-.*\.js\.map$/.test(name))
  check('A1  INTERNAL_DEBUG=1 npm run build 成功并产出 .map', build.code === 0 && buildMaps.length >= 1, `exit=${build.code} maps=${buildMaps.join(',')}`)

  const releasesRoot = join(machineSign, 'releases')
  const publishA = nodeScript('签发印次 A', 'publish-proof.mjs', [ED_A, releasesRoot], { json: true })
  const rootA = join(releasesRoot, ED_A)
  check('A2  印次 A 签发成功，回执与 public/private 布局生成',
    publishA.code === 0 && publishA.json?.edition === ED_A && publishA.json.publicFiles >= 6 && publishA.json.privateMaps >= 3 &&
    existsSync(join(rootA, 'private', 'receipt.json')) && existsSync(join(rootA, 'public', 'index.html')),
    publishA.stdout.trim().slice(0, 300))
  const receiptA = await readJson(join(rootA, 'private', 'receipt.json'))
  const digestD = (await buildDirectoryManifest(join(rootA, 'public'))).digest
  check('A2b 公开包摘要可由磁盘清单稳定计算', /^sha256:[0-9a-f]{64}$/.test(digestD), digestD)

  // 制造“最新印次 B”：只改构建产物 index.html（加入学校最新印次标记），再签发 B。
  const distIndex = join(FRONTEND, 'dist', 'index.html')
  const originalIndexHtml = await readFile(distIndex, 'utf8')
  const markedIndexHtml = originalIndexHtml.replace('</head>', `<!-- ${SCHOOL} 最新印次 ${ED_B} 标记 -->\n</head>`)
  check('A3-pre 可构造与 A 不同的最新公共网页', markedIndexHtml !== originalIndexHtml && markedIndexHtml.includes(ED_B))
  await writeFile(distIndex, markedIndexHtml, 'utf8')
  const publishB = nodeScript('签发最新印次 B', 'publish-proof.mjs', [ED_B, releasesRoot], { json: true })
  const rootB = join(releasesRoot, ED_B)
  const receiptB = await readJson(join(rootB, 'private', 'receipt.json'))
  const indexHashA = receiptA.deployed.find((e) => e.path === 'index.html').sha256
  const indexHashB = receiptB.deployed.find((e) => e.path === 'index.html').sha256
  check('A3  最新印次 B 已签发，且其公共网页摘要与 A 不同', publishB.code === 0 && publishB.json?.edition === ED_B && indexHashA !== indexHashB,
    `A index=${indexHashA.slice(0, 12)} B index=${indexHashB.slice(0, 12)}`)
  // 恢复构建入口，避免后续其它流程读到标记文件（map/脚本不受影响）。
  await writeFile(distIndex, originalIndexHtml, 'utf8')

  // 维护员手里同时有 B 的公共网页与内部映射（latest-edition 快照 + LATEST 指针）。
  await copyTree(rootB, join(machineSign, 'latest-edition'))
  await writeJson(join(machineSign, 'releases', 'LATEST.json'), { latestEdition: ED_B, path: rootB, reason: '维护员手头的最新印次公共网页与内部映射' })

  // 选定“报错坐标”：desk 脚本第 6 行（保存按钮监听）对应的 bundle 生成坐标。
  const deskEntry = receiptA.deployed.find((e) => /^assets\/desk-.*\.js$/.test(e.path))
  check('A4-pre 回执中存在 desk 公开脚本', Boolean(deskEntry), deskEntry?.path)
  const coord = await findErrorCoordinate(rootA, deskEntry.path, 'desk.js', 6)
  check('A4-pre  可从原映射找到报错坐标 -> desk.js:6:1', coord.sourceLine === 6 && coord.sourceColumn === 1, JSON.stringify(coord))

  // ---------------------------------------------------------------
  section('B. 两台机器：签发侧窗口与离线验包窗口都显示通过；来源不明映射不授权定位')
  const verifySign = nodeScript('签发机窗口验包 A', 'verify-proof.mjs',
    [rootA, '--edition', ED_A, '--json', '--record', join(evidence, '01-verify-sign-window.json')], { json: true })
  check('B1  签发机验包窗口：公开包通过（退出 0，PENDING）',
    verifySign.code === 0 && verifySign.json?.publicVerified === true && verifySign.json?.verdict === 'PUBLIC_VERIFIED_MAPPING_PENDING' &&
    verifySign.json?.mapping?.integrityOk === true && verifySign.json?.mapping?.admission?.state === 'pending' &&
    verifySign.json?.locationAuthorized === false, verifySign.json?.verdict)
  check('B1b  两个窗口引用同一有效摘要 D', verifySign.json?.packageDigest === digestD, verifySign.json?.packageDigest)

  // 模拟把 A 的整包（public + private 回执/映射）离线复制到第二台机器。
  const offlineRelease = join(machineVerify, 'release-A')
  await copyTree(rootA, offlineRelease)
  const verifyOffline = nodeScript('离线验包机窗口验包', 'verify-proof.mjs',
    [offlineRelease, '--edition', ED_A, '--json', '--record', join(evidence, '02-verify-offline-window.json')], { json: true })
  check('B2  离线验包窗口：原公开包通过签发回执核对（退出 0）',
    verifyOffline.code === 0 && verifyOffline.json?.publicVerified === true &&
    verifyOffline.json?.packageDigest === digestD && verifyOffline.json?.mapping?.hashMatch === true,
    verifyOffline.json?.verdict)

  const humanSign = nodeScript('签发机中文验包报告', 'verify-proof.mjs', [rootA], { json: false })
  const humanOffline = nodeScript('离线机中文验包报告', 'verify-proof.mjs', [offlineRelease], { json: false })
  check('B3  两个窗口的人类可读报告都显示“公开包核对通过”且明示不得凭待查映射定位',
    humanSign.code === 0 && humanOffline.code === 0 &&
    humanSign.stdout.includes('公开包核对通过') && humanOffline.stdout.includes('公开包核对通过') &&
    humanOffline.stdout.includes('不授权定位') && humanOffline.stdout.includes('来源仍待维修侧核查'),
    '两份报告均含通过与准入警示')
  await writeFile(join(evidence, '01-verify-sign-window.txt'), humanSign.stdout, 'utf8')
  await writeFile(join(evidence, '02-verify-offline-window.txt'), humanOffline.stdout, 'utf8')

  const gatePending = nodeScript('维修准入闸门（映射未准入应退出 3）', 'verify-proof.mjs',
    [rootA, '--require-mapping-admission', '--json'], { json: true, expectFail: true })
  check('B4  公开包通过不能代替维修侧准入：--require-mapping-admission 退出码 3', gatePending.code === 3, `exit=${gatePending.code}`)

  // 维护员手头有最新 B 的网页与映射，指定脚本仍必须按 A 的签发回执定位。
  const locateA = run('指定脚本按 A 回执定位（npm 入口）', 'npm',
    ['run', 'locate-proof', '--', rootA, coord.file, String(coord.line), String(coord.column)], { json: true })
  check('B5  存在更新印次 B 时，locate-proof 仍按 A 回执定位到原源文件 desk.js:6:1',
    locateA.code === 0 && locateA.json?.edition === ED_A && String(locateA.json?.source).endsWith('desk.js') &&
    locateA.json?.line === 6 && locateA.json?.column === 1, JSON.stringify(locateA.json))
  const locateB = nodeScript('最新印次 B 回执定位（对照）', 'locate-proof.mjs',
    [rootB, coord.file, String(coord.line), String(coord.column)], { json: true })
  check('B5b  对 B 目录定位则按 B 自己的回执返回印次 B（定位严格跟随回执目录）',
    locateB.code === 0 && locateB.json?.edition === ED_B && String(locateB.json?.source).endsWith('desk.js'), JSON.stringify(locateB.json))

  // ---------------------------------------------------------------
  section('C. 换班交接目录：同印次同名副本（页面可开、无调试引用、脚本摘要不符）')
  const decoyPublic = join(shiftDir, `${ED_A}-same-name-public`)
  await copyTree(join(rootA, 'public'), decoyPublic)
  const decoyScriptRel = deskEntry.path
  const decoyScriptAbs = join(decoyPublic, decoyScriptRel)
  const decoyScriptOriginal = await readFile(decoyScriptAbs, 'utf8')
  await writeFile(decoyScriptAbs, decoyScriptOriginal + '\n// 换班交接目录同名副本：脚本内容已被改动\n', 'utf8')
  check('C1  同名副本构造完成：仍无 .map，入口页面存在，改动仅落在一个脚本',
    existsSync(join(decoyPublic, 'index.html')) && !existsSync(join(decoyPublic, 'assets', `${deskEntry.path.split('/').pop()}.map`)))

  const verifyDecoy = nodeScript('验交接目录同名副本（用 A 回执交叉核对）', 'verify-proof.mjs',
    [decoyPublic, '--receipt', join(rootA, 'private', 'receipt.json'), '--edition', ED_A,
      '--json', '--record', join(evidence, '03-verify-decoy.json')], { json: true, expectFail: true })
  const decoyMismatch = verifyDecoy.json?.public?.mismatched || []
  check('C2  同名副本验包被拒：退出 2，判定 PUBLIC_MISMATCH，改动脚本摘要不符',
    verifyDecoy.code === 2 && verifyDecoy.json?.publicVerified === false && verifyDecoy.json?.verdict === 'PUBLIC_MISMATCH' &&
    decoyMismatch.some((m) => m.path === decoyScriptRel),
    decoyMismatch.map((m) => `${m.path}:${m.expectedSha256.slice(0, 10)}≠${m.actualSha256.slice(0, 10)}`).join('; '))
  check('C3  同名副本公开卫生本身合格（无映射文件、无私有调试引用）——问题只在摘要',
    verifyDecoy.json?.public?.hygiene?.clean === true &&
    verifyDecoy.json?.public?.hygiene?.mapFiles?.length === 0 &&
    verifyDecoy.json?.public?.hygiene?.debugReferences?.length === 0,
    JSON.stringify(verifyDecoy.json?.public?.hygiene))

  // ---------------------------------------------------------------
  section('D. 办法一：验过的公开包正式移交印务组带走，保管确认由实际领件方签署')
  const t1PrintingPublic = join(t1, 'printing-custody', ED_A, 'public')
  await copyTree(join(rootA, 'public'), t1PrintingPublic)
  const t1HeldDigest = (await buildDirectoryManifest(t1PrintingPublic)).digest
  check('D1  印务组实际领到并保管的公开包与原包同一有效摘要', t1HeldDigest === digestD, t1HeldDigest)

  const t1CredPath = join(t1, 'slips', 'verification-credential.json')
  const credT1Run = nodeScript('签发办法一验证凭据', 'handover-proof.mjs',
    ['credential', '--record', join(evidence, '02-verify-offline-window.json'), '--out', t1CredPath,
      '--issued-by', '离线验包班·核验员 林', ], { json: true })
  const credT1 = await readJson(t1CredPath)
  check('D2  验证凭据签发且封印有效，绑定 D，且如实标注不可定位',
    credT1Run.code === 0 && credT1Run.json?.slipId === credT1.slipId && verifySealedRecord(credT1) === true &&
    credT1.packageDigest === digestD && credT1.kind === 'proof-verification-credential' &&
    credT1.locationAuthorized === false, credT1.slipId)

  const t1CustodyPath = join(t1, 'slips', 'custody-printing.json')
  const custodyT1Run = nodeScript('印务组签署保管确认（正式移交）', 'handover-proof.mjs',
    ['custody', '--edition', ED_A, '--digest', digestD, '--holder', 'printing',
      '--signed-by', '印务组·领件人 沈砚（虚构）', '--basis', 'formal-handover',
      '--location', t1PrintingPublic, '--out', t1CustodyPath], { json: true })
  const custodyT1 = await readJson(t1CustodyPath)
  check('D3  印务保管确认签发且封印有效：holder=printing/basis=formal-handover，引用同一 D',
    custodyT1Run.code === 0 && verifySealedRecord(custodyT1) === true && custodyT1.holder === 'printing' &&
    custodyT1.basis === 'formal-handover' && custodyT1.packageDigest === digestD && custodyT1.custodyLocation === t1PrintingPublic,
    custodyT1.slipId)

  // 换班前的正式移交先入台账（用保管确认办理既有领件核对）。
  const t1Ledger = join(t1, 'ledger')
  const t1Recognize = nodeScript('凭印务保管确认核对既有领件', 'handover-proof.mjs',
    ['receive', '--slip', t1CustodyPath, '--package', t1PrintingPublic, '--ledger', t1Ledger,
      '--receipt', join(rootA, 'private', 'receipt.json'), '--operator', '接班人·接办员 苏桥'], { json: true })
  const t1LedgerAfterRecognize = await readJson(join(t1Ledger, 'ledger.json'))
  check('D4  保管确认办理结果：印务换班前早已领件（ALREADY_RECEIVED，补登唯一接收记录）',
    t1Recognize.code === 0 && t1Recognize.json?.outcome === 'ALREADY_RECEIVED' &&
    t1Recognize.json?.receipt?.receiptAction === 'CONFIRMED_PRIOR_FORMAL_HANDOVER' &&
    t1Recognize.json?.retrieveFrom === t1PrintingPublic &&
    t1LedgerAfterRecognize.receipt?.custodyPath === t1PrintingPublic &&
    countEvents(t1LedgerAfterRecognize, 'PRINTING_RECEIPT_CONFIRMED') === 1,
    t1Recognize.json?.outcome)

  // 接班人先拿验证凭据尝试实际接收。
  const t1CredAttempt = nodeScript('接班人用验证凭据办理接收（办法一）', 'handover-proof.mjs',
    ['receive', '--slip', t1CredPath, '--package', t1PrintingPublic, '--ledger', t1Ledger,
      '--receipt', join(rootA, 'private', 'receipt.json'), '--operator', '接班人·苏桥'], { json: true })
  check('D5  验证凭据不能代替保管确认办理接收；台账同时报出印务早已领件与取回位置',
    t1CredAttempt.code === 0 && t1CredAttempt.json?.outcome === 'CREDENTIAL_REJECTED_RECEIPT_ALREADY_RECORDED' &&
    t1CredAttempt.json?.instrumentAccepted === false && t1CredAttempt.json?.receiptState === 'ALREADY_RECEIVED' &&
    t1CredAttempt.json?.retrieveFrom === t1PrintingPublic, t1CredAttempt.json?.outcome)

  // 再拿保管确认重复尝试：不得重复首领。
  const t1CustodyAttempt2 = nodeScript('接班人再用保管确认办理（办法一，幂等）', 'handover-proof.mjs',
    ['receive', '--slip', t1CustodyPath, '--package', t1PrintingPublic, '--ledger', t1Ledger,
      '--receipt', join(rootA, 'private', 'receipt.json')], { json: true })
  const t1CustodyAttempt3 = nodeScript('保管确认第三次尝试（重复防护）', 'handover-proof.mjs',
    ['receive', '--slip', t1CustodyPath, '--package', t1PrintingPublic, '--ledger', t1Ledger], { json: true })
  const t1LedgerFinal = await readJson(join(t1Ledger, 'ledger.json'))
  check('D6  印务已领件后重复办理一律 ALREADY_RECEIVED，接收记录仍只有一条、无重复首领',
    t1CustodyAttempt2.json?.outcome === 'ALREADY_RECEIVED' && t1CustodyAttempt3.json?.outcome === 'ALREADY_RECEIVED' &&
    countEvents(t1LedgerFinal, 'PRINTING_RECEIPT_CONFIRMED') === 1 && t1LedgerFinal.receipt?.slipId === custodyT1.slipId,
    `events=${t1LedgerFinal.events.length}`)

  // 维修以印务实际保管的那份为对照复核公开包。
  const t1Compare = nodeScript('以印务保管份为对照验包', 'verify-proof.mjs',
    [t1PrintingPublic, '--receipt', join(rootA, 'private', 'receipt.json'), '--edition', ED_A,
      '--json', '--record', join(t1, 'comparison', 'printing-held-verify.json')], { json: true })
  check('D7  印务保管份与原签发回执核对一致（维修据此只办补证，不重办接收）',
    t1Compare.code === 0 && t1Compare.json?.publicVerified === true && t1Compare.json?.packageDigest === digestD &&
    t1Compare.json?.public?.mismatched?.length === 0, t1Compare.json?.verdict)

  // 交接目录同名副本若被拿去走接收，必须被摘要核对拦下。
  const t1DecoyReceive = nodeScript('用办法一保管确认对同名副本办理', 'handover-proof.mjs',
    ['receive', '--slip', t1CustodyPath, '--package', decoyPublic, '--ledger', join(t1, 'ledger-decoy-probe')],
    { json: true, expectFail: true })
  check('D8  同名副本不能凭同一摘要的交接条完成领取：PACKAGE_DIGEST_MISMATCH（退出 3）',
    t1DecoyReceive.code === 3 && t1DecoyReceive.json?.outcome === 'PACKAGE_DIGEST_MISMATCH', t1DecoyReceive.json?.outcome)

  // ---------------------------------------------------------------
  section('E. 办法二：只交验证凭据，公开包留在交付方，交付方自签保管确认')
  const t2KeeperPublic = join(t2, 'keeper-delivery', ED_A, 'public')
  await copyTree(join(rootA, 'public'), t2KeeperPublic)
  const t2KeeperDigest = (await buildDirectoryManifest(t2KeeperPublic)).digest
  check('E1  交付方自留原公开包，摘要与 D 一致（原包可向交付方取回）', t2KeeperDigest === digestD)

  const t2CredPath = join(t2, 'slips', 'verification-credential.json')
  const credT2Run = nodeScript('签发办法二验证凭据', 'handover-proof.mjs',
    ['credential', '--record', join(evidence, '02-verify-offline-window.json'), '--out', t2CredPath,
      '--issued-by', '离线验包班·核验员 林'], { json: true })
  const credT2 = await readJson(t2CredPath)
  check('E2  办法二验证凭据独立签发（与办法一 slipId 不同），同引 D',
    credT2Run.code === 0 && verifySealedRecord(credT2) === true && credT2.slipId !== credT1.slipId && credT2.packageDigest === digestD)

  const t2CustodyPath = join(t2, 'slips', 'custody-deliverer.json')
  const custodyT2Run = nodeScript('交付方自签保管确认（保留公开包）', 'handover-proof.mjs',
    ['custody', '--edition', ED_A, '--digest', digestD, '--holder', 'deliverer',
      '--signed-by', '交付方·保管人 顾云（虚构）', '--basis', 'self-retained',
      '--location', t2KeeperPublic, '--out', t2CustodyPath], { json: true })
  const custodyT2 = await readJson(t2CustodyPath)
  check('E3  交付方保管确认签发且封印有效：holder=deliverer/self-retained，同引 D',
    custodyT2Run.code === 0 && verifySealedRecord(custodyT2) === true && custodyT2.holder === 'deliverer' &&
    custodyT2.basis === 'self-retained' && custodyT2.packageDigest === digestD)

  const t2Ledger = join(t2, 'ledger')
  const t2CredAttempt = nodeScript('接班人用验证凭据办理接收（办法二）', 'handover-proof.mjs',
    ['receive', '--slip', t2CredPath, '--package', t2KeeperPublic, '--ledger', t2Ledger,
      '--receipt', join(rootA, 'private', 'receipt.json'), '--operator', '接班人·苏桥'], { json: true })
  const t2LedgerBefore = await readJson(join(t2Ledger, 'ledger.json'))
  check('E4  仅持验证凭据不能办理接收：NOT_RECEIVED，台账未生成接收记录，包仍在交付方',
    t2CredAttempt.code === 0 && t2CredAttempt.json?.outcome === 'CREDENTIAL_CANNOT_EFFECT_RECEIPT' &&
    t2CredAttempt.json?.receiptState === 'NOT_RECEIVED' && t2LedgerBefore.receipt === null &&
    existsSync(t2KeeperPublic), t2CredAttempt.json?.outcome)

  const t2DecoyReceive = nodeScript('用交付方保管确认对同名副本办理', 'handover-proof.mjs',
    ['receive', '--slip', t2CustodyPath, '--package', decoyPublic, '--ledger', join(t2, 'ledger-decoy-probe')],
    { json: true, expectFail: true })
  check('E5  换班同名副本同样被摘要核对拦下，不能算交付方保管的原包',
    t2DecoyReceive.code === 3 && t2DecoyReceive.json?.outcome === 'PACKAGE_DIGEST_MISMATCH')

  // 交付方出示原包供复核，凭自留保管确认本次首次交给印务。
  const t2PrintingCustody = join(t2, 'printing-custody')
  const t2FirstReceive = nodeScript('交付方出示原包，首次移交印务并登记', 'handover-proof.mjs',
    ['receive', '--slip', t2CustodyPath, '--package', t2KeeperPublic, '--ledger', t2Ledger,
      '--receipt', join(rootA, 'private', 'receipt.json'), '--custody-dir', t2PrintingCustody,
      '--operator', '接班人·苏桥'], { json: true })
  const t2PrintingPublic = join(t2PrintingCustody, ED_A, 'public')
  check('E6  凭交付方保管确认完成首次印务接收：RECEIPT_RECORDED，包复制到印务保管目录且摘要不变',
    t2FirstReceive.code === 0 && t2FirstReceive.json?.outcome === 'RECEIPT_RECORDED' &&
    t2FirstReceive.json?.accepted === true && t2FirstReceive.json?.retrieveFrom === t2PrintingPublic &&
    existsSync(join(t2PrintingPublic, 'index.html')) && (await buildDirectoryManifest(t2PrintingPublic)).digest === digestD,
    t2FirstReceive.json?.outcome)

  const t2DupCustody = nodeScript('首次接收后再用保管确认办理（重复防护）', 'handover-proof.mjs',
    ['receive', '--slip', t2CustodyPath, '--package', t2PrintingPublic, '--ledger', t2Ledger], { json: true })
  const t2CredAfter = nodeScript('首次接收后再用验证凭据办理', 'handover-proof.mjs',
    ['receive', '--slip', t2CredPath, '--package', t2PrintingPublic, '--ledger', t2Ledger], { json: true })
  const t2LedgerFinal = await readJson(join(t2Ledger, 'ledger.json'))
  check('E7  办法二闭环：重复保管确认=ALREADY_RECEIVED；凭据被拒并指向印务新保管位；接收仅一次',
    t2DupCustody.json?.outcome === 'ALREADY_RECEIVED' &&
    t2CredAfter.json?.outcome === 'CREDENTIAL_REJECTED_RECEIPT_ALREADY_RECORDED' &&
    t2CredAfter.json?.retrieveFrom === t2PrintingPublic &&
    countEvents(t2LedgerFinal, 'PRINTING_RECEIVED') === 1 && t2LedgerFinal.receipt?.receiptAction === 'FIRST_HANDOVER_FROM_DELIVERER',
    `receipts=${t2LedgerFinal.receipt?.receiptAction}`)

  const t2Compare = nodeScript('首次移交的印务包对照回执验包', 'verify-proof.mjs',
    [t2PrintingPublic, '--receipt', join(rootA, 'private', 'receipt.json'), '--edition', ED_A,
      '--json', '--record', join(t2, 'comparison', 'printing-held-verify.json')], { json: true })
  check('E8  办法二实际交给印务的公开脚本与回执一致',
    t2Compare.code === 0 && t2Compare.json?.publicVerified === true && t2Compare.json?.packageDigest === digestD)

  // 两张交接条互相不能代替：类型/角色不同，但摘要必须同为 D 且封印有效。
  check('E9  同一摘要下两类交接条各自独立、不可互代（凭据无接收效力，保管确认才有保管/接收语义）',
    credT1.kind === CREDENTIAL_KIND_CONST && custodyT1.kind === CUSTODY_KIND_CONST &&
    credT2.kind === CREDENTIAL_KIND_CONST && custodyT2.kind === CUSTODY_KIND_CONST &&
    new Set([credT1.packageDigest, custodyT1.packageDigest, credT2.packageDigest, custodyT2.packageDigest]).size === 1)

  // ---------------------------------------------------------------
  section('F. 原私有映射找回并核过：维修准入完成，接班人按原验包记录接办并定位坐标')
  const admit = nodeScript('找回原私有映射并办理维修准入', 'handover-proof.mjs',
    ['admit', '--release', rootA, '--source-root', join(FRONTEND, 'dist'),
      '--admitted-by', '维修组·林砚（虚构）',
      '--origin', '换班后从签发机 INTERNAL_DEBUG=1 构建目录 dist 找回原 hidden sourcemap，逐份 sha256 与同次签发回执一致，来源经维修核证'],
    { json: true })
  const admissionPath = join(rootA, 'private', 'mapping-admission.json')
  const admission = await readJson(admissionPath)
  check('F1  原私有映射找回并核过：准入记录签发、封印有效、覆盖 3 份映射且与 dist 原物一致',
    admit.code === 0 && verifySealedRecord(admission) === true && admission.status === 'admitted' && admission.maps.length === receiptA.maps.length,
    `maps=${admission.maps.length}`)

  const verifyAdmittedA = nodeScript('准入后复核 A 原印次（维修窗口）', 'verify-proof.mjs',
    [rootA, '--require-mapping-admission', '--json', '--record', join(evidence, '04-verify-A-admitted.json')], { json: true })
  check('F2  A 原印次验包判定 VERIFIED_AND_LOCATABLE，准入闸门通过',
    verifyAdmittedA.code === 0 && verifyAdmittedA.json?.verdict === 'VERIFIED_AND_LOCATABLE' &&
    verifyAdmittedA.json?.locationAuthorized === true && verifyAdmittedA.json?.mapping?.admission?.state === 'verified',
    verifyAdmittedA.json?.verdict)

  await copyTree(admissionPath, join(offlineRelease, 'private', 'mapping-admission.json'))
  const verifyAdmittedOffline = nodeScript('离线机补入准入后复核', 'verify-proof.mjs',
    [offlineRelease, '--require-mapping-admission', '--json', '--record', join(evidence, '05-verify-offline-admitted.json')], { json: true })
  check('F3  离线验包窗口补证后同样 VERIFIED_AND_LOCATABLE',
    verifyAdmittedOffline.code === 0 && verifyAdmittedOffline.json?.locationAuthorized === true)

  // 接班人拿原验包记录接办：对原签发印次运行指定脚本定位报错坐标。
  const locateFinal = nodeScript('接班人用指定脚本定位 A 原包报错坐标', 'locate-proof.mjs',
    [rootA, coord.file, String(coord.line), String(coord.column)], { json: true })
  await writeJson(join(evidence, '06-locate-original-A.json'), locateFinal.json ?? { raw: locateFinal.stdout })
  check('F4  维修真正拿到原包坐标定位结果：desk.js:6:1（经签发回执核对脚本与映射）',
    locateFinal.code === 0 && locateFinal.json?.edition === ED_A && String(locateFinal.json?.source).endsWith('desk.js') &&
    locateFinal.json?.line === 6 && locateFinal.json?.column === 1, JSON.stringify(locateFinal.json))

  // 办法一：以印务组实际保管的那份 public + 原回执私有映射组装定位根。
  const t1LocateRoot = join(t1, 'locate-root')
  await copyTree(t1PrintingPublic, join(t1LocateRoot, 'public'))
  await copyTree(join(rootA, 'private'), join(t1LocateRoot, 'private'))
  const locateT1 = nodeScript('办法一：用印务保管份+原映射定位', 'locate-proof.mjs',
    [t1LocateRoot, coord.file, String(coord.line), String(coord.column)], { json: true })
  await writeJson(join(t1, 'locate-result.json'), locateT1.json ?? { raw: locateT1.stdout })
  check('F5  办法一（印务已领）：以印务实际保管脚本对照后定位成功，只办维修补证未重办接收',
    locateT1.code === 0 && locateT1.json?.edition === ED_A && locateT1.json?.line === 6 && String(locateT1.json?.source).endsWith('desk.js'),
    JSON.stringify(locateT1.json))

  // 办法二：以本次首次交给印务的那份 public + 原回执私有映射组装定位根。
  const t2LocateRoot = join(t2, 'locate-root')
  await copyTree(t2PrintingPublic, join(t2LocateRoot, 'public'))
  await copyTree(join(rootA, 'private'), join(t2LocateRoot, 'private'))
  const locateT2 = nodeScript('办法二：用首次移交印务份+原映射定位', 'locate-proof.mjs',
    [t2LocateRoot, coord.file, String(coord.line), String(coord.column)], { json: true })
  await writeJson(join(t2, 'locate-result.json'), locateT2.json ?? { raw: locateT2.stdout })
  check('F6  办法二（凭据+交付方自留）：首次移交的实际公开脚本与原映射完成内部定位',
    locateT2.code === 0 && locateT2.json?.edition === ED_A && locateT2.json?.line === 6 && String(locateT2.json?.source).endsWith('desk.js'),
    JSON.stringify(locateT2.json))

  // 同名副本 + 原私有映射组成的定位根必须因摘要不符失败。
  const decoyLocateRoot = join(evidence, 'decoy-locate-root')
  await copyTree(decoyPublic, join(decoyLocateRoot, 'public'))
  await copyTree(join(rootA, 'private'), join(decoyLocateRoot, 'private'))
  const locateDecoy = nodeScript('同名副本尝试定位（必须失败）', 'locate-proof.mjs',
    [decoyLocateRoot, coord.file, String(coord.line), String(coord.column)], { json: false, expectFail: true })
  check('F7  同名副本不能完成定位：locate 报“与签发回执不符”（不能用副本顶替原包）',
    locateDecoy.code === 1 && locateDecoy.stderr.includes('印制产物或私有调试资料与签发回执不符'),
    locateDecoy.stderr.split('\n').find((line) => line.startsWith('Error:')) || locateDecoy.stderr.trim().split('\n')[0])

  // 封印被篡改的交接条必须被拒（fail closed）。
  const tamperedSlip = join(evidence, 'tampered-credential.json')
  // 只改摘要一个十六进制字符而不重算 seal，封印必然失配。
  const badDigest = digestD.slice(0, -1) + (digestD.endsWith('0') ? '1' : '0')
  const tampered = { ...credT1, packageDigest: badDigest }
  await writeJson(tamperedSlip, tampered)
  const tamperReceive = nodeScript('篡改摘要的交接条办理（必须拒绝）', 'handover-proof.mjs',
    ['receive', '--slip', tamperedSlip, '--package', t1PrintingPublic, '--ledger', join(evidence, 'tamper-ledger')],
    { json: true, expectFail: true })
  check('F8  交接条封印/内容篡改被拒绝（SLIP_SEAL_INVALID，退出 1）',
    tamperReceive.code === 1 && tamperReceive.stderr.includes('SLIP_SEAL_INVALID'), tamperReceive.stderr.trim().split('\n')[0])

  // ---------------------------------------------------------------
  section('G. 证据汇总与验收报告')
  await writeJson(join(evidence, 'command-runs.json'), commandRuns)
  const passed = checks.filter((c) => c.ok).length
  const failed = checks.length - passed
  const summary = {
    school: SCHOOL,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    editionOriginal: ED_A,
    editionLatest: ED_B,
    packageDigest: digestD,
    errorCoordinate: coord,
    total: checks.length,
    passed,
    failed,
    checks,
  }
  await writeJson(join(ACCEPTANCE_DIR, 'summary.json'), summary)
  await writeJson(join(WORK, 'summary.json'), summary)

  const md = renderReport(summary, { machineSign, machineVerify, shiftDir, t1, t2, evidence, rootA, rootB, offlineRelease })
  await writeFile(join(ACCEPTANCE_DIR, '验收报告.md'), md, 'utf8')
  await writeFile(join(WORK, 'ACCEPTANCE-REPORT.md'), md, 'utf8')

  console.log(`\n验收断言：${passed}/${checks.length} 通过，${failed} 失败`)
  console.log(`汇总：${join(ACCEPTANCE_DIR, 'summary.json')}`)
  console.log(`报告：${join(ACCEPTANCE_DIR, '验收报告.md')}`)
  if (failed > 0) {
    console.error('存在失败验收点，请查看报告与 evidence/command-runs.json')
    process.exit(1)
  }
  console.log('全部验收点通过。')
}

const CREDENTIAL_KIND_CONST = 'proof-verification-credential'
const CUSTODY_KIND_CONST = 'proof-custody-confirmation'

function renderReport(summary, paths) {
  const lines = []
  lines.push(`# ${summary.school} 印次签发与离线复验验收报告`)
  lines.push('')
  lines.push(`- 验收时间：${summary.startedAt} → ${summary.finishedAt}`)
  lines.push(`- 原印次：\`${summary.editionOriginal}\`；干扰用最新印次：\`${summary.editionLatest}\``)
  lines.push(`- 原公开包同一有效摘要：\`${summary.packageDigest}\``)
  lines.push(`- 报错坐标：\`${summary.errorCoordinate.file} ${summary.errorCoordinate.line} ${summary.errorCoordinate.column}\` → \`${summary.errorCoordinate.source}:${summary.errorCoordinate.sourceLine}:${summary.errorCoordinate.sourceColumn}\``)
  lines.push(`- 断言结果：**${summary.passed}/${summary.total} 通过**${summary.failed ? `，${summary.failed} 失败` : ''}`)
  lines.push('')
  lines.push('## 演练设置')
  lines.push('')
  lines.push('用真实 `INTERNAL_DEBUG=1 npm run build` 产物执行 `publish-proof` 签发；以目录隔离模拟两台机器：')
  lines.push('')
  lines.push(`- 签发机/交付方/维修侧：\`${paths.machineSign}\`（含 A 原印次、B 最新印次、latest-edition 快照）`)
  lines.push(`- 离线验包机：\`${paths.machineVerify}\`（A 整包离线副本）`)
  lines.push(`- 换班交接目录：\`${paths.shiftDir}\`（同印次同名副本）`)
  lines.push(`- 办法一（正式移交印务）：\`${paths.t1}\``)
  lines.push(`- 办法二（只交凭据、交付方自留）：\`${paths.t2}\``)
  lines.push(`- 命令证据与验包记录：\`${paths.evidence}\``)
  lines.push('')
  lines.push('## 关键业务结论')
  lines.push('')
  lines.push('1. **签发与离线验包共用核对内核** `frontend/scripts/proof-core.mjs`：印次校验、文件枚举、回执摘要核对、公开包无 `.map`、脚本无 `sourceMappingURL`、内部映射摘要/解析、维修准入判定全部同源；`publish-proof` 与 `verify-proof` 都调用它。')
  lines.push('2. **指定脚本仍按签发回执定位**：即使签发机上存在更新印次 B 的公共网页与内部映射，`locate-proof <A 目录> …` 仍返回 A 回执的 `云杉…A` 印次与 `../../desk.js:6:1`；对 B 目录定位则返回 B。命令参数与原有输出格式不变。')
  lines.push('3. **两个验包窗口接班前都显示通过**：签发机窗口与离线机副本窗口对原公开包均判定 `PUBLIC_VERIFIED_MAPPING_PENDING`（退出 0），摘要同为 D；报告明确“私有映射来源待查、不授权定位”；`--require-mapping-admission` 闸门在补证前以退出码 3 拦截，公开包通过不能代替维修准入。')
  lines.push('4. **换班同名副本被识破**：交接目录收到的同印次同名公开包页面可开、无映射文件与私有调试引用，但 `assets/desk-*.js` 摘要与 A 回执不符；`verify-proof` 退出 2（`PUBLIC_MISMATCH`），凭交接条办理接收时退出 3（`PACKAGE_DIGEST_MISMATCH`），用它组装定位根时 `locate-proof` 报“与签发回执不符”。')
  lines.push('5. **办法一（先正式交印务带走）**：印务组实际保管份摘要=D；印务签署的保管确认经 `receive` 核对为换班前早已领件（`ALREADY_RECEIVED`，台账仅一条接收记录）；接班人拿验证凭据办理被拒并被告知向印务保管位置取回；重复办理不重复首领；维修以印务保管份对照验包通过，找回 dist 原映射并准入后只办维修补证，用印务保管份+原映射定位到 `desk.js:6:1`。')
  lines.push('6. **办法二（只交验证凭据、包留交付方）**：凭据办理接收被拒（`CREDENTIAL_CANNOT_EFFECT_RECEIPT`，台账无接收）；交付方自签 `self-retained` 保管确认；接班人出示交付方原包复核后，本次才首次移交印务（`RECEIPT_RECORDED`，复制到印务保管目录且摘要不变）；之后重复办理幂等、凭据不再能办理；补证准入后用首次移交份+原映射定位成功。')
  lines.push('7. **两张交接条不能互相代替**：验证凭据（只证明验包）与保管确认（证明保管/领件）封印均有效且引用同一 D，但 `receive` 按类型与台账状态分别裁定；印务已领的不能重复首领，交付方自留的不会被算成印务领件；任何分支都不能用同名副本完成领取或定位。')
  lines.push('')
  lines.push('## 验收断言明细')
  lines.push('')
  lines.push('| 编号 | 验收点 | 结果 | 证据/细节 |')
  lines.push('| --- | --- | --- | --- |')
  for (const c of summary.checks) {
    const detail = String(c.detail || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
    lines.push(`| ${c.id} | ${c.name} | ${c.ok ? '✅ 通过' : '❌ 失败'} | ${detail.slice(0, 220)} |`)
  }
  lines.push('')
  lines.push('## 复现方式')
  lines.push('')
  lines.push('```bash')
  lines.push('cd frontend')
  lines.push('INTERNAL_DEBUG=1 npm run build')
  lines.push('npm run accept-scenario   # 重新执行本报告对应的全套演练与断言')
  lines.push('```')
  lines.push('')
  lines.push('单独使用新核对命令：')
  lines.push('')
  lines.push('```bash')
  lines.push('# 离线验包（release 根目录或公开包目录 + --receipt）')
  lines.push('npm run verify-proof -- /path/to/EDITION --json --record verify-record.json')
  lines.push('npm run verify-proof -- /path/to/public --receipt /path/to/private/receipt.json --require-mapping-admission')
  lines.push('')
  lines.push('# 交接条与接收裁定')
  lines.push('npm run handover-proof -- credential --record verify-record.json --out credential.json')
  lines.push('npm run handover-proof -- custody --edition EDITION --digest sha256:... --holder printing \\')
  lines.push('  --signed-by 印务组·某某 --basis formal-handover --location /path/to/public --out custody.json')
  lines.push('npm run handover-proof -- receive --slip custody.json --package /path/to/public --ledger ./ledger')
  lines.push('')
  lines.push('# 维修侧映射找回与准入，然后仍由指定脚本按回执定位')
  lines.push('npm run handover-proof -- admit --release proof-releases/EDITION --source-root dist --admitted-by 维修组')
  lines.push('npm run locate-proof -- proof-releases/EDITION assets/desk-*.js 1 595')
  lines.push('```')
  lines.push('')
  return lines.join('\n')
}

main().catch((error) => {
  console.error('验收脚本自身异常：', error)
  process.exit(1)
})
