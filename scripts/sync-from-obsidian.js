#!/usr/bin/env node
/**
 * 把 Obsidian 里的文章同步到 Tailwind Nextjs Starter Blog
 * 用法：
 *   node scripts/sync-from-obsidian.js [Obsidian文章目录] [--push]
 * 环境变量：
 *   OBSIDIAN_POSTS_DIR  文章目录，默认 C:/Users/Annai/Desktop/测试/博客文章
 *   OBSIDIAN_VAULT_DIR  Obsidian 库根目录（用于找 ![[图片]]），默认文章目录的上级
 *
 * 规则：
 *  - 只同步 frontmatter 里 draft 不为 true 的文章；draft: true 视为草稿，不发布
 *  - ![[图片.png]] / ![](相对路径.png) 自动复制到 public/static/images
 *  - [[另一篇文章]] 自动转成指向 /blog/... 的站内链接
 *  - 代码块内的内容不会被改写
 */
'use strict'

const fs = require('fs')
const path = require('path')
const matter = require('gray-matter')

const BLOG_DIR = path.resolve(__dirname, '..')
const DEFAULT_POSTS = 'C:/Users/Annai/Desktop/测试/博客文章'
const args = process.argv.slice(2)
const pushFlag = args.includes('--push')
const dirArg = args.find(a => !a.startsWith('--'))
const POSTS_DIR = path.resolve(process.env.OBSIDIAN_POSTS_DIR || dirArg || DEFAULT_POSTS)
const VAULT_DIR = path.resolve(process.env.OBSIDIAN_VAULT_DIR || path.dirname(POSTS_DIR))
const BLOG_POSTS = path.join(BLOG_DIR, 'data', 'blog')
const IMG_DIR = path.join(BLOG_DIR, 'public', 'static', 'images')
const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif'])

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }) }
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      if (['.obsidian', '.git', 'node_modules', '.trash'].includes(ent.name)) continue
      walk(p, out)
    } else out.push(p)
  }
  return out
}
function safeName(name) {
  return String(name || '').replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim()
}
function todayStr() {
  const d = new Date()
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}
function dateStr(v) {
  if (v instanceof Date && !isNaN(v.getTime())) {
    return v.getUTCFullYear() + '-' + String(v.getUTCMonth() + 1).padStart(2, '0') + '-' + String(v.getUTCDate()).padStart(2, '0')
  }
  return String(v || '').slice(0, 10)
}
function toSlug(relNoExt) {
  return relNoExt.split(/[\\/]/).map(s => encodeURIComponent(s.replace(/\s+/g, '-'))).join('/')
}

// 1. 建图片索引（Obsidian 库内所有图片）
const imageIndex = new Map()
for (const p of walk(VAULT_DIR)) {
  const ext = path.extname(p).toLowerCase()
  if (IMG_EXT.has(ext)) {
    const base = path.basename(p)
    if (!imageIndex.has(base)) imageIndex.set(base, p)
    const relFromVault = path.relative(VAULT_DIR, p).split(path.sep).join('/')
    if (!imageIndex.has(relFromVault)) imageIndex.set(relFromVault, p)
  }
}
const copiedImages = new Map()
function copyImage(src) {
  if (!src || !fs.existsSync(src)) return null
  if (copiedImages.has(src)) return copiedImages.get(src)
  ensureDir(IMG_DIR)
  let name = safeName(path.basename(src))
  let target = path.join(IMG_DIR, name)
  let i = 2
  while (fs.existsSync(target)) {
    const ext = path.extname(name)
    target = path.join(IMG_DIR, name.slice(0, -ext.length) + '-' + i + ext)
    i++
  }
  fs.copyFileSync(src, target)
  const url = '/static/images/' + encodeURIComponent(path.basename(target))
  copiedImages.set(src, url)
  return url
}
function findImage(ref) {
  const clean = decodeURIComponent(String(ref || '').split('|')[0].trim()).replace(/^\/+/, '')
  if (/^https?:\/\//i.test(clean) || /^data:/i.test(clean)) return { external: clean }
  const base = path.basename(clean)
  let hit = imageIndex.get(clean) || imageIndex.get(base)
  if (!hit) {
    for (const [k, v] of imageIndex) {
      if (path.basename(k).toLowerCase() === base.toLowerCase()) { hit = v; break }
    }
  }
  return hit ? { url: copyImage(hit) } : null
}

// 2. 文章索引，用于把 [[双链]] 转成 /blog/... 链接
const postFiles = walk(POSTS_DIR).filter(p => /\.(md|mdx)$/i.test(p))
const postIndex = new Map()
for (const p of postFiles) {
  const rel = path.relative(POSTS_DIR, p).replace(/\.(md|mdx)$/i, '').split(path.sep).join('/')
  const base = path.basename(rel)
  postIndex.set(rel.toLowerCase(), rel)
  if (!postIndex.has(base.toLowerCase())) postIndex.set(base.toLowerCase(), rel)
}

const publishedSet = new Set()
for (const p of postFiles) {
  const rel = path.relative(POSTS_DIR, p).replace(/\.(md|mdx)$/i, '').split(path.sep).join('/')
  try {
    const d = matter(fs.readFileSync(p, 'utf8')).data || {}
    if (d.draft !== true && d.draft !== 'true') publishedSet.add(rel.toLowerCase())
  } catch (e) { /* 解析失败按草稿处理 */ }
}

function convertBody(raw) {
  const segments = []
  // 把代码块（```...```）和行内代码（`...`）先切出来，避免误改
  const codeRe = /(```[\s\S]*?```|`[^`\n]+`)/g
  let last = 0, m
  while ((m = codeRe.exec(raw)) !== null) {
    if (m.index > last) segments.push({ code: false, text: raw.slice(last, m.index) })
    segments.push({ code: true, text: m[0] })
    last = codeRe.lastIndex
  }
  if (last < raw.length) segments.push({ code: false, text: raw.slice(last) })

  return segments.map(seg => {
    if (seg.code) return seg.text
    let t = seg.text
    // ![[图片.png|300]] 或 ![[图片.png]]
    t = t.replace(/!\[\[([^\]]+)\]\]/g, (all, inner) => {
      const hit = findImage(inner)
      if (!hit) return all
      return '![](' + (hit.external || hit.url) + ')'
    })
    // Markdown 图片 ![](路径/图片.png)
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (all, alt, ref) => {
      const hit = findImage(ref)
      if (!hit) return all
      return '![' + alt + '](' + (hit.external || hit.url) + ')'
    })
    // [[文章|别名]] 或 [[文章]]
    t = t.replace(/\[\[([^\]]+)\]\]/g, (all, inner) => {
      const parts = inner.split('|')
      const target = parts[0].trim()
      const label = (parts[1] || target).trim()
      const rel = postIndex.get(target.toLowerCase())
      if (!rel || !publishedSet.has(rel.toLowerCase())) return label
      return '[' + label + '](/blog/' + toSlug(rel) + ')'
    })
    // 裸 < 符号在 MDX 中可能被当 JSX，转义常见数学/比较符号
    t = t.replace(/<(?=\s|[=!0-9])/g, '&lt;')
    return t
  }).join('')
}

if (!fs.existsSync(POSTS_DIR)) {
  console.error('找不到 Obsidian 文章目录：' + POSTS_DIR)
  process.exit(1)
}
ensureDir(BLOG_POSTS)
ensureDir(IMG_DIR)

let published = 0, drafts = 0, skipped = 0
const keep = new Set()
for (const p of postFiles) {
  const relNoExt = path.relative(POSTS_DIR, p).replace(/\.(md|mdx)$/i, '').split(path.sep).join('/')
  const raw = fs.readFileSync(p, 'utf8')
  let data = {}, content = raw
  try {
    const parsed = matter(raw)
    if (parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)) {
      data = parsed.data
      content = parsed.content
    } else {
      // frontmatter 写坏了（YAML 解析成了字符串，比如多了一行 undefined）→ 丢掉这段，只取正文
      const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(raw)
      content = m ? raw.slice(m[0].length) : raw
      console.warn('frontmatter 格式有问题，已忽略这段属性、只同步正文：' + relNoExt)
    }
  } catch (e) {
    console.warn('frontmatter 解析失败，按草稿跳过：' + relNoExt + ' (' + e.message + ')')
    drafts++
    continue
  }
  if (data.draft === true || data.draft === 'true') {
    drafts++
    // 删除之前同步过的同名已发布文件
    for (const ext of ['.md', '.mdx']) {
      const old = path.join(BLOG_POSTS, relNoExt + ext)
      if (fs.existsSync(old)) fs.unlinkSync(old)
    }
    continue
  }
  const title = data.title || path.basename(relNoExt)
  const date = data.date ? dateStr(data.date) : todayStr()
  const outData = {
    title,
    date,
    tags: Array.isArray(data.tags) ? data.tags : (data.tags ? [data.tags] : []),
    draft: false,
    summary: data.summary || data.description || '',
  }
  if (data.authors) outData.authors = data.authors
  if (data.lastmod) outData.lastmod = dateStr(data.lastmod)
  if (data.images) outData.images = data.images
  if (data.layout) outData.layout = data.layout
  if (data.canonicalUrl) outData.canonicalUrl = data.canonicalUrl

  const body = convertBody(content).trim() + '\n'
  const output = matter.stringify('\n' + body, outData)
  const dest = path.join(BLOG_POSTS, relNoExt + '.md')
  ensureDir(path.dirname(dest))
  fs.writeFileSync(dest, output, 'utf8')
  keep.add(path.resolve(dest))
  published++
}

// 3. 清理已不在 Obsidian 源里的文章
for (const p of walk(BLOG_POSTS)) {
  if (!/\.(md|mdx)$/i.test(p)) continue
  if (!keep.has(path.resolve(p))) {
    fs.unlinkSync(p)
    skipped++
  }
}

console.log('同步完成：已发布 ' + published + ' 篇，草稿 ' + drafts + ' 篇，清理 ' + skipped + ' 篇，复制图片 ' + copiedImages.size + ' 张')
console.log('文章来源：' + POSTS_DIR)
console.log('博客目录：' + BLOG_POSTS)

// 找 git 可执行文件：Obsidian 里启动时 PATH 往往没有 git，所以按常见路径找一遍
function findGit() {
  const fs = require('fs')
  const path = require('path')
  const os = require('os')
  const home = os.homedir()
  const cands = []
  if (process.env.GIT_BIN) cands.push(process.env.GIT_BIN)
  cands.push(
    'C:/Program Files/Git/cmd/git.exe',
    'C:/Program Files/Git/bin/git.exe',
    'C:/Program Files (x86)/Git/cmd/git.exe',
    path.join(home, 'AppData/Local/Programs/Git/cmd/git.exe')
  )
  const wb = path.join(home, '.workbuddy/binaries/PortableGit/versions')
  try {
    if (fs.existsSync(wb)) {
      fs.readdirSync(wb).sort().reverse().forEach((v) => {
        cands.push(path.join(wb, v, 'bin/git.exe'), path.join(wb, v, 'cmd/git.exe'))
      })
    }
  } catch (e) { /* 忽略 */ }
  for (const c of cands) {
    try { if (fs.existsSync(c)) return c } catch (e) { /* 忽略 */ }
  }
  return 'git'
}

// 读 Windows 系统代理（Clash / mihomo 等）：git 默认不会用系统代理，直连 GitHub 在部分网络下会失败
function windowsProxy() {
  if (process.platform !== 'win32') return ''
  try {
    const out = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', timeout: 8000 })
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out)) return ''
    const m = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out)
    if (!m) return ''
    let s = m[1].trim()
    if (s.indexOf('=') >= 0) {
      const parts = s.split(';')
      const pick = parts.find(p => /^https=/i.test(p)) || parts.find(p => /^http=/i.test(p))
      s = pick ? pick.split('=')[1] : ''
    }
    if (!s) return ''
    if (!/^[a-z]+:\/\//i.test(s)) s = 'http://' + s
    return s
  } catch (e) { return '' }
}

if (pushFlag) {
  const cp = require('child_process')
  const GIT = findGit()
  // 统一用 spawnSync 抓输出：失败时能拿到 git 真正的报错（stdio inherit 时只有一句 stdout: null）
  const git = (args, opts) => {
    const r = cp.spawnSync(GIT, args, Object.assign({ cwd: BLOG_DIR, encoding: 'utf8', timeout: 120000 }, opts || {}))
    const out = String((r.stdout || '') + (r.stderr || '')).trim()
    return { ok: !r.error && r.status === 0, out: out, error: r.error }
  }
  const tail = (t) => String(t || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' / ').slice(-260)
  const hasRemote = git(['remote']).ok
  if (!hasRemote) {
    console.log('尚未配置 Git 远程仓库，已跳过 push。配置好 GitHub 仓库后再运行 --push 即可自动上线。')
  } else {
    const add = git(['add', '-A'])
    if (!add.ok) { console.error('git add 失败：' + (tail(add.out) || (add.error && add.error.message) || '未知原因')); process.exitCode = 1 }
    else {
      const changed = !!git(['status', '--porcelain']).out
      let ready = true
      if (changed) {
        const commit = git(['commit', '-m', 'sync posts from obsidian ' + todayStr()])
        if (!commit.ok && !/nothing to commit/i.test(commit.out)) {
          console.error('git commit 失败：' + (tail(commit.out) || (commit.error && commit.error.message) || '未知原因'))
          process.exitCode = 1
          ready = false
        }
      }
      // 之前推送失败留下过没推上去的本地提交，也要一并推掉
      const ahead = parseInt(git(['rev-list', '--count', '@{u}..HEAD']).out, 10) || 0
      if (ready && !changed && ahead === 0) {
        console.log('没有新改动，无需推送。')
      } else if (ready) {
        // git 不走 Windows 系统代理，直连 GitHub 偶尔会失败：失败后按系统代理（Clash 等）再试
        const wait = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch (e) { /* 忽略 */ } }
        let push = git(['push'])
        if (!push.ok) {
          wait(2000)
          const proxy = windowsProxy()
          const penv = proxy ? Object.assign({}, process.env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy }) : undefined
          push = git(['push'], penv ? { env: penv } : undefined)
          if (!push.ok && penv) { wait(3000); push = git(['push'], { env: penv }) }
        }
        if (push.ok) {
          console.log('已推送到 GitHub，Vercel 会自动构建上线。')
        } else {
          console.error('git push 失败：' + (tail(push.out) || (push.error && push.error.message) || '未知原因'))
          process.exitCode = 1
        }
      }
    }
  }
}
