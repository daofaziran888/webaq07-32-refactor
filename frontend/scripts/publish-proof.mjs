import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import {
  DEBUG_DIRECTIVE_PATTERN,
  EDITION_PATTERN,
  listRegularFiles,
  sha256,
} from './proof-core.mjs'

// 用法保持不变：npm run publish-proof -- <印次编号> [交付根目录]
const [edition, candidate] = process.argv.slice(2)
if (!edition || !EDITION_PATTERN.test(edition)) {
  throw new Error('用法：npm run publish-proof -- <印次编号> [交付根目录]')
}
const source = resolve('dist')
const destination = resolve(candidate || 'proof-releases', edition)
if (relative(source, destination) === '' || !relative(source, destination).startsWith('..')) {
  throw new Error('交付目录必须在构建目录之外')
}

// 签发与离线验包共用同一套文件枚举 / 印次 / 调试指向规则（proof-core）。
const items = await listRegularFiles(source)
const front = items.filter(path => !path.endsWith('.map'))
const maps = items.filter(path => path.endsWith('.map'))
if (!front.some(path => relative(source, path) === 'index.html')) throw new Error('构建缺少入口 index.html')
if (!maps.length) throw new Error('构建缺少内部调试资料，先用 INTERNAL_DEBUG=1 npm run build')
for (const path of front.filter(path => path.endsWith('.js'))) {
  const contents = await readFile(path, 'utf8')
  if (DEBUG_DIRECTIVE_PATTERN.test(contents)) {
    throw new Error(`公开脚本包含调试指向 ${basename(path)}`)
  }
}
const deployed = []
const privateMaps = []
await mkdir(dirname(destination), { recursive: true })
await mkdir(destination)
for (const [paths, directory, manifest] of [[front, 'public', deployed], [maps, 'private', privateMaps]]) {
  await mkdir(join(destination, directory))
  for (const path of paths) {
    const name = relative(source, path).split('\\').join('/')
    const target = join(destination, directory, name)
    await mkdir(dirname(target), { recursive: true })
    await cp(path, target, { errorOnExist: true, force: false })
    const data = await readFile(target)
    manifest.push({ path: name, bytes: (await lstat(target)).size, sha256: sha256(data) })
  }
}
await writeFile(join(destination, 'private', 'receipt.json'), JSON.stringify({ edition, deployed, maps: privateMaps }, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify({ edition, publicFiles: deployed.length, privateMaps: privateMaps.length, publicDirectory: join(destination, 'public') }))
