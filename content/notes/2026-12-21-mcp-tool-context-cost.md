---
title: 月老工具清单占 5120 token 实测
date: 2026-12-21
summary: 从真实 STDIO 进程抓取月老 21 个工具的 tools/list 响应行：19,681 字节，o200k 编码 5,120 token。拆解四块成本，横评 5 种瘦身写法，附测量脚本与两种分词口径。
tags: MCP, 上下文成本, Token, 实测
---

前九篇量过 npm 发布判据、匹配卡加解密开销、退出码、MCP 冷启动、安装包体积、版本号漂移、信封校验、路径逃逸和并发丢更新。第四篇量的是月老 MCP 从启动到能响应花了多少毫秒；这一篇换一把尺子：它连上宿主之后，往模型上下文里塞了多少字节、多少 token。方法是从真实 STDIO 子进程抓原始 JSON-RPC 响应行，把 `tools/list` 按工具和字段两层层拆开，再对 5 种瘦身写法逐个实测。

## 先说结论

对仓库 HEAD `f2ad442` 构建出的月老 MCP，真实握手返回的 `tools/list` 是 21 个工具、19,681 字节的一行 JSON；用 `o200k_base` 数出 5,120 token。5 种改法在抓到的响应上逐个重放：

| 方案 | 字节 | o200k token | 相对原样 | 结论 |
|---|---|---|---|---|
| V0 原样（21 个工具） | 19,681 | 5,120 | — | 握手基线 |
| V1 删 inputSchema 的 $schema | 18,589 | 4,785 | −6.5% | 语义不变，可无痛做 |
| V2 描述截到首个句号 | 15,884 | 4,071 | −20.5% | 20/21 条被截，需逐条评估 |
| V3 V1 + V2 | 14,792 | 3,736 | −27.0% | 省额度，但拿信息换 |
| V5 描述全清 + V1 | 11,815 | 2,856 | −44.2% | 只作上限参考，不推荐 |

换 `cl100k_base` 口径结论不变，绝对值整体高约 15%：原样 5,897 token，V1 5,582，V2 4,523，V3 4,208，V5 3,068。真正不用拿信息换的只有 V1：删掉 21 份重复的 `$schema` URL，本次验证删后 schema 与原因逐字段相等，`tools/list` 照常返回。

## 实验现场

从项目根目录拉起 `packages/mcp/dist/index.js`（`@modelcontextprotocol/sdk` 1.32.1，Node v24.14.0，win32 x64），把 `HONGXIAN_HOME` 指到临时空目录，标准输入依次发 `initialize`、`notifications/initialized`、`tools/list`、`prompts/list`，标准输出按行收原始 JSON-RPC。时间 2026-12-21，仓库 HEAD `f2ad442`。连续抓 3 次，三帧字节数三次完全一致：993 / 19,681 / 1,104，没有抖动。抓取时 `HONGXIAN_HOME` 是空目录、会话没解锁，`tools/list` 仍返回全部 21 个工具——月老的门闩在调用时拦，不在清单阶段裁剪，所以新用户第一次打开就要付全额 5,120 token。

token 用 `gpt-tokenizer` 2.9.0 的 `o200k_base` 与 `cl100k_base` 两种编码计数，临时装在 `%TEMP%`，没进仓库依赖。它们属于 OpenAI 系编码；Claude、DeepSeek 的分词器本次没有测，标为未验证。下文 token 只用于这几种写法之间的横向比较，不等于任何具体宿主的计费或上下文扣除额。

## 握手一次：21,778 字节里九成是工具清单

| 帧 | 字节 | o200k | cl100k |
|---|---|---|---|
| initialize 响应 | 993 | 275 | 338 |
| tools/list | 19,681 | 5,120 | 5,897 |
| prompts/list | 1,104 | 320 | 403 |
| 三帧合计 | 21,778 | 5,715 | 6,638 |

`initialize` 响应里的 `instructions` 字段占 781 字节、355 字，折合 209 / 276 token，另外 90% 是 JSON 信封。三帧里 `tools/list` 独占 90.4% 字节、89.6% 的 o200k token（cl100k 口径 88.8%）。摊到 21 个工具，均价 937 字节、244 token 一个。

:::raw
<svg viewBox="0 0 680 290" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　握手三帧的 token 成本（o200k 编码，原始响应行）</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">三帧合计 21,778 B / 5,715 token；tools/list 一条占 89.6%</text>
  <line x1="170" y1="70" x2="170" y2="216" stroke="#E7E1D6" stroke-width="1"/>
  <text x="24" y="100" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">tools/list</text>
  <rect x="170" y="82" width="410" height="24" rx="3" fill="#C8102E"/>
  <text x="588" y="100" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">5,120</text>
  <text x="24" y="146" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">prompts/list</text>
  <rect x="170" y="128" width="26" height="24" rx="2" fill="#F08200"/>
  <text x="204" y="146" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">320</text>
  <text x="24" y="192" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">initialize</text>
  <rect x="170" y="174" width="22" height="24" rx="2" fill="#1F2937"/>
  <text x="200" y="192" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">275</text>
  <text x="24" y="234" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">条长按 o200k token 等比：最长条 410px 对应 5,120 token。</text>
  <text x="24" y="256" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">initialize 的 275 token 含 instructions 209；prompts/list 只列 8 条目录，不含正文。</text>
  <text x="24" y="278" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">数据：HEAD f2ad442，Node v24.14.0，连续 3 次抓取字节一致。</text>
</svg>
:::

这里量的是服务端返回的原始行，紧凑 JSON，无换行无缩进。宿主是否把它原样放进系统提示、是否加包装或缓存，本次未验证。

## 工具排名：前 5 个占 42.6%

| 工具 | 字节 | o200k token | 描述字数 |
|---|---|---|---|
| round | 2,081 | 559 | 181 |
| plaza_publish | 1,905 | 484 | 226 |
| interview | 1,573 | 397 | 164 |
| report_abuse | 1,515 | 378 | 275 |
| send_envelope | 1,329 | 361 | 339 |
| 前 5 合计 | 8,403 | 2,179 | — |

最大的 `round` 一个工具就占 559 token（全表的 10.9%），最小的 `backup` 是 407 字节、111 token，首尾相差 5 倍。`send_envelope` 的描述 339 字，单是工具级描述就 185 token，占它自己 361 token 的 51%。清单的长尾并不长，贵的是几个参数多、说明长的头部工具。

## 5,120 token 拆成四块：描述比骨架贵

拆法是逐类删字段再量差值：删工具级 `description`、删 schema 内部所有 `description`、删 `$schema`、剩下的归为骨架。四笔实测差值相加正好回到原值，字节和 token 都对得上：

- 工具级 `description`：21 条共 2,849 字，省 7,131 字节、1,971 token，占 38.5%；
- 字段级 `description`：schema 里 60 条共 1,903 字，省 4,867 字节、1,255 token，占 24.5%；
- `$schema`：21 份一模一样、每份 39 字符的 draft-07 URL，省 1,092 字节、335 token，占 6.5%；
- 骨架、属性名、枚举与约束：剩 6,591 字节、1,559 token，占 30.4%。

两笔描写给模型看的文字合计 3,226 token，占 63.0%；字节口径是 11,998 字节，占 61.0%。摊到条数，工具级描述平均每条 136 字（2,849 / 21），字段级平均每条 32 字（1,903 / 60）。字节占比和 token 占比不同，是因为中文描述每字节折的 token 不同于满是引号冒号的 JSON 骨架。

:::raw
<svg viewBox="0 0 680 330" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　5,120 token 的四块去向：两笔描述占 63.0%</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">按「删掉这一类后 tools/list 少了多少」实测，o200k 编码</text>
  <rect x="40" y="76" width="231" height="32" rx="3" fill="#C8102E"/>
  <text x="155" y="97" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">1,971</text>
  <rect x="272" y="76" width="146" height="32" rx="3" fill="#F08200"/>
  <text x="345" y="97" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">1,255</text>
  <rect x="419" y="76" width="38" height="32" rx="2" fill="#6B7280"/>
  <rect x="458" y="76" width="182" height="32" rx="3" fill="#1F2937"/>
  <text x="549" y="97" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">1,559</text>
  <rect x="40" y="134" width="12" height="12" rx="2" fill="#C8102E"/>
  <text x="60" y="145" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">工具级 description（21 条）</text>
  <text x="330" y="145" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">7,131 B / 1,971 token</text>
  <text x="570" y="145" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#6B7280">38.5%</text>
  <rect x="40" y="164" width="12" height="12" rx="2" fill="#F08200"/>
  <text x="60" y="175" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">字段级 description（60 条）</text>
  <text x="330" y="175" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">4,867 B / 1,255 token</text>
  <text x="570" y="175" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#6B7280">24.5%</text>
  <rect x="40" y="194" width="12" height="12" rx="2" fill="#6B7280"/>
  <text x="60" y="205" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">$schema（21 份 39 字符 URL）</text>
  <text x="330" y="205" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">1,092 B / 335 token</text>
  <text x="570" y="205" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#6B7280">6.5%</text>
  <rect x="40" y="224" width="12" height="12" rx="2" fill="#1F2937"/>
  <text x="60" y="235" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">骨架、属性名、枚举与约束</text>
  <text x="330" y="235" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">6,591 B / 1,559 token</text>
  <text x="570" y="235" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#6B7280">30.4%</text>
  <text x="24" y="272" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">四笔差值合计 19,681 B / 5,120 token，与原始响应完全对上。</text>
  <text x="24" y="294" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">字段级描述共 1,903 字；13 个工具带 required，枚举值合计 501 字符。</text>
  <text x="24" y="316" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">去掉 $schema 后 21 份 schema 与原因深度相等，语义不变。</text>
</svg>
:::

一个反直觉的对照：用 SDK 的 `McpServer` 另起一个最小服务，只注册无参数的空工具，1 个工具的 `tools/list` 是 247 字节、69 token，21 个空壳是 4,298 字节、1,089 token。月老去掉描述和 `$schema` 后的骨架是 6,591 字节、1,559 token，比 21 个空壳重 2,293 字节、470 token——真实的属性名、required、枚举与长度约束加起来只占全清单的 9.2%。算下来 5,120 token 可以重新切成四份：21 个工具的空壳 1,089（21.3%）、两笔描述 3,226（63.0%）、`$schema` 335（6.5%）、真实参数约束比空壳多出的部分 470（9.2%）。贵的是壳和写给模型看的文字，不是校验规则。空壳也带一句 9 字占位描述，口径不完全相同，但这不影响量级。

## 瘦身实测：只有一处不用拿信息换

**V1 删 `$schema`。** 21 个工具的 `inputSchema` 都带 `"$schema":"http://json-schema.org/draft-07/schema#"` 这一份重复 URL，删掉后 19,681 变 18,589 字节，o200k 从 5,120 降到 4,785（−335，−6.5%），cl100k 从 5,897 降到 5,582（−5.3%）。校验方法：把原 schema 与改后 schema 都去掉 `$schema` 后做 JSON 深度比较，21 份全部相等；改动前后 `tools/list` 都能正常返回。宿主是否依赖这个字段选择 JSON Schema 草案版本，本次没有验证。这是唯一不动参数、不动说明的改法，可以由服务端单方面完成；仓库本次未改实现。

**V2 描述截到首个句号。** 规则是从工具级 `description` 里保留到第一个「。」（含句号）。21 条里 20 条被改，合计砍掉 1,698 字；响应变成 15,884 字节、4,071 token（−20.5%）。代价很具体：`send_envelope` 从 339 字缩到 36 字，后半段列出的信封类型和「月老间仅结构化握手」的禁令一起没了；`interview` 从 164 字缩到 30 字，三次会话各问什么也一起没了。V4 是更机械的写法——删 `$schema` 再把描述截到 80 字——15,902 字节、4,060 token，只比 V2 少 11 token，同样丢信息。V5 把描述清空只留骨架，降到 11,815 字节、2,856 token（−44.2%），证明描述类字段值将近一半 token，但工具描述影响宿主选工具，这个代价本次没有测。

:::raw
<svg viewBox="0 0 680 320" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　5 种瘦身写法的结果：无痛区只有 6.5%</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">tools/list 原始响应行，o200k 编码；括号内为相对 V0 的降幅</text>
  <text x="24" y="92" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">V0 原样</text>
  <rect x="200" y="76" width="340" height="22" rx="3" fill="#1F2937"/>
  <text x="548" y="92" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">5,120</text>
  <text x="24" y="130" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">V1 删 $schema</text>
  <rect x="200" y="114" width="318" height="22" rx="3" fill="#F08200"/>
  <text x="526" y="130" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">4,785（−6.5%）</text>
  <text x="24" y="168" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">V2 描述截首句</text>
  <rect x="200" y="152" width="270" height="22" rx="3" fill="#C8102E"/>
  <text x="478" y="168" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">4,071（−20.5%）</text>
  <text x="24" y="206" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">V3 V1 + V2</text>
  <rect x="200" y="190" width="248" height="22" rx="3" fill="#C8102E"/>
  <text x="456" y="206" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">3,736（−27.0%）</text>
  <text x="24" y="244" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">V5 描述全清 + V1</text>
  <rect x="200" y="228" width="190" height="22" rx="3" fill="#6B7280"/>
  <text x="398" y="244" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">2,856（−44.2%）</text>
  <text x="24" y="280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">V1 删 $schema：21 份 schema 语义不变，省 335 token。</text>
  <text x="24" y="302" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">V2 截首句：20/21 条被截、丢 1,698 字；V5 清空描述只作上限参考。</text>
</svg>
:::

## prompts：目录 320 token，正文另算

`prompts/list` 只返回 8 条目录，1,104 字节、320 token。逐条 `prompts/get` 把正文拉出来：8 条正文合计 9,123 字节、2,712 token（o200k）／3,669 token（cl100k），是目录的 8.5 倍；单条正文折合 253–460 token，最长的是 `yuelao_persona`，1,593 字节、581 字、460 / 644 token。也就是说，月老把最长的人格与禁令放在按需拉取的 prompt 里，握手响应里的 `instructions` 只留 209 token 的路由句，从体积上看是笔划算的账。宿主会不会预拉全部 prompt、是否把目录也塞进上下文，本次未验证。

## 可直接抄走的脚本

下面这个脚本对任意 STDIO MCP 服务跑同一套测量：抓三帧、按工具排名、对两种变体重算。需要先 `npm i gpt-tokenizer`。本次实跑命令是 `node measure-mcp-context.mjs node "D:/7-sunchao资料/红线项目/packages/mcp/dist/index.js"`，入口路径按实际替换。

```js
// measure-mcp-context.mjs：量一个 STDIO MCP 服务的工具清单占多少
// 依赖：npm i gpt-tokenizer
// 用法：node measure-mcp-context.mjs node dist/index.js
import { spawn } from 'node:child_process';
import { countTokens as o } from 'gpt-tokenizer/encoding/o200k_base';
import { countTokens as c } from 'gpt-tokenizer/encoding/cl100k_base';

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error('用法：node measure-mcp-context.mjs <命令> [参数...]');
  process.exit(2);
}
const proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
const waiters = new Map();
proc.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, '');
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    const done = m.id != null && waiters.get(m.id);
    if (done) { waiters.delete(m.id); done({ m, line }); }
  }
});
let nextId = 1;
function send(payload) {
  proc.stdin.write(JSON.stringify(payload) + '\n');
}
const req = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  waiters.set(id, resolve);
  send({ jsonrpc: '2.0', id, method, params });
});
const B = (s) => Buffer.byteLength(s, 'utf8');
const fmt = (line) => `${B(line)}B / ${o(line)} / ${c(line)}`;

const init = await req('initialize', {
  protocolVersion: '2025-06-18', capabilities: {},
  clientInfo: { name: 'ctx-meter', version: '1.0.0' },
});
send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
const tl = await req('tools/list', {});
const pl = await req('prompts/list', {});

console.log('字段格式：bytes / o200k token / cl100k token');
console.log('initialize  ', fmt(init.line));
console.log('tools/list  ', fmt(tl.line));
console.log('prompts/list', fmt(pl.line));
const total = B(init.line) + B(tl.line) + B(pl.line);
console.log('握手合计    ', `${total}B`);

const tools = tl.m.result.tools;
const rows = tools.map((t) => {
  const s = JSON.stringify(t);
  return { name: t.name, b: B(s), o: o(s) };
}).sort((a, b) => b.o - a.o);
for (const r of rows) console.log(r.name.padEnd(18), `${r.b}B`, r.o);

function measure(mutate) {
  const arr = tools.map((t) => {
    const copy = structuredClone(t);
    mutate(copy);
    return copy;
  });
  const payload = { jsonrpc: '2.0', id: 1, result: { tools: arr } };
  const line = JSON.stringify(payload);
  return `${B(line)}B / ${o(line)}`;
}
function firstSentence(d) {
  const i = (d || '').indexOf('。');
  return i >= 0 ? d.slice(0, i + 1) : d;
}
function trimSchema(k) {
  delete k.inputSchema.$schema;
}
console.log('去掉 $schema        ', measure(trimSchema));
console.log('描述截到首个句号    ',
  measure((k) => { k.description = firstSentence(k.description); }));
proc.kill();
```

本次实跑输出的前几行与末尾两行：

```
字段格式：bytes / o200k token / cl100k token
initialize   993B / 275 / 338
tools/list   19681B / 5120 / 5897
prompts/list 1104B / 320 / 403
握手合计     21778B
round              2081B 559
plaza_publish      1905B 484
```

```
去掉 $schema         18589B / 4785
描述截到首个句号     15884B / 4071
```

## 三个容易误读的地方

第一，字节占比不等于 token 占比。中文描述 2,849 字折 1,907 token，约 1.49 字一个 token；`inputSchema` 整体平均每 token 装 3.94 字节。V1 字节降 5.5%，token 却降 6.5%，按字节算会低估删 `$schema` 的收益（cl100k 口径下 V1 省 315 token，V3 省 1,689 token）。第二，工具个数不是成本单位：21 个工具均价 244 token，最大的 `round` 559、最小的 `backup` 111，差 5 倍；加一个轻量工具的量级可能和删一段长描述相当，预算要按工具逐个算。第三，清单便宜正文贵：`prompts/list` 只要 320 token，8 条正文全取要 2,712 token，是目录的 8.5 倍；把大段规则放 prompt 还是 `instructions`，取决于宿主何时拉取，本次只量了体积，没有量宿主行为。

## 结论与边界

给月老维护者的四条可执行结论：一，加第 22 个工具前先按当前均价 244 token 一个做预算，更贵的是描述和参数量，不是工具个数本身；二，先做 V1，删 21 份重复 `$schema` 省 6.5% token，schema 语义已验证不变，仓库尚未改；三，描述截断（V2）省 20.5% 但改掉 20 条说明、丢掉 1,698 字，必须逐条人工评审，不能按字数一刀切；四，每加一个工具或改一段描述就重跑脚本，别拿字节数估 token——本次字节占比和 token 占比就不完全一致。

口径边界交代清楚：所有数字来自 2026-12-21 本机一次串行执行，win32 x64、Node v24.14.0、SDK 1.32.1、仓库 HEAD `f2ad442`，只量了服务端返回的原始 JSON-RPC 行；token 数出自 `gpt-tokenizer` 2.9.0 的两种参考编码，其他模型分词器、宿主是否缓存或重排清单、工具描述长短对宿主选工具准确率的影响，均未验证。仓库源码本次没有改动。
