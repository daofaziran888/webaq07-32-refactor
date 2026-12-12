// @ts-nocheck
// 印次核对内核 proof-core 的单元测试：签发与离线验包共用的规则在这里被固定下来。
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SourceMap } from 'node:module'
import {
  ADMISSION_SCHEMA,
  DEBUG_DIRECTIVE_PATTERN,
  EDITION_PATTERN,
  ProofCheckError,
  buildDirectoryManifest,
  loadReceipt,
  parseNamedArgs,
  receiptPackageDigest,
  runVerification,
  scanPublicHygiene,
  sealPayload,
  sha256,
  verifyExitCode,
  verifySealedRecord,
} from '../../scripts/proof-core.mjs'

const VALID_MAP = JSON.stringify({
  version: 3,
  sources: ['../src/example.ts'],
  names: ['answer'],
  mappings: 'AAAA,SAASA',
  sourcesContent: ['export const answer = 42\n'],
})

async function writeRelease(root, { tamperScript = false, publicMap = false, directive = false } = {}) {
  const publicRoot = join(root, 'public')
  const privateRoot = join(root, 'private')
  await mkdir(join(publicRoot, 'assets'), { recursive: true })
  await mkdir(join(privateRoot, 'assets'), { recursive: true })

  const indexHtml = '<!doctype html><html lang="zh-CN"><head><title>虚构学校印次</title></head><body><div id="app"></div></body></html>\n'
  let appJs = 'const answer = 42;\nconsole.log(answer);\n'
  if (directive) appJs += '//# sourceMappingURL=app.js.map\n'
  await writeFile(join(publicRoot, 'index.html'), indexHtml)
  await writeFile(join(publicRoot, 'assets', 'app.js'), appJs)
  await writeFile(join(privateRoot, 'assets', 'app.js.map'), VALID_MAP)
  if (publicMap) await writeFile(join(publicRoot, 'assets', 'app.js.map'), VALID_MAP)
  if (tamperScript) await writeFile(join(publicRoot, 'assets', 'app.js'), appJs + '// tampered\n')

  const indexBytes = Buffer.byteLength(indexHtml)
  const appBytes = Buffer.byteLength(appJs)
  const mapBytes = Buffer.byteLength(VALID_MAP)
  const receipt = {
    edition: 'TEST-SCHOOL-01',
    deployed: [
      { path: 'assets/app.js', bytes: appBytes, sha256: sha256(Buffer.from(appJs)) },
      { path: 'index.html', bytes: indexBytes, sha256: sha256(Buffer.from(indexHtml)) },
    ],
    maps: [
      { path: 'assets/app.js.map', bytes: mapBytes, sha256: sha256(Buffer.from(VALID_MAP)) },
    ],
  }
  await writeFile(join(privateRoot, 'receipt.json'), JSON.stringify(receipt, null, 2))
  return { publicRoot, privateRoot, receiptPath: join(privateRoot, 'receipt.json'), receipt }
}

async function makeAdmission(privateRoot, receipt, { seal = true, badHash = false, edition = receipt.edition, status = 'admitted' } = {}) {
  const admission = {
    kind: ADMISSION_SCHEMA,
    schema: ADMISSION_SCHEMA,
    edition,
    status,
    admittedBy: '维修组·测试',
    admittedAt: '2026-12-12T00:00:00.000Z',
    origin: '单元测试：找回的原映射与回执一致',
    maps: receipt.maps.map((entry) => ({
      path: entry.path,
      bytes: entry.bytes,
      sha256: badHash ? '0'.repeat(64) : entry.sha256,
    })),
    note: '维修侧准入',
  }
  if (seal) admission.seal = sealPayload(admission)
  const path = join(privateRoot, 'mapping-admission.json')
  await writeFile(path, JSON.stringify(admission, null, 2))
  return path
}

describe('proof-core 印次与参数约定', () => {
  it('印次编号规则与 publish-proof 原有正则一致', () => {
    expect(EDITION_PATTERN.test('YUNSHAN-MATH-2026-A')).toBe(true)
    expect(EDITION_PATTERN.test('ED01_b')).toBe(true)
    expect(EDITION_PATTERN.test('-leading')).toBe(false)
    expect(EDITION_PATTERN.test('bad edition')).toBe(false)
    expect(EDITION_PATTERN.test('a'.repeat(65))).toBe(false)
  })

  it('parseNamedArgs 支持 --key value 与布尔开关和位置参数', () => {
    const args = parseNamedArgs(['/pkg', '--edition', 'ED-1', '--json', '--require-mapping-admission'])
    expect(args._).toEqual(['/pkg'])
    expect(args.edition).toBe('ED-1')
    expect(args.json).toBe(true)
    expect(args['require-mapping-admission']).toBe(true)
  })

  it('调试指向正则覆盖 //# 与 /*# 两种私有映射引用', () => {
    expect(DEBUG_DIRECTIVE_PATTERN.test('var x=1;\n//# sourceMappingURL=app.js.map')).toBe(true)
    expect(DEBUG_DIRECTIVE_PATTERN.test('/*# sourceMappingURL=app.js.map */')).toBe(true)
    expect(DEBUG_DIRECTIVE_PATTERN.test('console.log("sourceMappingURL is just text")')).toBe(false)
  })
})

describe('proof-core 摘要与封印', () => {
  let root
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'proof-core-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('回执包摘要与磁盘清单摘要一致且稳定', async () => {
    const fixture = await writeRelease(root)
    const manifest = await buildDirectoryManifest(fixture.publicRoot)
    expect(receiptPackageDigest(fixture.receipt)).toBe(manifest.digest)
    expect(receiptPackageDigest(fixture.receipt)).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('交接条封印可验证，篡改内容后抛 SLIP_SEAL_INVALID', () => {
    const slip = { kind: 'proof-verification-credential', edition: 'E1', digest: 'x', seal: null }
    slip.seal = sealPayload(slip)
    expect(() => verifySealedRecord(slip)).not.toThrow()
    const tampered = { ...slip, edition: 'E2' }
    expect(() => verifySealedRecord(tampered)).toThrowError(ProofCheckError)
    try {
      verifySealedRecord(tampered)
    } catch (error) {
      expect(error.code).toBe('SLIP_SEAL_INVALID')
    }
  })
})

describe('proof-core 公开卫生扫描', () => {
  let root
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('干净公开包：无映射文件、无调试引用', async () => {
    root = await mkdtemp(join(tmpdir(), 'proof-hygiene-'))
    const fixture = await writeRelease(root)
    const hygiene = await scanPublicHygiene(fixture.publicRoot)
    expect(hygiene.clean).toBe(true)
    expect(hygiene.mapFiles).toEqual([])
    expect(hygiene.debugReferences).toEqual([])
  })

  it('公开包含 .map 即判不洁', async () => {
    root = await mkdtemp(join(tmpdir(), 'proof-hygiene-'))
    const fixture = await writeRelease(root, { publicMap: true })
    const hygiene = await scanPublicHygiene(fixture.publicRoot)
    expect(hygiene.clean).toBe(false)
    expect(hygiene.mapFiles).toContain('assets/app.js.map')
  })

  it('公开脚本含 sourceMappingURL 即记录私有调试引用', async () => {
    root = await mkdtemp(join(tmpdir(), 'proof-hygiene-'))
    const fixture = await writeRelease(root, { directive: true })
    const hygiene = await scanPublicHygiene(fixture.publicRoot)
    expect(hygiene.clean).toBe(false)
    expect(hygiene.debugReferences[0].path).toBe('assets/app.js')
  })
})

describe('proof-core runVerification 判定与准入闸门', () => {
  let root
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  async function verify(options = {}) {
    root = await mkdtemp(join(tmpdir(), 'proof-verify-'))
    const fixture = await writeRelease(root, options)
    const receiptInfo = await loadReceipt(fixture.receiptPath)
    const admissionPath = options.admission ? await makeAdmission(fixture.privateRoot, fixture.receipt, options.admission) : join(fixture.privateRoot, 'mapping-admission.json')
    const report = await runVerification({
      packageArgument: root,
      packageRoot: root,
      publicRoot: fixture.publicRoot,
      privateDir: fixture.privateRoot,
      receiptInfo,
      expectedEdition: options.expectedEdition ?? null,
      admissionPath,
    })
    return { report, fixture }
  }

  it('原包通过回执核对但映射来源未准入：PENDING 且不可定位，闸门退出码 3', async () => {
    const { report } = await verify()
    expect(report.publicVerified).toBe(true)
    expect(report.verdict).toBe('PUBLIC_VERIFIED_MAPPING_PENDING')
    expect(report.mapping.integrityOk).toBe(true)
    expect(report.mapping.admission.state).toBe('pending')
    expect(report.locationAuthorized).toBe(false)
    expect(verifyExitCode(report)).toBe(0)
    expect(verifyExitCode(report, { requireMappingAdmission: true })).toBe(3)
  })

  it('准入记录核实后：VERIFIED_AND_LOCATABLE，闸门退出码 0', async () => {
    const { report } = await verify({ admission: {} })
    expect(report.verdict).toBe('VERIFIED_AND_LOCATABLE')
    expect(report.mapping.admission.state).toBe('verified')
    expect(report.locationAuthorized).toBe(true)
    expect(verifyExitCode(report, { requireMappingAdmission: true })).toBe(0)
  })

  it('公开脚本被改动：PUBLIC_MISMATCH 且退出码 2', async () => {
    const { report } = await verify({ tamperScript: true })
    expect(report.publicVerified).toBe(false)
    expect(report.verdict).toBe('PUBLIC_MISMATCH')
    expect(report.public.mismatched.some((item) => item.path === 'assets/app.js')).toBe(true)
    expect(verifyExitCode(report)).toBe(2)
  })

  it('公开包混入映射文件：PUBLIC_HYGIENE_FAILED 且退出码 2', async () => {
    const { report } = await verify({ publicMap: true })
    expect(report.verdict).toBe('PUBLIC_HYGIENE_FAILED')
    expect(report.public.hygiene.mapFiles).toContain('assets/app.js.map')
    expect(verifyExitCode(report)).toBe(2)
  })

  it('准入记录摘要伪造：REJECTED 且退出码 4（fail closed）', async () => {
    const { report } = await verify({ admission: { badHash: true } })
    expect(report.publicVerified).toBe(true)
    expect(report.verdict).toBe('MAPPING_ADMISSION_REJECTED')
    expect(report.locationAuthorized).toBe(false)
    expect(verifyExitCode(report)).toBe(4)
  })

  it('准入记录封印无效：REJECTED', async () => {
    const { report } = await verify({ admission: { seal: false } })
    expect(report.mapping.admission.state).toBe('rejected')
    expect(report.verdict).toBe('MAPPING_ADMISSION_REJECTED')
  })

  it('要求印次与回执不一致：EDITION_MISMATCH 且公开核对不通过', async () => {
    const { report } = await verify({ expectedEdition: 'OTHER-EDITION' })
    expect(report.verdict).toBe('EDITION_MISMATCH')
    expect(report.publicVerified).toBe(false)
    expect(verifyExitCode(report)).toBe(2)
  })

  it('最小映射可被 SourceMap 解析（验包的映射解析检查有效）', () => {
    const sm = new SourceMap(JSON.parse(VALID_MAP))
    expect(sm).toBeTruthy()
  })
})
