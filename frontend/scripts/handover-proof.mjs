// 交接条与印务接收裁定工具。
//
// 两类互相独立、不能互相代替的交接条（都绑定原公开包的同一有效摘要）：
//   1. proof-verification-credential 验证凭据：来自 verify-proof 验包记录，
//      只证明公开包核对结果，不是领件凭证，不能办理印务实际接收。
//   2. proof-custody-confirmation 保管确认：由实际领件方（印务组，随正式移交）
//      或交付方自己（公开包保留在交付方时）签署，证明包的保管位置与接收状态。
//
// 子命令：
//   credential --record <验包记录.json> --out <验证凭据.json> [--issued-by <人>]
//   custody    --edition <印次> --digest sha256:<hex> --holder printing|deliverer
//              --signed-by <签署人> --out <保管确认.json>
//              [--basis formal-handover|self-retained] [--location <保管位置>] [--at <ISO>]
//   admit      --release <印次目录> [--out <准入记录.json>] [--admitted-by <人>]
//              [--origin <来源说明>] [--source-root <构建源 dist 目录>]
//   receive    --slip <交接条.json> --package <公开包目录|印次目录> --ledger <台账目录>
//              [--receipt <签发回执.json>] [--custody-dir <印务保管根目录>]
//              [--operator <接班人>]
//   status     --ledger <台账目录>

import { access, cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import {
  ADMISSION_SCHEMA,
  EDITION_PATTERN,
  SLIP_SCHEMA,
  ProofCheckError,
  buildDirectoryManifest,
  isDigest,
  loadReceipt,
  parseNamedArgs,
  receiptPackageDigest,
  sealPayload,
  sha256,
  verifySealedRecord,
} from './proof-core.mjs'

const CREDENTIAL_KIND = 'proof-verification-credential'
const CUSTODY_KIND = 'proof-custody-confirmation'
const LEDGER_SCHEMA = 'proof-handover-ledger/1'

function nowIso() {
  return new Date().toISOString()
}

async function writeJson(filePath, value) {
  const target = resolve(filePath)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, JSON.stringify(value, null, 2) + '\n', 'utf8')
  return target
}

async function readJsonOrNull(filePath) {
  try {
    return JSON.parse(await readFile(resolve(filePath), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function newSlipId(prefix) {
  return `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

// 识别 --package 是公开包目录还是含 public/ 的印次根目录。
async function resolvePublicRoot(packageArgument) {
  const root = resolve(packageArgument)
  const direct = join(root, 'index.html')
  if (await access(direct).then(() => true).catch(() => false)) return root
  const publicIndex = join(root, 'public', 'index.html')
  if (await access(publicIndex).then(() => true).catch(() => false)) return join(root, 'public')
  throw new ProofCheckError('PACKAGE_NOT_FOUND', `办理接收的包目录 ${root} 中没有 index.html`)
}

function decision(partial) {
  return {
    tool: 'handover-proof',
    command: 'receive',
    at: nowIso(),
    ...partial,
  }
}

async function cmdCredential(args) {
  if (!args.record || !args.out) {
    throw new ProofCheckError('USAGE', 'credential 需要 --record <验包记录.json> 与 --out <验证凭据.json>')
  }
  const record = JSON.parse(await readFile(resolve(args.record), 'utf8'))
  if (!record?.edition || !record.packageDigest) {
    throw new ProofCheckError('RECORD_SHAPE_INVALID', '验包记录缺少 edition/packageDigest，不能签发验证凭据')
  }
  const credential = {
    kind: CREDENTIAL_KIND,
    schema: SLIP_SCHEMA,
    slipId: newSlipId('VC'),
    edition: record.edition,
    packageDigest: record.packageDigest,
    recordId: record.recordId ?? null,
    verifyVerdict: record.verdict ?? null,
    publicVerified: Boolean(record.publicVerified),
    locationAuthorized: Boolean(record.locationAuthorized),
    mappingAdmissionState: record.mapping?.admission?.state ?? 'unknown',
    issuedBy: args['issued-by'] || '离线验包班',
    issuedAt: nowIso(),
    role: 'verification-credential-only',
    statement:
      '本凭据仅记录该印次公开包的离线验包结果与有效摘要，证明公开包通过核对；' +
      '它不是印务领件凭证，不能代替保管确认办理实际接收，也不授权凭来源待查的私有映射定位。',
  }
  credential.seal = sealPayload(credential)
  const out = await writeJson(args.out, credential)
  console.log(JSON.stringify({ ok: true, kind: CREDENTIAL_KIND, slipId: credential.slipId, edition: credential.edition, packageDigest: credential.packageDigest, out }, null, 2))
}

async function cmdCustody(args) {
  const edition = args.edition
  const digest = args.digest
  const holder = args.holder
  const signedBy = args['signed-by']
  if (!edition || !EDITION_PATTERN.test(String(edition))) {
    throw new ProofCheckError('USAGE', 'custody 需要合法 --edition <印次编号>')
  }
  if (!isDigest(digest)) {
    throw new ProofCheckError('USAGE', 'custody 需要 --digest sha256:<64位十六进制>（以验包报告 packageDigest 为准）')
  }
  if (holder !== 'printing' && holder !== 'deliverer') {
    throw new ProofCheckError('USAGE', '--holder 只能是 printing（印务组领件保管）或 deliverer（交付方自留保管）')
  }
  if (!signedBy) {
    throw new ProofCheckError('USAGE', 'custody 需要 --signed-by <实际签署人>')
  }
  const defaultBasis = holder === 'printing' ? 'formal-handover' : 'self-retained'
  const basis = args.basis || defaultBasis
  if (basis !== 'formal-handover' && basis !== 'self-retained') {
    throw new ProofCheckError('USAGE', '--basis 只能是 formal-handover 或 self-retained')
  }
  if (holder === 'printing' && basis !== 'formal-handover') {
    throw new ProofCheckError('RULE_VIOLATION', '印务组保管确认只能对应先前的正式移交（formal-handover）')
  }
  if (holder === 'deliverer' && basis !== 'self-retained') {
    throw new ProofCheckError('RULE_VIOLATION', '交付方自行保管只能签发 self-retained 保管确认，不能算作印务已领件')
  }
  const custody = {
    kind: CUSTODY_KIND,
    schema: SLIP_SCHEMA,
    slipId: newSlipId('CC'),
    edition: String(edition),
    packageDigest: digest,
    holder,
    basis,
    custodyLocation: args.location ? resolve(String(args.location)) : null,
    signedBy: String(signedBy),
    signedAt: args.at ? String(args.at) : nowIso(),
    role: 'custody-confirmation',
    statement:
      holder === 'printing'
        ? '印务组确认已凭正式移交实际领到该印次公开包，并按本确认所载摘要保管；后续以本份实物为核对对照。'
        : '交付方确认该印次公开包在办理实际接收前由交付方自行保管，尚未交给印务组；本确认不构成印务领件。',
    note: args.note || null,
  }
  custody.seal = sealPayload(custody)
  const out = await writeJson(args.out, custody)
  console.log(JSON.stringify({ ok: true, kind: CUSTODY_KIND, slipId: custody.slipId, edition: custody.edition, holder, basis, packageDigest: custody.packageDigest, out }, null, 2))
}

async function cmdAdmit(args) {
  if (!args.release) throw new ProofCheckError('USAGE', 'admit 需要 --release <印次目录>')
  const releaseRoot = resolve(args.release)
  const { receipt } = await loadReceipt(join(releaseRoot, 'private', 'receipt.json'))

  const maps = []
  for (const mapEntry of receipt.maps) {
    const privateMap = join(releaseRoot, 'private', mapEntry.path)
    const actual = sha256(await readFile(privateMap))
    if (actual !== mapEntry.sha256) {
      throw new ProofCheckError('ADMISSION_HASH_MISMATCH', `私有映射 ${mapEntry.path} 与签发回执摘要不符，不能准入`)
    }
    let sourceRootCheck = null
    if (args['source-root']) {
      const sourceMap = join(resolve(String(args['source-root'])), mapEntry.path)
      const sourceHash = sha256(await readFile(sourceMap))
      if (sourceHash !== mapEntry.sha256) {
        throw new ProofCheckError('ADMISSION_SOURCE_MISMATCH', `找回的源构建映射 ${mapEntry.path} 与签发回执摘要不符，来源不能确认`)
      }
      sourceRootCheck = resolve(String(args['source-root']))
    }
    maps.push({ path: mapEntry.path, bytes: mapEntry.bytes, sha256: mapEntry.sha256, sourceRoot: sourceRootCheck })
  }

  const admission = {
    kind: ADMISSION_SCHEMA,
    schema: ADMISSION_SCHEMA,
    edition: receipt.edition,
    status: 'admitted',
    admittedBy: args['admitted-by'] || '维修组',
    admittedAt: nowIso(),
    origin: args.origin || '原私有映射找回并逐份与签发回执核对一致',
    maps,
    note: '本准入是维修侧来源规则；公开包验包通过不能替代本记录。',
  }
  admission.seal = sealPayload(admission)
  const out = args.out ? resolve(String(args.out)) : join(releaseRoot, 'private', 'mapping-admission.json')
  await writeJson(out, admission)
  console.log(JSON.stringify({ ok: true, kind: ADMISSION_SCHEMA, edition: receipt.edition, admittedMaps: maps.length, out }, null, 2))
}

async function loadLedger(ledgerDir, edition, digest) {
  const ledgerPath = join(resolve(ledgerDir), 'ledger.json')
  let ledger = await readJsonOrNull(ledgerPath)
  if (!ledger) {
    ledger = {
      schema: LEDGER_SCHEMA,
      edition,
      packageDigest: digest,
      createdAt: nowIso(),
      events: [],
      receipt: null,
    }
  }
  if (ledger.edition !== edition || ledger.packageDigest !== digest) {
    throw new ProofCheckError('LEDGER_SCOPE_MISMATCH', `台账属于印次 ${ledger.edition} / 摘要 ${ledger.packageDigest}，与本次 ${edition} / ${digest} 不一致；不同印次或不同摘要不得共用台账`)
  }
  ledger.events ??= []
  return { ledger, ledgerPath }
}

function appendEvent(ledger, type, details) {
  const event = { seq: ledger.events.length + 1, at: nowIso(), type, ...details }
  ledger.events.push(event)
  return event
}

async function saveLedger(ledgerPath, ledger) {
  await writeJson(ledgerPath, ledger)
}

async function cmdReceive(args) {
  if (!args.slip || !args.package || !args.ledger) {
    throw new ProofCheckError('USAGE', 'receive 需要 --slip <交接条> --package <包目录> --ledger <台账目录>')
  }
  const slipPath = resolve(args.slip)
  const slip = JSON.parse(await readFile(slipPath, 'utf8'))
  verifySealedRecord(slip)

  const publicRoot = await resolvePublicRoot(args.package)
  const actualManifest = await buildDirectoryManifest(publicRoot)
  const digestMatch = actualManifest.digest === slip.packageDigest

  const checks = { sealValid: true, packageDigestMatch: digestMatch, presentedPublicRoot: publicRoot }

  if (!digestMatch) {
    const result = decision({
      accepted: false,
      exitCode: 3,
      outcome: 'PACKAGE_DIGEST_MISMATCH',
      slipKind: slip.kind,
      slipId: slip.slipId,
      edition: slip.edition,
      expectedDigest: slip.packageDigest,
      actualDigest: actualManifest.digest,
      message: '出示的公开包与交接条所载原包摘要不一致：同名副本不能办理接收，也不能用于定位。',
      checks,
    })
    console.log(JSON.stringify(result, null, 2))
    process.exit(3)
  }

  if (args.receipt) {
    const { receipt } = await loadReceipt(args.receipt)
    const receiptDigest = receiptPackageDigest(receipt)
    checks.receiptPath = resolve(args.receipt)
    checks.receiptEditionMatch = receipt.edition === slip.edition
    checks.receiptDigestMatch = receiptDigest === slip.packageDigest && receiptDigest === actualManifest.digest
    if (!checks.receiptEditionMatch || !checks.receiptDigestMatch) {
      const result = decision({
        accepted: false,
        exitCode: 3,
        outcome: 'RECEIPT_CROSS_CHECK_FAILED',
        slipKind: slip.kind,
        slipId: slip.slipId,
        edition: slip.edition,
        message: '交接条摘要/印次与原签发回执交叉核对失败，拒绝办理。',
        checks,
      })
      console.log(JSON.stringify(result, null, 2))
      process.exit(3)
    }
  }

  const { ledger, ledgerPath } = await loadLedger(args.ledger, slip.edition, slip.packageDigest)
  const operator = args.operator ? String(args.operator) : null

  const base = {
    slipKind: slip.kind,
    slipId: slip.slipId,
    edition: slip.edition,
    packageDigest: slip.packageDigest,
    operator,
    checks,
    ledgerPath,
  }

  // 台账中已有印务接收记录：任何交接条再次尝试都不得重复首领。
  if (ledger.receipt) {
    appendEvent(ledger, 'RECEIVE_ATTEMPT', {
      slipKind: slip.kind,
      slipId: slip.slipId,
      operator,
      outcome: slip.kind === CREDENTIAL_KIND ? 'CREDENTIAL_PRESENTED_BUT_RECEIPT_ALREADY_RECORDED' : 'ALREADY_RECEIVED',
    })
    await saveLedger(ledgerPath, ledger)
    const isCredential = slip.kind === CREDENTIAL_KIND
    const result = decision({
      ...base,
      accepted: false,
      exitCode: 0,
      outcome: isCredential ? 'CREDENTIAL_REJECTED_RECEIPT_ALREADY_RECORDED' : 'ALREADY_RECEIVED',
      instrumentAccepted: false,
      receiptState: 'ALREADY_RECEIVED',
      receipt: ledger.receipt,
      retrieveFrom: ledger.receipt.custodyPath || slip.custodyLocation || publicRoot,
      message: isCredential
        ? '验证凭据只能证明验包，不能代替保管确认办理接收；台账显示印务此前已凭保管确认领件，不得重复首领。原包向保管方取回核对。'
        : '该印次公开包此前已由印务组实际领件并保管，本次仅核对，不重复办理接收。',
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (slip.kind === CREDENTIAL_KIND) {
    appendEvent(ledger, 'CREDENTIAL_ATTEMPT_REJECTED', { slipId: slip.slipId, operator })
    await saveLedger(ledgerPath, ledger)
    const result = decision({
      ...base,
      accepted: false,
      exitCode: 0,
      outcome: 'CREDENTIAL_CANNOT_EFFECT_RECEIPT',
      instrumentAccepted: false,
      receiptState: 'NOT_RECEIVED',
      receipt: null,
      retrieveFrom: slip.custodyLocation || null,
      message: '验证凭据不是领件凭证：请由实际保管方出示原公开包，并凭保管确认办理首次印务接收。',
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (slip.kind !== CUSTODY_KIND) {
    throw new ProofCheckError('SLIP_KIND_UNKNOWN', `不认识的交接条类型 ${slip.kind}`)
  }

  if (slip.holder === 'printing' && slip.basis === 'formal-handover') {
    // 印务签署的保管确认对应换班之前已经完成的正式移交：核对确认既有领件事实，
    // 在台账中补登唯一一条接收记录（幂等；再次调用进入 ALREADY_RECEIVED 分支）。
    ledger.receipt = {
      status: 'RECEIVED',
      receiptAction: 'CONFIRMED_PRIOR_FORMAL_HANDOVER',
      recordedAt: nowIso(),
      source: 'custody-confirmation',
      slipId: slip.slipId,
      signedBy: slip.signedBy,
      signedAt: slip.signedAt,
      custodyPath: slip.custodyLocation || publicRoot,
      packageDigest: slip.packageDigest,
      operator,
    }
    appendEvent(ledger, 'PRINTING_RECEIPT_CONFIRMED', {
      slipId: slip.slipId,
      signedBy: slip.signedBy,
      custodyPath: ledger.receipt.custodyPath,
      operator,
    })
    await saveLedger(ledgerPath, ledger)
    const result = decision({
      ...base,
      accepted: false,
      exitCode: 0,
      outcome: 'ALREADY_RECEIVED',
      instrumentAccepted: true,
      receiptState: 'ALREADY_RECEIVED',
      receipt: ledger.receipt,
      retrieveFrom: ledger.receipt.custodyPath,
      message: `保管确认由实际领件方 ${slip.signedBy} 签署：印务组在换班前已正式领到并保管原包，本次只核对补证，不重办接收。`,
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (slip.holder === 'deliverer' && slip.basis === 'self-retained') {
    // 交付方自留保管确认：台账此前无接收记录，出示的原包摘要已核过，
    // 本次才把该包首次交给印务；如给 --custody-dir，则复制到印务保管位置。
    let custodyPath = slip.custodyLocation || publicRoot
    let transferred = false
    if (args['custody-dir']) {
      const custodyRoot = resolve(String(args['custody-dir']))
      const target = join(custodyRoot, slip.edition, 'public')
      await mkdir(dirname(target), { recursive: true })
      await cp(publicRoot, target, { recursive: true })
      const copied = await buildDirectoryManifest(target)
      if (copied.digest !== slip.packageDigest) {
        throw new ProofCheckError('CUSTODY_COPY_DIGEST_MISMATCH', '复制到印务保管目录后的包摘要与交接条不一致')
      }
      custodyPath = target
      transferred = true
    }
    ledger.receipt = {
      status: 'RECEIVED',
      receiptAction: 'FIRST_HANDOVER_FROM_DELIVERER',
      recordedAt: nowIso(),
      source: 'custody-confirmation-self-retained',
      slipId: slip.slipId,
      signedBy: slip.signedBy,
      signedAt: slip.signedAt,
      presentedPackageRoot: publicRoot,
      custodyPath,
      transferredByCopy: transferred,
      packageDigest: slip.packageDigest,
      operator,
    }
    appendEvent(ledger, 'PRINTING_RECEIVED', {
      slipId: slip.slipId,
      signedBy: slip.signedBy,
      presentedPackageRoot: publicRoot,
      custodyPath,
      transferredByCopy: transferred,
      operator,
    })
    await saveLedger(ledgerPath, ledger)
    const result = decision({
      ...base,
      accepted: true,
      exitCode: 0,
      outcome: 'RECEIPT_RECORDED',
      instrumentAccepted: true,
      receiptState: 'RECEIVED',
      receipt: ledger.receipt,
      retrieveFrom: custodyPath,
      message: transferred
        ? '交付方出示的原公开包摘要核对一致，已凭交付方自留保管确认首次移交印务组并登记接收；随后可按原印次完成内部定位。'
        : '已按出示位置登记首次印务接收；建议使用 --custody-dir 把包复制到印务保管目录。',
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  throw new ProofCheckError('CUSTODY_RULE_VIOLATION', `保管确认的 holder/basis 组合不受支持：${slip.holder}/${slip.basis}`)
}

async function cmdStatus(args) {
  if (!args.ledger) throw new ProofCheckError('USAGE', 'status 需要 --ledger <台账目录>')
  const ledgerPath = join(resolve(args.ledger), 'ledger.json')
  const ledger = await readJsonOrNull(ledgerPath)
  console.log(JSON.stringify({ ledgerPath, exists: Boolean(ledger), ledger }, null, 2))
}

const args = parseNamedArgs(process.argv.slice(2))
const command = args._[0]
try {
  switch (command) {
    case 'credential':
      await cmdCredential(args)
      break
    case 'custody':
      await cmdCustody(args)
      break
    case 'admit':
      await cmdAdmit(args)
      break
    case 'receive':
      await cmdReceive(args)
      break
    case 'status':
      await cmdStatus(args)
      break
    case 'help':
    case '--help':
    case '-h':
      console.log('用法：npm run handover-proof -- <credential|custody|admit|receive|status> [选项]（详见脚本头注释）')
      break
    default:
      throw new ProofCheckError('UNKNOWN_COMMAND', `未知子命令 ${command ?? '(空)'}；支持 credential / custody / admit / receive / status`)
  }
} catch (error) {
  if (error instanceof ProofCheckError) {
    console.error(`交接办理失败 [${error.code}]：${error.message}`)
  } else {
    console.error(error instanceof Error ? error.stack || error.message : String(error))
  }
  process.exit(1)
}
