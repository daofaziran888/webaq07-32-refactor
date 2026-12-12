// 印次签发与离线复验共用的核对内核。
//
// 设计约束（见任务说明）：
// 1. 签发脚本 publish-proof.mjs 与离线验包脚本 verify-proof.mjs 必须使用同一套
//    印次 / 产物 / 公开卫生 / 内部映射核对规则，不允许各自维护一份会漂移的判断。
// 2. 指定定位脚本 locate-proof.mjs 的命令参数与行为保持不变，始终按签发回执
//    <印次目录>/private/receipt.json 定位，不受机器上是否存在更新印次的公共网页
//    或内部映射影响。
// 3. 公开包的准入卫生规则与签发时一致：public 内不得出现 .map 映射文件，脚本中
//    不得出现 sourceMappingURL 等私有调试指向（沿用 publish-proof 原有正则）。
// 4. 回执内的内部映射既要核摘要，也要过维修侧来源准入；来源不明时
//    locationAuthorized 必须为 false，公开包通过不能替代准入。

import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { SourceMap } from 'node:module'

export const PROOF_SCHEMA = 'proof-release/1'
export const REPORT_SCHEMA = 'proof-verify-report/1'
export const SLIP_SCHEMA = 'handover-slip/1'
export const ADMISSION_SCHEMA = 'mapping-admission/1'

export const RECEIPT_FILENAME = 'receipt.json'
export const ADMISSION_FILENAME = 'mapping-admission.json'

// 与 publish-proof.mjs 原有印次校验完全一致。
export const EDITION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

// locate-proof.mjs 原有发布脚本路径白名单。
export const ASSET_SCRIPT_PATTERN = /^assets\/[A-Za-z0-9_.-]+\.js$/

// 与 publish-proof.mjs 原有公开脚本调试指向判定完全一致的正则。
export const DEBUG_DIRECTIVE_PATTERN = /\/[/#*][#@]?\s*sourceMappingURL\s*=/

// 离线验包时除 .js 外也覆盖常见脚本后缀；签发侧历史只查 .js，
// 共用扫描器默认按 SCRIPT_EXTENSIONS 检查（当前构建只产出 .js，行为不变）。
export const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])

export const DIGEST_PREFIX = 'sha256:'

export class ProofCheckError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'ProofCheckError'
    this.code = code
    this.details = details
  }
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

export function digestValue(data) {
  return DIGEST_PREFIX + sha256(data)
}

export async function sha256File(filePath) {
  return sha256(await readFile(filePath))
}

export function assertEditionId(edition) {
  if (!edition || typeof edition !== 'string' || !EDITION_PATTERN.test(edition)) {
    throw new ProofCheckError('BAD_EDITION', '印次编号只能以字母或数字开头，仅含字母、数字、下划线、连字符，长度 1–64')
  }
  return edition
}

export function isDigest(value) {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value)
}

// 稳定规范化 JSON：对象键排序，保证同一份声明在任何进程里算出同一摘要/封印。
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}

export function hashCanonical(value) {
  return sha256(Buffer.from(canonicalJson(value), 'utf8'))
}

// 交接条 / 准入记录的自封印：对除 seal 外的声明内容取规范摘要。
export function sealPayload(payload) {
  const { seal: _seal, ...claims } = payload
  return hashCanonical(claims)
}

export function verifySealedRecord(record) {
  if (!record || typeof record !== 'object' || typeof record.seal !== 'string') {
    throw new ProofCheckError('SLIP_SEAL_MISSING', '交接条缺少封印字段 seal')
  }
  const expected = sealPayload(record)
  if (!timingSafeEqualHex(expected, record.seal)) {
    throw new ProofCheckError('SLIP_SEAL_INVALID', '交接条封印与声明内容不符，记录可能被篡改')
  }
  return true
}

function timingSafeEqualHex(a, b) {
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i += 1) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return mismatch === 0
}

// 递归列出常规文件（排序）。与 publish-proof 原有 files() 行为一致：
// 遇到目录项既不是文件也不是目录（如符号链接/设备文件）即拒绝。
export async function listRegularFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const found = []
  for (const entry of entries) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      found.push(...await listRegularFiles(absolute))
    } else if (entry.isFile()) {
      found.push(absolute)
    } else {
      throw new ProofCheckError('NON_REGULAR_FILE', `构建产物仅允许常规文件 ${entry.name}`)
    }
  }
  return found.sort()
}

// 跨平台相对路径统一为 POSIX 风格（回执里的 path 一律使用 / 分隔）。
export function posixRelative(root, absolute) {
  return relative(resolve(root), absolute).split('\\').join('/')
}

export async function readJsonFile(filePath) {
  let text
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    throw new ProofCheckError('RECORD_READ_FAILED', `无法读取记录 ${filePath}：${error.message}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new ProofCheckError('RECORD_JSON_INVALID', `记录不是合法 JSON：${filePath}（${error.message}）`)
  }
}

// 回执级公开包摘要：只依赖回执 deployed 清单（路径/字节/摘要），
// 因此两张交接条可以引用“原包的同一有效摘要”，且与磁盘重算结果可互相核对。
export function receiptPackageDigest(receipt) {
  const manifest = normalizeManifestEntries(receipt?.deployed)
  return DIGEST_PREFIX + hashCanonical(manifest.map((entry) => ({
    path: entry.path,
    bytes: entry.bytes,
    sha256: entry.sha256,
  })))
}

export function normalizeManifestEntries(entries) {
  if (!Array.isArray(entries)) {
    throw new ProofCheckError('RECEIPT_SHAPE_INVALID', '回执缺少 deployed 清单数组')
  }
  return entries
    .map((entry) => ({
      path: entry?.path,
      bytes: Number(entry?.bytes),
      sha256: entry?.sha256,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

// 扫描目录下全部文件，产出与回执同构的实际清单与包摘要。
export async function buildDirectoryManifest(root) {
  const rootResolved = resolve(root)
  const files = await listRegularFiles(rootResolved)
  const manifest = []
  for (const absolute of files) {
    const path = posixRelative(rootResolved, absolute)
    const data = await readFile(absolute)
    manifest.push({ path, bytes: data.length, sha256: sha256(data) })
  }
  manifest.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { root: rootResolved, manifest, digest: DIGEST_PREFIX + hashCanonical(manifest) }
}

// 在给定根目录内安全拼接回执相对路径，拒绝越界。
export function resolveInside(root, relativePath) {
  const rootResolved = resolve(root)
  const target = resolve(rootResolved, relativePath)
  const rel = relative(rootResolved, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new ProofCheckError('PATH_ESCAPE', `产物路径越界：${relativePath}`)
  }
  return target
}

export async function pathExists(filePath) {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

// 公开包卫生扫描：
// - 任何位置都不允许 .map 映射文件（映射只准留在 private）；
// - 脚本文件不得含 sourceMappingURL 私有调试指向。
export async function scanPublicHygiene(publicRoot) {
  const rootResolved = resolve(publicRoot)
  const files = await listRegularFiles(rootResolved)
  const mapFiles = []
  const debugReferences = []
  for (const absolute of files) {
    const path = posixRelative(rootResolved, absolute)
    if (path.endsWith('.map')) {
      mapFiles.push(path)
      continue
    }
    const ext = path.slice(path.lastIndexOf('.'))
    if (SCRIPT_EXTENSIONS.has(ext)) {
      const contents = await readFile(absolute, 'utf8')
      const match = contents.match(DEBUG_DIRECTIVE_PATTERN)
      if (match) {
        debugReferences.push({ path, directive: match[0].trim() })
      }
    }
  }
  return { clean: mapFiles.length === 0 && debugReferences.length === 0, mapFiles, debugReferences }
}

// 签发侧对“将要进入 public 的脚本清单”做同一规则的调试指向检查。
// paths 为相对构建源根的 POSIX 路径。
export async function scanScriptDebugReferences(sourceRoot, paths) {
  const violations = []
  for (const path of [...paths].sort()) {
    if (!path.endsWith('.js')) continue
    const absolute = resolve(sourceRoot, path)
    const contents = await readFile(absolute, 'utf8')
    const match = contents.match(DEBUG_DIRECTIVE_PATTERN)
    if (match) violations.push({ path, directive: match[0].trim() })
  }
  return violations
}

export async function loadReceipt(receiptPath) {
  const receiptResolved = resolve(receiptPath)
  const receipt = await readJsonFile(receiptResolved)
  if (!receipt || typeof receipt !== 'object') {
    throw new ProofCheckError('RECEIPT_SHAPE_INVALID', '签发回执内容不是对象')
  }
  if (typeof receipt.edition !== 'string' || !EDITION_PATTERN.test(receipt.edition)) {
    throw new ProofCheckError('RECEIPT_EDITION_INVALID', '签发回执缺少有效印次编号 edition')
  }
  if (!Array.isArray(receipt.deployed)) {
    throw new ProofCheckError('RECEIPT_SHAPE_INVALID', '签发回执缺少 deployed 公开产物清单')
  }
  if (!Array.isArray(receipt.maps)) {
    throw new ProofCheckError('RECEIPT_SHAPE_INVALID', '签发回执缺少 maps 内部映射清单')
  }
  const receiptSha256 = await sha256File(receiptResolved)
  return { receipt, receiptPath: receiptResolved, receiptSha256 }
}

function compareManifest(entries, actualManifest, { root, label }) {
  const actualByPath = new Map(actualManifest.map((entry) => [entry.path, entry]))
  const expectedPaths = new Set()
  const missing = []
  const mismatched = []
  for (const expected of entries) {
    expectedPaths.add(expected.path)
    const actual = actualByPath.get(expected.path)
    if (!actual) {
      missing.push({ path: expected.path, label })
      continue
    }
    if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes) {
      mismatched.push({
        path: expected.path,
        label,
        expectedSha256: expected.sha256,
        actualSha256: actual.sha256,
        expectedBytes: expected.bytes,
        actualBytes: actual.bytes,
      })
    }
  }
  const extra = actualManifest.filter((entry) => !expectedPaths.has(entry.path)).map((entry) => entry.path)
  return { missing, mismatched, extra }
}

// 核对回执声明的全部公开产物与内部映射的摘要（及字节数）。
export async function verifyReceiptArtifacts({ publicRoot, privateDir, receipt }) {
  const publicManifest = await buildDirectoryManifest(publicRoot)
  const publicChecks = compareManifest(receipt.deployed, publicManifest.manifest, {
    root: publicRoot,
    label: 'public',
  })

  let mapManifest = null
  const mapChecks = { missing: [], mismatched: [], extra: [] }
  let mapScanError = null
  if (privateDir) {
    try {
      mapManifest = await buildDirectoryManifest(privateDir)
      // private 目录里还有 receipt.json / admission，只把 .map 纳入映射集合核对。
      const mapActual = mapManifest.manifest.filter((entry) => entry.path.endsWith('.map'))
      const mapExpected = receipt.maps.map((entry) => ({
        path: entry.path,
        bytes: Number(entry.bytes),
        sha256: entry.sha256,
      }))
      const compared = compareManifest(mapExpected, mapActual, { root: privateDir, label: 'private-map' })
      mapChecks.missing = compared.missing
      mapChecks.mismatched = compared.mismatched
      // 额外映射：磁盘上存在、回执 maps 未登记的 .map（来源不明映射的重要信号）。
      const declaredMapPaths = new Set(mapExpected.map((entry) => entry.path))
      mapChecks.extra = mapActual.map((entry) => entry.path).filter((path) => !declaredMapPaths.has(path))
    } catch (error) {
      mapScanError = error
    }
  }

  return {
    publicManifest,
    publicChecks,
    privateManifest: mapManifest,
    mapChecks,
    mapScanError,
    publicHashesMatch: publicChecks.missing.length === 0 && publicChecks.mismatched.length === 0,
    mapsHavehesMatch:
      !mapScanError && mapChecks.missing.length === 0 && mapChecks.mismatched.length === 0,
  }
}

// 尝试解析每份回执映射，确认它确实是可用的 source map。
export async function parseReceiptMaps({ privateDir, receipt }) {
  const results = []
  for (const mapEntry of receipt.maps) {
    const mapPath = resolveInside(privateDir, mapEntry.path)
    try {
      const text = await readFile(mapPath, 'utf8')
      const parsed = JSON.parse(text)
      const sourceMap = new SourceMap(parsed)
      results.push({ path: mapEntry.path, parseable: true, sources: Array.isArray(parsed.sources) ? parsed.sources.length : 0, sourceMap })
    } catch (error) {
      results.push({ path: mapEntry.path, parseable: false, error: error.message })
    }
  }
  return results
}

// 维修侧私有映射来源准入。
// state:
//   absent   —— 没有准入记录（默认），来源待查
//   pending  —— 有记录但状态不是 admitted，或未覆盖全部回执映射
//   verified —— 准入记录封印有效、印次一致、逐份映射摘要与回执/磁盘一致
//   rejected —— 准入记录伪造/印次不符/摘要不符（fail closed）
export async function evaluateMappingAdmission({ admissionPath, receipt, mapChecks }) {
  const base = {
    path: admissionPath || null,
    state: 'absent',
    status: null,
    admittedBy: null,
    admittedAt: null,
    origin: null,
    reasons: [],
    maps: receipt.maps.map((entry) => ({ path: entry.path, admitted: false })),
  }
  if (!admissionPath || !(await pathExists(admissionPath))) {
    base.state = 'pending'
    base.reasons.push('未找到私有映射来源准入记录，映射来源仍待维修侧核查；公开包验包通过不构成定位授权')
    return base
  }

  let admission
  try {
    admission = await readJsonFile(admissionPath)
    verifySealedRecord(admission)
  } catch (error) {
    base.state = 'rejected'
    base.reasons.push(`准入记录不可信：${error.message}`)
    return base
  }

  base.status = admission.status ?? null
  base.admittedBy = admission.admittedBy ?? null
  base.admittedAt = admission.admittedAt ?? null
  base.origin = admission.origin ?? null

  if (admission.kind !== ADMISSION_SCHEMA || admission.schema !== ADMISSION_SCHEMA) {
    base.state = 'rejected'
    base.reasons.push('准入记录类型/ schema 标识不符')
  }
  if (admission.edition !== receipt.edition) {
    base.state = 'rejected'
    base.reasons.push(`准入记录印次 ${admission.edition ?? '(空)'} 与回执印次 ${receipt.edition} 不一致`)
  }
  if (admission.status !== 'admitted') {
    base.state = 'pending'
    base.reasons.push(`准入记录状态为 ${admission.status ?? '(空)'}，尚未正式准入`)
  }

  const admittedByPath = new Map(
    Array.isArray(admission.maps) ? admission.maps.map((entry) => [entry.path, entry]) : [],
  )
  const mismatchByPath = new Map(mapChecks.mismatched.map((item) => [item.path, item]))
  const missingPaths = new Set(mapChecks.missing.map((item) => item.path))

  // 准入声明与回执/磁盘/印次出现硬性矛盾时一律拒绝（fail closed），
  // 不能把“伪造/错配的准入”降级成“来源待查”。
  const rejectAdmission = (reason) => {
    base.state = 'rejected'
    base.reasons.push(reason)
  }

  let covered = 0
  for (const mapEntry of receipt.maps) {
    const attested = admittedByPath.get(mapEntry.path)
    const diskMismatch = mismatchByPath.get(mapEntry.path)
    if (attested && attested.sha256 === mapEntry.sha256) {
      if (missingPaths.has(mapEntry.path) || diskMismatch) {
        rejectAdmission(`准入映射 ${mapEntry.path} 与磁盘实际文件摘要不符`)
      } else {
        base.maps.find((item) => item.path === mapEntry.path).admitted = true
        covered += 1
      }
    } else if (attested) {
      rejectAdmission(`准入记录中的 ${mapEntry.path} 摘要与签发回执不一致`)
    }
  }
  for (const extra of Array.isArray(admission.maps) ? admission.maps : []) {
    if (!receipt.maps.some((entry) => entry.path === extra.path)) {
      rejectAdmission(`准入记录包含同次回执之外的映射 ${extra.path}`)
    }
  }

  if (base.state !== 'rejected' && base.status === 'admitted') {
    if (covered === receipt.maps.length && base.reasons.length === 0) {
      base.state = 'verified'
    } else {
      base.state = 'pending'
      if (covered < receipt.maps.length) {
        base.reasons.push(`仅 ${covered}/${receipt.maps.length} 份回执映射通过来源准入`)
      }
    }
  }
  return base
}

// 汇总一次离线验包。CLI 负责路径解析与输出；本函数只做核对与判定。
export async function runVerification({
  packageArgument,
  packageRoot,
  publicRoot,
  privateDir,
  receiptInfo,
  expectedEdition = null,
  admissionPath = null,
}) {
  const { receipt, receiptPath, receiptSha256 } = receiptInfo
  const checkedAt = new Date().toISOString()
  const messages = []
  const editionMismatch = expectedEdition && expectedEdition !== receipt.edition

  const hygiene = await scanPublicHygiene(publicRoot)
  const artifacts = await verifyReceiptArtifacts({ publicRoot, privateDir, receipt })

  const publicDigestFromReceipt = receiptPackageDigest(receipt)
  const actualDigest = artifacts.publicManifest.digest
  const digestMatches = actualDigest === publicDigestFromReceipt

  const publicVerified =
    !editionMismatch &&
    artifacts.publicHashesMatch &&
    digestMatches &&
    hygiene.clean

  const mapParse = privateDir ? await parseReceiptMaps({ privateDir, receipt }) : []
  const mapsParseable = mapParse.every((item) => item.parseable)

  const admission = await evaluateMappingAdmission({
    admissionPath,
    receipt,
    mapChecks: artifacts.mapChecks,
  })

  const mappingIntegrityOk =
    Boolean(privateDir) && artifacts.mapsHavehesMatch && mapsParseable && !artifacts.mapScanError

  const locationAuthorized = mappingIntegrityOk && admission.state === 'verified'

  let verdict
  if (editionMismatch) {
    verdict = 'EDITION_MISMATCH'
    messages.push(`指定印次 ${expectedEdition} 与回执印次 ${receipt.edition} 不一致`)
  } else if (!hygiene.clean) {
    verdict = 'PUBLIC_HYGIENE_FAILED'
    if (hygiene.mapFiles.length) messages.push(`公开包包含映射文件：${hygiene.mapFiles.join(', ')}`)
    if (hygiene.debugReferences.length) {
      messages.push(`公开脚本包含私有调试指向：${hygiene.debugReferences.map((r) => r.path).join(', ')}`)
    }
  } else if (!artifacts.publicHashesMatch || !digestMatches) {
    verdict = 'PUBLIC_MISMATCH'
    for (const item of artifacts.publicChecks.mismatched) {
      messages.push(`公开产物摘要不符：${item.path}（回执 ${item.expectedSha256.slice(0, 12)}… / 实际 ${item.actualSha256.slice(0, 12)}…）`)
    }
    for (const item of artifacts.publicChecks.missing) messages.push(`公开包缺少回执产物：${item.path}`)
    for (const path of artifacts.publicChecks.extra) messages.push(`公开包存在回执未登记产物：${path}`)
  } else if (!mappingIntegrityOk) {
    verdict = 'MAPPING_INTEGRITY_FAILED'
    for (const item of artifacts.mapChecks.mismatched) messages.push(`内部映射摘要不符：${item.path}`)
    for (const item of artifacts.mapChecks.missing) messages.push(`缺少回执内部映射：${item.path}`)
    for (const item of mapParse.filter((item) => !item.parseable)) messages.push(`内部映射无法解析：${item.path}（${item.error}）`)
    if (artifacts.mapScanError) messages.push(`私有目录无法读取：${artifacts.mapScanError.message}`)
  } else if (admission.state === 'rejected') {
    verdict = 'MAPPING_ADMISSION_REJECTED'
    messages.push(...admission.reasons)
  } else if (admission.state === 'verified') {
    verdict = 'VERIFIED_AND_LOCATABLE'
    messages.push('公开包与同次回执全部核对通过，私有映射来源准入完成，可使用指定脚本按签发回执定位')
  } else {
    verdict = 'PUBLIC_VERIFIED_MAPPING_PENDING'
    messages.push('公开包核对通过；私有映射来源准入仍待补证，本结果不授权定位')
    messages.push(...admission.reasons)
  }

  if (publicVerified && verdict !== 'VERIFIED_AND_LOCATABLE') {
    messages.unshift('公开包核对通过：全部公开产物与签发回执摘要一致，且无映射文件/私有调试引用')
  }

  return {
    tool: 'verify-proof',
    schema: REPORT_SCHEMA,
    checkedAt,
    edition: receipt.edition,
    expectedEdition: expectedEdition || null,
    package: {
      argument: packageArgument,
      mode: privateDir ? 'release' : 'public',
      root: packageRoot,
      publicRoot: resolve(publicRoot),
      privateDir: privateDir ? resolve(privateDir) : null,
    },
    receipt: {
      path: receiptPath,
      sha256: receiptSha256,
      edition: receipt.edition,
      deployedCount: receipt.deployed.length,
      mapCount: receipt.maps.length,
    },
    packageDigest: publicDigestFromReceipt,
    actualPackageDigest: actualDigest,
    digestMatches,
    public: {
      verified: publicVerified,
      fileCount: artifacts.publicManifest.manifest.length,
      receiptCount: receipt.deployed.length,
      missing: artifacts.publicChecks.missing,
      mismatched: artifacts.publicChecks.mismatched,
      extra: artifacts.publicChecks.extra,
      hygiene,
    },
    mapping: {
      integrityOk: mappingIntegrityOk,
      checked: Boolean(privateDir),
      fileCount: receipt.maps.length,
      hashMatch: artifacts.mapsHavehesMatch,
      parseable: mapsParseable,
      missing: artifacts.mapChecks.missing,
      mismatched: artifacts.mapChecks.mismatched,
      extraMaps: artifacts.mapChecks.extra,
      parseFailures: mapParse.filter((item) => !item.parseable),
      admission,
      locatable: locationAuthorized,
    },
    verdict,
    publicVerified,
    locationAuthorized,
    messages,
  }
}

export function verifyExitCode(report, { requireMappingAdmission = false } = {}) {
  if (!report.publicVerified) return 2
  if (report.verdict === 'MAPPING_INTEGRITY_FAILED' || report.verdict === 'MAPPING_ADMISSION_REJECTED') return 4
  if (requireMappingAdmission && !report.locationAuthorized) return 3
  return 0
}

// 极简命名参数解析：--key value / --flag，位置参数进 _。
export function parseNamedArgs(argv) {
  const options = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        options[key] = true
      } else {
        options[key] = next
        i += 1
      }
    } else {
      options._.push(token)
    }
  }
  return options
}
