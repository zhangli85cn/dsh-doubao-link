#!/usr/bin/env node
/**
 * 发布闸门：只读检查，不改任何文件。
 *
 *   node scripts/publish-check.mjs
 *
 * 逐项核对「能被 dsh plugin add 安装、能被 awesome-dsh-plugin 收录」所需的条件，
 * 以及「本机路径 / 交接笔记不会进公开产物」这条红线。
 * 全通过时打印 READY，退出码 0；否则打印具体项并退出 1。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const passed = []

function check(label, fn) {
  try {
    fn()
    passed.push(label)
  } catch (error) {
    problems.push(`${label} —— ${error.message}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const read = (p) => readFileSync(join(root, p), 'utf8')
const json = (p) => JSON.parse(read(p))

const pkg = json('package.json')

function packedFiles() {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' })
  return JSON.parse(out)[0]
}

// 1. 包身份
check('package.json.name', () => {
  assert(typeof pkg.name === 'string' && pkg.name.length > 0, '缺失 name')
})
check('package.json.version', () => {
  assert(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version ?? ''), `不是合法版本号：${pkg.version}`)
})
check('package.json 不含 private', () => {
  assert(pkg.private !== true, 'private: true 会让市场索引跳过这个包')
})
check('package.json.description', () => {
  assert(typeof pkg.description === 'string' && pkg.description.length > 20, '描述过短')
})
check('license 声明 + LICENSE 文件', () => {
  assert(pkg.license === 'MIT', `license 声明为 ${pkg.license}`)
  assert(existsSync(join(root, 'LICENSE')), '缺少 LICENSE 文件')
  assert(/MIT License/i.test(read('LICENSE')), 'LICENSE 内容不像 MIT')
})
check('repository / homepage / bugs', () => {
  const url = pkg.repository?.url ?? ''
  const match = url.match(/github\.com\/([^/]+)\/([^/.]+)/)
  assert(match, `repository 不是 GitHub 地址：${url}`)
  assert(pkg.homepage?.includes(match[1]), 'homepage 与 repository 不同源')
  assert(pkg.bugs?.url?.includes(match[1]), 'bugs 与 repository 不同源')
})
check('keywords 含 dsh-plugin', () => {
  assert((pkg.keywords ?? []).includes('dsh-plugin'), '缺少 dsh-plugin 关键字')
})
check('engines.node / engines.dsh', () => {
  assert(pkg.engines?.node, '缺少 engines.node')
  assert(/0\.2\.2/.test(pkg.engines?.dsh ?? ''), 'engines.dsh 未锁定当前内核线')
})

// 2. 可安装性：dsh.bundle + patch
check('dsh.bundle.patch 存在且可用', () => {
  const patch = pkg.dsh?.bundle?.patch
  assert(patch, '缺少 dsh.bundle.patch，无法 dsh plugin add')
  const file = join(root, patch)
  assert(existsSync(file), `patch 文件不存在：${patch}`)
  const text = readFileSync(file, 'utf8')
  assert(text.includes('insert:'), 'patch 里没有 insert')
  assert(text.includes(pkg.name), 'patch 里没有本包 id/name')
})
check('dsh.client 声明', () => {
  const client = pkg.dsh?.client
  if (!client) return // 无前端也能装，跳过
  assert(client.platform === 'web', 'client.platform 不是 web')
  assert(existsSync(join(root, 'client/client.js')), '声明了前端但缺少 client/client.js')
})
check('main 入口存在', () => {
  assert(existsSync(join(root, pkg.main ?? '')), `main 指向不存在的文件：${pkg.main}`)
})

// 3. 市场材料
check('README.md / README.en.md / CHANGELOG.md', () => {
  for (const f of ['README.md', 'README.en.md', 'CHANGELOG.md']) {
    assert(existsSync(join(root, f)), `缺少 ${f}`)
  }
  assert(read('README.en.md').length > 500, 'README.en.md 内容过少')
})
check('screenshots.json 与图片', () => {
  const list = json('screenshots.json')
  assert(Array.isArray(list) && list.length >= 1, '应为非空数组')
  for (const rel of list) {
    const file = join(root, rel)
    assert(existsSync(file), `截图不存在：${rel}`)
    assert(/\.(png|jpg|jpeg|webp)$/i.test(rel), `不是位图：${rel}`)
    const size = statSync(file).size
    assert(size > 1000 && size < 3 * 1024 * 1024, `截图体积异常：${rel} ${size}B`)
    assert(rel.startsWith('docs/assets/'), `截图应放在 docs/assets/：${rel}`)
  }
  const readme = read('README.md') + read('README.en.md')
  for (const rel of list) assert(readme.includes(rel), `README 未引用 ${rel}`)
})
check('市场图标（PNG 180×180，≤32 KiB）', () => {
  const rel = 'docs/assets/icon-180.png'
  const file = join(root, rel)
  assert(existsSync(file), `缺少 ${rel}（市场卡片只收位图）`)
  const size = statSync(file).size
  assert(size <= 32 * 1024, `图标 ${size}B 超过 32 KiB`)
  const buf = readFileSync(file)
  assert(buf.subarray(1, 4).toString() === 'PNG', '不是 PNG')
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  assert(width === 180 && height === 180, `尺寸 ${width}×${height}，应为 180×180`)
})
check('市场投稿文件', () => {
  const rel = 'market/zhangli85cn__dsh-doubao-link.yml'
  assert(existsSync(join(root, rel)), `缺少 ${rel}`)
  const text = read(rel)
  for (const key of ['url:', 'name:', 'category:', 'description:', 'en:', 'zh:']) {
    assert(text.includes(key), `投稿文件缺少 ${key}`)
  }
  assert(text.includes('category: model'), '分类应为 model')
})

// 4. 发布物边界
check('files 白名单不含交接笔记', () => {
  const files = pkg.files ?? []
  assert(files.length > 0, '缺少 files 白名单')
  const forbidden = ['HANDOFF.md', 'docs/SESSION', 'docs/LESSONS.md', 'docs/STATUS.md', 'docs/ROADMAP.md', '.backup']
  for (const f of forbidden) {
    assert(!files.some((entry) => entry.startsWith(f)), `files 不应包含 ${f}`)
  }
})
check('npm pack 产物', () => {
  const info = packedFiles()
  const names = info.files.map((f) => f.path)
  const forbidden = ['HANDOFF.md', 'docs/SESSION-', 'docs/LESSONS.md', 'docs/STATUS.md', 'docs/ROADMAP.md', '.backup/', 'test/', 'node_modules/']
  for (const f of forbidden) assert(!names.some((n) => n.startsWith(f)), `打包产物含 ${f}`)
  for (const must of ['src/index.js', 'cordis.patch.yml', 'README.md', 'README.en.md', 'LICENSE', 'screenshots.json']) {
    assert(names.includes(must), `打包产物缺 ${must}`)
  }
  for (const shot of json('screenshots.json')) assert(names.includes(shot), `打包产物缺截图 ${shot}`)
  assert(info.size < 6 * 1024 * 1024, `包体积 ${info.size}B 偏大`)
})

// 5. 本机信息不漏进公开文本
check('公开文本不含本机绝对路径 / 运维命令', () => {
  const packed = packedFiles().files.map((f) => f.path)
  const patterns = [
    [/\/home\/lee\b/, '/home/lee'],
    [/\/Users\/[A-Za-z0-9._-]+\//, '/Users/<name>'],
    [/C:\\\\Users/i, 'C:\\Users'],
    [/launcher\.sh/, 'launcher.sh'],
    [/192\.168\.\d+\.\d+/, '局域网 IP'],
  ]
  const textExt = /\.(md|json|js|mjs|cjs|yml|yaml|svg|txt)$/i
  for (const rel of packed) {
    if (!textExt.test(rel)) continue
    const text = read(rel)
    for (const [re, label] of patterns) {
      if (re.test(text)) {
        const line = text.split('\n').findIndex((l) => re.test(l)) + 1
        throw new Error(`${rel}:${line} 含有 ${label}`)
      }
    }
  }
})

// 6. 测试脚本
check('npm test 脚本', () => {
  assert((pkg.scripts?.test ?? '').includes('node --test'), '缺少 node --test 脚本')
})

const total = passed.length + problems.length
console.log(`\ndsh-doubao-link 发布闸门 —— ${total} 项检查\n`)
for (const label of passed) console.log(`  ✓ ${label}`)
for (const label of problems) console.log(`  ✗ ${label}`)
console.log('')

if (problems.length > 0) {
  console.log(`NOT READY —— ${problems.length} 项未通过\n`)
  process.exit(1)
}
console.log('READY —— 可以 npm pack 出包，也可以提交市场条目了\n')
