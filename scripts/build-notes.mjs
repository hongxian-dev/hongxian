/**
 * 构建境内站技术笔记。
 *
 * 真源：content/notes/*.md（带 frontmatter）
 * 产物：
 *   apps/web-cn/notes/<slug>.html   单篇
 *   apps/web-cn/notes/index.html    归档
 *   apps/web-cn/index.html          首页列表区（标记内注入，不动其余内容）
 *
 * 用法：node scripts/build-notes.mjs [--check]
 *   --check  只校验不写盘（CI / 预检用）
 */
import { readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, parseFrontmatter } from './lib/markdown.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'content/notes');
const OUT_DIR = path.join(ROOT, 'apps/web-cn/notes');
const HOME = path.join(ROOT, 'apps/web-cn/index.html');
const CHECK = process.argv.includes('--check');

const MARK_START = '<!-- NOTES:START -->';
const MARK_END = '<!-- NOTES:END -->';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtDate = (d) => (d || '').replace(/-/g, '.');

/** 中英混排字数估算：汉字按 1，西文按词。SVG 等 :::raw 容器不算字数。 */
function countWords(md) {
  const text = md
    .replace(/:::raw[\s\S]*?:::/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`|-]/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + en;
}
const readingTime = (n) => Math.max(1, Math.round(n / 400));

/** 页面骨架：文章页与归档页共用 */
function shell({ title, desc, canonical, body, active = '' }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="theme-color" content="#C8102E">
<link rel="canonical" href="${canonical}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="article">
<meta property="og:url" content="${canonical}">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 240'%3E%3Cpath d='M120 200C70 164 36 128 36 92C36 66 56 54 78 60C96 65 112 80 120 96C128 80 144 65 162 60C184 54 204 66 204 92C204 128 170 164 120 200Z' fill='none' stroke='%23C8102E' stroke-width='16' stroke-linejoin='round'/%3E%3Ccircle cx='120' cy='124' r='44' fill='%23C8102E'/%3E%3Ccircle cx='106' cy='120' r='9' fill='%23FDFBF7'/%3E%3Ccircle cx='134' cy='120' r='9' fill='%23FDFBF7'/%3E%3C/svg%3E">
<style>
:root{--red:#C8102E;--red-deep:#A60F26;--red-tint:#FBEAEC;--orange:#F08200;--ink:#1F2937;--ink-2:#374151;--muted:#6B7280;--faint:#9CA3AF;--paper:#FDFBF7;--paper-2:#F6F2EA;--line:#E7E1D6;
--sans:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;
--mono:ui-monospace,Consolas,'Courier New',monospace;--serif:Georgia,'Times New Roman',serif}
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:16px;line-height:1.8;-webkit-font-smoothing:antialiased}
::selection{background:var(--red);color:#fff}
a{color:var(--red);text-decoration:none;border-bottom:1px solid rgba(200,16,46,.28)}
a:hover{color:var(--red-deep);border-bottom-color:var(--red-deep)}
:focus-visible{outline:2px solid var(--red);outline-offset:3px;border-radius:3px}
.wrap{max-width:760px;margin:0 auto;padding:0 26px}
header{border-bottom:1px solid var(--line);background:var(--paper)}
.hd{max-width:760px;margin:0 auto;padding:18px 26px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:9px;font-weight:800;letter-spacing:2px;font-size:16px;border:0;color:var(--ink)}
.logo svg{width:26px;height:26px}
.logo em{font-family:var(--serif);font-style:italic;font-weight:400;font-size:11px;color:var(--faint);letter-spacing:1px}
.hd nav{margin-left:auto;display:flex;gap:20px;font-size:13.5px}
.hd nav a{color:var(--ink-2);border:0;padding:2px 0}
.hd nav a:hover{color:var(--red)}
.hd nav a.on{color:var(--red)}
main{padding:40px 0 10px}
.kicker{font-family:var(--mono);font-size:12px;letter-spacing:2px;color:var(--red);text-transform:uppercase;margin-bottom:14px}
h1{font-size:clamp(25px,4.2vw,34px);line-height:1.35;letter-spacing:-.4px;font-weight:800;margin-bottom:14px}
.lede{font-size:16.5px;color:var(--ink-2);max-width:38em;margin-bottom:20px}
.meta{display:flex;flex-wrap:wrap;gap:6px 16px;font-family:var(--mono);font-size:12px;color:var(--muted);padding-bottom:26px;border-bottom:1px solid var(--line)}
.meta span::before{content:"·";margin-right:6px;color:var(--faint)}
.meta span:first-child::before{content:none;margin:0}
.tag{display:inline-block;font-family:var(--mono);font-size:11px;color:var(--red);border:1px solid rgba(200,16,46,.3);padding:1px 7px;border-radius:3px;margin-right:6px;letter-spacing:.5px}
article{padding:30px 0 20px}
article h2{font-size:21px;font-weight:800;letter-spacing:-.2px;margin:36px 0 14px;padding-top:6px}
article h3{font-size:17px;font-weight:800;margin:26px 0 10px}
article h4{font-size:15px;font-weight:700;margin:20px 0 8px;color:var(--ink-2)}
article p{margin-bottom:16px;color:var(--ink-2)}
article strong{color:var(--ink);font-weight:700}
article ul,article ol{margin:0 0 16px;padding-left:1.4em;color:var(--ink-2)}
article li{margin-bottom:8px}
article li::marker{color:var(--red)}
article code{font-family:var(--mono);font-size:13px;background:var(--paper-2);padding:1.5px 5px;border-radius:3px;color:var(--ink)}
article pre{background:#fff;border:1px solid var(--line);border-left:3px solid var(--red);padding:14px 16px;overflow-x:auto;margin:16px 0;border-radius:0 4px 4px 0}
article pre code{background:none;padding:0;font-size:12.5px;line-height:1.7;color:var(--ink-2)}
article blockquote{border-left:2px solid var(--line);padding:2px 0 2px 18px;margin:18px 0;color:var(--muted);font-size:15px}
article blockquote p:last-child{margin-bottom:0}
article hr{border:0;border-top:1px solid var(--line);margin:30px 0}
article img{max-width:100%;height:auto;margin:18px 0;border:1px solid var(--line);border-radius:4px}
.tbl-wrap{overflow-x:auto;margin:18px 0}
article table{width:100%;border-collapse:collapse;font-size:13.5px}
article th{text-align:left;font-weight:700;font-size:12px;letter-spacing:.5px;color:var(--muted);padding:8px 10px;border-bottom:1.5px solid var(--line);white-space:nowrap}
article td{padding:10px;border-bottom:1px solid var(--line);color:var(--ink-2);vertical-align:top}
article td:first-child{color:var(--ink);font-weight:600;white-space:nowrap}
.box{border:1px solid var(--line);border-left:3px solid var(--faint);padding:14px 16px;margin:20px 0;background:var(--paper-2);font-size:14px}
.box b{display:block;font-size:12.5px;letter-spacing:1px;text-transform:uppercase;margin-bottom:6px;color:var(--muted)}
.box p{font-size:14px;margin-bottom:10px}
.box p:last-child{margin-bottom:0}
.box-tip{border-left-color:var(--red)}
.box-tip b{color:var(--red)}
.box-warn{border-left-color:var(--orange);background:#FDF7ED}
.box-warn b{color:#B25A00}
.pager{display:flex;justify-content:space-between;gap:16px;border-top:1px solid var(--line);margin-top:36px;padding:22px 0 10px;font-size:14px}
.pager a{border:0;max-width:48%}
.pager .dir{display:block;font-family:var(--mono);font-size:11px;color:var(--faint);letter-spacing:1px}
footer{border-top:1px solid var(--line);background:var(--paper-2);padding:34px 0 46px;margin-top:30px}
.ft{max-width:760px;margin:0 auto;padding:0 26px;font-size:12.5px;color:var(--muted);line-height:2}
.ft .row{display:flex;flex-wrap:wrap;gap:6px 20px;margin-bottom:10px}
.ft a{color:var(--muted);border-bottom-color:var(--line)}
.ft a:hover{color:var(--red)}
.ft .sep{height:1px;background:var(--line);margin:16px 0}
.ft .fine{font-size:11.5px;color:var(--faint);line-height:1.9}
.ft .fine b{color:var(--muted);font-weight:600}
@media(max-width:620px){main{padding:28px 0 0}article{padding:22px 0}.hd nav{display:none}}
</style>
</head>
<body>
<header>
  <div class="hd">
    <a class="logo" href="/">
      <svg viewBox="0 0 240 240" aria-hidden="true"><path d="M120 200C70 164 36 128 36 92C36 66 56 54 78 60C96 65 112 80 120 96C128 80 144 65 162 60C184 54 204 66 204 92C204 128 170 164 120 200Z" fill="none" stroke="#C8102E" stroke-width="16" stroke-linejoin="round"/><circle cx="120" cy="124" r="44" fill="#C8102E"/><circle cx="106" cy="120" r="8.5" fill="#FDFBF7"/><circle cx="134" cy="120" r="8.5" fill="#FDFBF7"/></svg>
      红线 <em>HONGXIAN</em>
    </a>
    <nav>
      <a href="/" class="${active === 'home' ? 'on' : ''}">项目</a>
      <a href="/notes/" class="${active === 'notes' ? 'on' : ''}">笔记</a>
      <a href="https://github.com/hongxian-dev/hongxian">GitHub</a>
    </nav>
  </div>
</header>
${body}
<footer>
  <div class="ft">
    <div class="row">
      <a href="/">项目说明</a>
      <a href="/notes/">全部笔记</a>
      <a href="https://github.com/hongxian-dev/hongxian">GitHub</a>
      <a href="mailto:hello@hongxian.dev">hello@hongxian.dev</a>
    </div>
    <div class="sep"></div>
    <div class="fine">
      <b>备案信息</b>　<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener">沪ICP备2026058718号</a><br>
      本站为个人技术笔记站点，非经营性，不提供交互式服务，不收集访客个人信息。<br>
      页面零外部请求：无统计脚本、无第三方字体、无 Cookie。　代码 MIT 许可，协议规范 CC-BY-SA 4.0
    </div>
  </div>
</footer>
</body>
</html>`;
}

async function main() {
  if (!existsSync(SRC_DIR)) {
    console.log(`跳过：${path.relative(ROOT, SRC_DIR)} 不存在`);
    return;
  }
  if (!CHECK) await mkdir(OUT_DIR, { recursive: true });

  const files = (await readdir(SRC_DIR)).filter((f) => f.endsWith('.md')).sort();
  const posts = [];
  const errors = [];

  for (const f of files) {
    const raw = await readFile(path.join(SRC_DIR, f), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const slug = f.replace(/\.md$/, '');

    if (!data.title) { errors.push(`${f}: 缺 title`); continue; }
    if (!data.date) { errors.push(`${f}: 缺 date`); continue; }
    if (!data.summary) { errors.push(`${f}: 缺 summary`); continue; }
    if (String(data.draft) === 'true') continue;

    const words = countWords(body);
    const html = renderMarkdown(body);

    posts.push({
      slug, file: f,
      title: data.title,
      date: data.date,
      summary: data.summary,
      tags: (data.tags || '').split(/[,，]/).map((t) => t.trim()).filter(Boolean),
      words, minutes: readingTime(words), html,
    });
  }

  posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.slug < b.slug ? -1 : 1));

  if (errors.length) {
    console.error('构建失败：');
    for (const e of errors) console.error('  -', e);
    process.exitCode = 1;
    return;
  }

  // 单篇
  for (let idx = 0; idx < posts.length; idx++) {
    const p = posts[idx];
    const newer = posts[idx - 1];
    const older = posts[idx + 1];
    const pager = [
      newer ? `<a href="/notes/${newer.slug}.html"><span class="dir">← 更新的一篇</span>${esc(newer.title)}</a>` : '<span></span>',
      older ? `<a href="/notes/${older.slug}.html" style="text-align:right"><span class="dir">更早的一篇 →</span>${esc(older.title)}</a>` : '<span></span>',
    ].join('');

    const body = `<main class="wrap">
  <div class="kicker">技术笔记 / ${esc(p.date)}</div>
  <h1>${esc(p.title)}</h1>
  <p class="lede">${esc(p.summary)}</p>
  <div class="meta">
    <span>${fmtDate(p.date)}</span>
    <span>约 ${p.words} 字</span>
    <span>${p.minutes} 分钟</span>
    ${p.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
  </div>
  <article>
${p.html}
  </article>
  <div class="pager">${pager}</div>
</main>`;

    const out = shell({
      title: `${p.title} · 红线技术笔记`,
      desc: p.summary,
      canonical: `https://hongxian.red/notes/${p.slug}.html`,
      body,
      active: 'notes',
    });
    if (!CHECK) await writeFile(path.join(OUT_DIR, `${p.slug}.html`), out, 'utf8');
  }

  // 归档页
  const list = posts
    .map(
      (p) => `      <li>
        <a href="/notes/${p.slug}.html">
          <span class="d">${fmtDate(p.date)}</span>
          <span class="t">${esc(p.title)}</span>
          <span class="s">${esc(p.summary)}</span>
        </a>
      </li>`,
    )
    .join('\n');

  const archive = `<main class="wrap">
  <div class="kicker">INDEX / 全部笔记</div>
  <h1>技术笔记</h1>
  <p class="lede">这里记录 AI Agent 工程里实际踩到的问题：判断依据、实测数据、以及为什么最后选了某一种做法。每篇都尽量能复现。</p>
  <div class="meta"><span>共 ${posts.length} 篇</span><span>持续更新</span></div>
  <article>
    <ul class="arch">
${list}
    </ul>
  </article>
</main>
<style>
.arch{list-style:none;padding:0;margin:0}
.arch li{border-bottom:1px solid var(--line);margin:0}
.arch li:last-child{border-bottom:0}
.arch a{display:block;padding:18px 0;border:0;text-decoration:none}
.arch a:hover .t{color:var(--red)}
.arch .d{display:block;font-family:var(--mono);font-size:11.5px;color:var(--faint);letter-spacing:1px;margin-bottom:4px}
.arch .t{display:block;font-size:16.5px;font-weight:700;color:var(--ink);line-height:1.5;margin-bottom:5px;transition:color .15s}
.arch .s{display:block;font-size:13.5px;color:var(--muted);line-height:1.7}
</style>`;

  if (!CHECK) {
    await writeFile(
      path.join(OUT_DIR, 'index.html'),
      shell({
        title: '技术笔记 · 红线',
        desc: 'AI Agent 工程实践笔记：判断依据、实测数据与设计取舍。',
        canonical: 'https://hongxian.red/notes/',
        body: archive,
        active: 'notes',
      }),
      'utf8',
    );
  }

  // 首页列表注入
  const homeHtml = await readFile(HOME, 'utf8');
  if (!homeHtml.includes(MARK_START)) {
    console.warn(`警告：首页缺少注入标记 ${MARK_START}`);
  } else {
    const latest = posts.slice(0, 5);
    const items = latest
      .map(
        (p) => `      <li>
        <a href="/notes/${p.slug}.html">
          <span class="nd">${fmtDate(p.date)}</span>
          <span class="nt">${esc(p.title)}</span>
          <span class="ns">${esc(p.summary)}</span>
        </a>
      </li>`,
      )
      .join('\n');

    const block = `${MARK_START}
    <div class="notes">
      <div class="notes-hd">
        <h2>技术笔记<span class="cnt">${posts.length} 篇</span></h2>
        <a class="more" href="/notes/">全部 →</a>
      </div>
      <ul class="nlist">
${items}
      </ul>
    </div>
    ${MARK_END}`;

    const next = homeHtml.replace(new RegExp(`${MARK_START}[\\s\\S]*?${MARK_END}`), block);
    if (!CHECK) await writeFile(HOME, next, 'utf8');
  }

  console.log(`✓ 笔记构建完成：${posts.length} 篇 → ${path.relative(ROOT, OUT_DIR)}${CHECK ? '（仅校验，未写盘）' : ''}`);
  for (const p of posts) console.log(`  ${p.date}  ${p.slug}  ${p.words}字/${p.minutes}min`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
