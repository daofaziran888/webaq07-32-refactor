// 离线复验脚本：对被复制/交付的印次包做与签发侧一致的核对。
//
// 用法：
//   npm run verify-proof -- <印次目录> [--edition <印次>] [--receipt <回执路径>]
//                        [--private-dir <映射目录>] [--admission <准入记录>]
//                        [--record <验包记录输出>] [--json]
//                        [--require-mapping-admission]
//
// <印次目录> 可以是签发产物根目录（含 public/ 与 private/receipt.json），
// 也可以直接是公开包目录（含 index.html）；后者必须用 --receipt 指定同次签发回执。
//
// 退出码：
//   0 公开包核对通过（私有映射准入状态在报告中如实标注，来源待查时仍为 0，
//     但 locationAuthorized=false，报告明确不得据此定位）；
//   2 公开包核对未通过（摘要不符 / 缺件 / 多件 / 含映射或调试指向 / 印次不符）；
//   3 公开包通过，但 --require-mapping-admission 下私有映射尚未通过维修侧准入；
//   4 内部映射摘要/解析失败，或准入记录被拒绝（fail closed）；
//   1 用法或读取类错误。

import { access, mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import {
  ADMISSION_FILENAME,
  RECEIPT_FILENAME,
  ProofCheckError,
  loadReceipt,
  parseNamedArgs,
  runVerification,
  verifyExitCode,
} from './proof-core.mjs'

const usage = [
  '用法：npm run verify-proof -- <印次目录|公开包目录> [选项]',
  '  --edition <印次>              要求与回执印次一致',
  '  --receipt <回执.json>         公开包目录模式下指定同次签发回执',
  '  --private-dir <目录>          内部映射所在目录（默认回执旁的 private 目录）',
  '  --admission <准入记录.json>   私有映射来源准入记录（默认 <映射目录>/mapping-admission.json）',
  '  --record <验包记录.json>      将结构化验包记录写入该文件',
  '  --json                        只输出 JSON 报告',
  '  --require-mapping-admission   维修侧准入闸门：映射未准入时以退出码 3 失败',
].join('\n')

const args = parseNamedArgs(process.argv.slice(2))
if (args.help || args.h) {
  console.log(usage)
  process.exit(0)
}
const packageArgument = args._[0]
if (!packageArgument) {
  console.error(usage)
  process.exit(1)
}

function renderHuman(report) {
  const lines = []
  const head = report.publicVerified ? '离线验包：公开包核对通过' : '离线验包：核对未通过'
  lines.push('='.repeat(64))
  lines.push(head)
  lines.push(`印次：${report.edition}${report.expectedEdition && report.expectedEdition !== report.edition ? `（要求 ${report.expectedEdition}）` : ''}`)
  lines.push(`包目录：${report.package.publicRoot}`)
  lines.push(`回执：${report.receipt.path}`)
  lines.push(`回执摘要：${report.receipt.sha256.slice(0, 24)}…`)
  lines.push(`公开包有效摘要：${report.packageDigest}`)
  lines.push('-'.repeat(64))

  const pub = report.public
  lines.push(`公开产物：${pub.fileCount}/${pub.receiptCount} 个文件；回执摘要一致：${pub.verified ? '是' : '否'}`)
  if (pub.missing.length) lines.push(`  缺少：${pub.missing.map((item) => item.path).join(', ')}`)
  if (pub.mismatched.length) {
    for (const item of pub.mismatched) {
      lines.push(`  摘要不符：${item.path}（回执 ${item.expectedSha256.slice(0, 16)}… / 实际 ${item.actualSha256.slice(0, 16)}…）`)
    }
  }
  if (pub.extra.length) lines.push(`  未登记多余文件：${pub.extra.join(', ')}`)
  lines.push(`公开包无 .map 映射文件：${pub.hygiene.mapFiles.length === 0 ? '是' : '否（' + pub.hygiene.mapFiles.join(', ') + '）'}`)
  lines.push(`公开脚本无私有调试指向：${pub.hygiene.debugReferences.length === 0 ? '是' : '否（' + pub.hygiene.debugReferences.map((r) => r.path).join(', ') + '）'}`)

  const map = report.mapping
  if (map.checked) {
    lines.push('-'.repeat(64))
    lines.push(`同次回执内部映射：${map.fileCount} 份；摘要一致：${map.hashMatch ? '是' : '否'}；可解析：${map.parseable ? '是' : '否'}`)
    if (map.extraMaps.length) lines.push(`  回执外额外映射：${map.extraMaps.join(', ')}`)
    const admission = map.admission
    const stateText = {
      verified: '已准入（来源已核）',
      pending: '待补证（来源不明 / 准入未完成）',
      rejected: '被拒绝（准入记录不可信）',
      absent: '无准入记录（来源待查）',
    }[admission.state] ?? admission.state
    lines.push(`维修侧映射准入：${stateText}`)
    if (admission.admittedBy) lines.push(`  准入人：${admission.admittedBy}；时间：${admission.admittedAt ?? '-'}`)
    if (admission.origin) lines.push(`  来源说明：${admission.origin}`)
    for (const reason of admission.reasons) lines.push(`  · ${reason}`)
    lines.push(`允许凭映射定位：${map.locatable ? '是' : '否'}`)
  } else {
    lines.push('-'.repeat(64))
    lines.push('同次回执内部映射：本次仅核验公开包（未提供 private 映射目录）')
  }

  lines.push('-'.repeat(64))
  lines.push(`判定：${report.verdict}`)
  for (const message of report.messages) lines.push(`  ${report.publicVerified ? '·' : '✗'} ${message}`)
  if (report.publicVerified && !report.locationAuthorized) {
    lines.push('提示：公开包通过只代表公开产物与回执一致、公开卫生合格；')
    lines.push('      私有映射来源未通过维修侧准入前，验包记录不得被用来声称“可凭映射定位”。')
  }
  lines.push('='.repeat(64))
  return lines.join('\n')
}

try {
  const packageArgumentResolved = resolve(packageArgument)
  const hasDirectIndex = await access(join(packageArgumentResolved, 'index.html')).then(() => true).catch(() => false)
  const hasPublicIndex = await access(join(packageArgumentResolved, 'public', 'index.html')).then(() => true).catch(() => false)

  let packageRoot
  let publicRoot
  let receiptPath
  let privateDir
  let mode

  if (hasPublicIndex) {
    mode = 'release'
    packageRoot = packageArgumentResolved
    publicRoot = join(packageRoot, 'public')
    receiptPath = args.receipt ? resolve(args.receipt) : join(packageRoot, 'private', RECEIPT_FILENAME)
    privateDir = args['private-dir'] ? resolve(args['private-dir']) : join(packageRoot, 'private')
  } else if (hasDirectIndex) {
    mode = 'public'
    packageRoot = packageArgumentResolved
    publicRoot = packageRoot
    if (!args.receipt) {
      throw new ProofCheckError('RECEIPT_REQUIRED', '公开包目录模式必须用 --receipt 指定同次签发回执')
    }
    receiptPath = resolve(args.receipt)
    privateDir = args['private-dir'] ? resolve(args['private-dir']) : dirname(receiptPath)
  } else {
    throw new ProofCheckError('PACKAGE_NOT_FOUND', `包目录 ${packageArgumentResolved} 下既无 index.html，也无 public/index.html`)
  }

  const admissionPath = args.admission
    ? resolve(args.admission)
    : join(privateDir, ADMISSION_FILENAME)

  const receiptInfo = await loadReceipt(receiptPath)
  const report = await runVerification({
    packageArgument,
    packageRoot,
    publicRoot,
    privateDir,
    receiptInfo,
    expectedEdition: args.edition ? String(args.edition) : null,
    admissionPath,
  })
  report.recordId = `VR-${randomUUID()}`
  report.issuedAt = report.checkedAt

  if (args.record) {
    const recordPath = resolve(String(args.record))
    await mkdir(dirname(recordPath), { recursive: true })
    await writeFile(recordPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(renderHuman(report))
    if (args.record) console.log(`验包记录已写入：${resolve(String(args.record))}`)
  }

  process.exit(verifyExitCode(report, { requireMappingAdmission: Boolean(args['require-mapping-admission']) }))
} catch (error) {
  if (error instanceof ProofCheckError) {
    console.error(`验包失败 [${error.code}]：${error.message}`)
  } else {
    console.error(error instanceof Error ? error.message : String(error))
  }
  process.exit(1)
}
