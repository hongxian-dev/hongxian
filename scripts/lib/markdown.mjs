/**
 * 极简 Markdown 渲染器。
 *
 * 只支持本仓库笔记实际会用到的子集，刻意不追求完整 CommonMark：
 * 标题 / 段落 / 粗体 / 斜体 / 行内代码 / 链接 / 图片 / 代码块 /
 * 有序无序列表 / 表格 / 引用 / 分割线 / ::: 容器。
 *
 * 为什么自己写：0 依赖，且输出结构可控（能稳定注入品牌样式类名）。
 * 文章由本项目自己产出、格式固定，不需要兼容任意第三方 Markdown。
 */

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 行内元素。顺序要紧：先处理行内代码，避免其中的 ** 被当成粗体。 */
function inline(text) {
  const slots = [];
  // 用占位符护住行内代码，最后再还原
  let s = text.replace(/`([^`]+)`/g, (_, code) => {
    slots.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${slots.length - 1}\u0000`;
  });

  s = escapeHtml(s);

  s = s
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1" loading="lazy">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');

  // 还原行内代码
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
}

/** 把连续的非空行合成一个段落（中文段落内不保留硬换行） */
const isBlank = (l) => l.trim() === '';

export function renderMarkdown(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (isBlank(line)) { i++; continue; }

    // 代码块
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; // 跳过结束围栏
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      out.push(`<pre><code${cls}>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // 分割线
    if (/^(---|\*\*\*|___)\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

    // 标题
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const lv = h[1].length;
      out.push(`<h${lv}>${inline(h[2].trim())}</h${lv}>`);
      i++;
      continue;
    }

    // ::: 容器（raw 表示内部原文直出，用于内嵌自绘 SVG）
    const box = line.match(/^:::\s*(\w+)(?:\s+(.*))?$/);
    if (box) {
      const kind = box[1];
      const caption = box[2] ? box[2].trim() : '';
      const buf = [];
      i++;
      while (i < lines.length && !/^:::\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      if (kind === 'raw') {
        out.push(buf.join('\n'));
        continue;
      }
      const cap = caption ? `<b>${inline(caption)}</b>` : '';
      out.push(`<aside class="box box-${escapeHtml(kind)}">${cap}${renderMarkdown(buf.join('\n'))}</aside>`);
      continue;
    }

    // 表格：当前行含 |，下一行是分隔行
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const parseRow = (l) =>
        l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && !isBlank(lines[i])) rows.push(parseRow(lines[i++]));
      const th = head.map((c) => `<th>${inline(c)}</th>`).join('');
      const tb = rows
        .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<div class="tbl-wrap"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
      continue;
    }

    // 引用
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
      continue;
    }

    // 列表（含嵌套一层）
    if (/^(\s*)([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      let cur = null;
      while (i < lines.length) {
        const l = lines[i];
        if (isBlank(l)) {
          // 空行后若仍在列表里，继续；否则结束
          if (i + 1 < lines.length && /^(\s*)([-*+]|\d+\.)\s+/.test(lines[i + 1])) { i++; continue; }
          break;
        }
        const m = l.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (m) {
          if (cur !== null) items.push(cur);
          cur = { text: [m[3]], indent: m[1].length };
        } else if (cur && /^\s{2,}\S/.test(l)) {
          cur.text.push(l.trim()); // 续行
        } else break;
        i++;
      }
      if (cur !== null) items.push(cur);
      const li = items
        .map((it) => `<li>${inline(it.text.join(' '))}</li>`)
        .join('');
      out.push(`<${tag}>${li}</${tag}>`);
      continue;
    }

    // 段落
    const buf = [];
    while (i < lines.length && !isBlank(lines[i]) && !/^(#{1,4}\s|```|>|:::|(\s*)([-*+]|\d+\.)\s)/.test(lines[i])) {
      buf.push(lines[i++]);
    }
    if (buf.length) out.push(`<p>${inline(buf.join(' '))}</p>`);
    else i++; // 防死循环
  }

  return out.join('\n');
}

/** 解析极简 frontmatter（只支持 key: value，值可含中文） */
export function parseFrontmatter(src) {
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { data: {}, body: src };
  const data = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) data[kv[1]] = kv[2].trim();
  }
  return { data, body: src.slice(m[0].length) };
}
