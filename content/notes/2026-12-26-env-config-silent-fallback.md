---
title: 六个环境变量写错，服务一声不吭
date: 2026-12-26
summary: 把红线服务真实启动 46 次，逐个喂坏 6 个环境变量。记录 PORT 的 8 种落点、true 与 false 为何反着来、空串怎样穿透默认值，最后给一份启动即报错的严格解析器与 27 个坏值横评。
tags: 环境变量, Node.js, 配置校验, 实测
---

前十四篇量过验签开销、退出码、冷启动、安装体积、版本漂移、信封校验、路径逃逸、并发写、工具清单 token、变异测试、限速窗口、规范化 JSON、游标分页与限速表。第七篇校验的是请求体里的信封，第六篇查的是版本号，这一篇换到更早的输入面：**进程启动时读的环境变量**。它们不经过任何 schema，服务对它们的态度只有 `??`、`parseInt(...) || 8787`、字符串三目和 `.toLowerCase()`。

为了不靠读代码猜，本轮把真实 `packages/server/dist/index.js` 在临时目录里启动了 46 次：每次只改一两个环境变量，记录退出码、stderr、`/healthz` 返回与落盘目录。所有数字来自 2026-12-26 本次运行，环境为 HEAD `79f75f6`、Windows x64、Node v24.14.0。

## 先说结论

| 方案 | 实测结果 | 结论 |
|---|---|---|
| 现行 `parseInt(env.PORT ?? '', 10)` 加逻辑或回退 | 8 个坏写法里 6 个静默听在别的端口，2 个抛 RangeError 退出 1 | 回退把 0 和 NaN 一并吞掉，手误变成另一台服务 |
| 现行发布开关三目 | 5 个非约定值各配有无 KEY 共 10 次启动，0 次报错；无 KEY 时 `true` 得 false，有 KEY 时 `false` 得 true | 只认精确的 `0` 或 `1`，其余全按 auto |
| 现行 `??` 默认值 | `HONGXIAN_SERVER_DATA=""` 正常启动，当前目录直接多出 10 个条目；`VERIFY_BASE=""` 健康检查返回空串 | 空串不是 `undefined`，会穿透默认值 |
| 本文严格解析 parseEnv | 同一批 27 个坏值：21 个拒绝并指名变量，6 个规范化，0 个原样放行；4 个合法对照 4/4 通过 | 把排错从运行后挪到启动那一秒 |

读法一句话：**环境变量也是用户输入，只是它不经过 zod。**

## 一、实验方法

每次用 `spawn` 起真实服务，工作目录是新的临时目录，环境里删掉 `PORT`、`HONGXIAN_*`、`RESEND_API_KEY`、`MAIL_FROM`，只留本次要测的值。等 stderr 出现「平台服务已上线」或子进程退出，再请求 `GET /healthz`（`PORT=1e3` 那次 `fetch` 报 `bad port`，改用裸 TCP connect 确认），最后终止进程、列工作目录、删临时目录。

46 次启动覆盖 6 个变量：`PORT`、`HONGXIAN_REQUIRE_PUBLISH_VERIFICATION`（配 `RESEND_API_KEY` 的有无）、`HONGXIAN_INSTANCE`、`HONGXIAN_SERVER_DATA`、`HONGXIAN_PUBLISH_VERIFY_BASE`。其中 3 次以退出码 1 结束，43 次成功监听。`MAIL_FROM` 只透传，本轮没有测它，后面不再提。

配置相关的源码都在 `packages/server/src/index.ts` 第 25 至 41 行：

```js
const DATA_DIR = process.env.HONGXIAN_SERVER_DATA ?? './data';
const PORT = Number.parseInt(process.env.PORT ?? '', 10) || 8787;
const INSTANCE = process.env.HONGXIAN_INSTANCE ?? 'localhost';
const RESEND_API_KEY = process.env.RESEND_API_KEY ?? '';
const MAIL_FROM = process.env.MAIL_FROM ?? '红线 <noreply@mail.hongxian.dev>';
const VERIFY_BASE = process.env.HONGXIAN_PUBLISH_VERIFY_BASE;
const REQUIRE_FLAG = (
  process.env.HONGXIAN_REQUIRE_PUBLISH_VERIFICATION ?? 'auto'
).toLowerCase();
const mailer = RESEND_API_KEY
  ? createResendMailer({ apiKey: RESEND_API_KEY, from: MAIL_FROM })
  : null;
const required = REQUIRE_FLAG === '0' ? false
  : REQUIRE_FLAG === '1' ? true
  : mailer !== null;
```

:::raw
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 344" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="26" font-size="15" font-weight="700" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">图 1：PORT 的 8 个坏写法，实测听在哪 / 怎么退出</text>
  <text x="24" y="46" font-size="11.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">同一行 parseInt(env.PORT ?? '', 10) 为 0 时回退 8787；每个输入独立启动一次</text>
  <text x="34" y="70" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">写法</text>
  <text x="196" y="70" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">实测落点</text>
  <text x="302" y="70" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">机制</text>

  <rect x="24" y="80" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="96" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=0</text>
  <rect x="186" y="80" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#F08200"/>
  <text x="196" y="96" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">8787</text>
  <text x="302" y="96" font-size="12.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">0 是假值，被回退逻辑吞掉</text>

  <rect x="24" y="110" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="126" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=abc</text>
  <rect x="186" y="110" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#F08200"/>
  <text x="196" y="126" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">8787</text>
  <text x="302" y="126" font-size="12.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">parseInt 得 NaN，回退默认</text>

  <rect x="24" y="140" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="156" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=0x2328</text>
  <rect x="186" y="140" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#F08200"/>
  <text x="196" y="156" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">8787</text>
  <text x="302" y="156" font-size="12.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">十进制只读到 0，再回退</text>

  <rect x="24" y="170" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="186" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=""</text>
  <rect x="186" y="170" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#F08200"/>
  <text x="196" y="186" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">8787</text>
  <text x="302" y="186" font-size="12.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">空串穿透 ??，parseInt 得 NaN</text>

  <rect x="24" y="200" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="216" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=9002abc</text>
  <rect x="186" y="200" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#F08200"/>
  <text x="196" y="216" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">9002</text>
  <text x="302" y="216" font-size="12.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">前缀截断，后半段被丢弃</text>

  <rect x="24" y="230" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="246" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=1e3</text>
  <rect x="186" y="230" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#F08200"/>
  <text x="196" y="246" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">1</text>
  <text x="302" y="246" font-size="12.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">只读到 1，真的监听 1 端口</text>

  <rect x="24" y="260" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="276" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=-1</text>
  <rect x="186" y="260" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#C8102E"/>
  <text x="196" y="276" font-size="12.5" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">exit 1</text>
  <text x="302" y="276" font-size="12.5" fill="#A60F26" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">ERR_SOCKET_BAD_PORT 原始栈</text>

  <rect x="24" y="290" width="136" height="24" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="306" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">PORT=70000</text>
  <rect x="186" y="290" width="96" height="24" rx="3" fill="#FDFBF7" stroke="#C8102E"/>
  <text x="196" y="306" font-size="12.5" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">exit 1</text>
  <text x="302" y="306" font-size="12.5" fill="#A60F26" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">超过 65535，同样抛 RangeError</text>
</svg>
:::

## 二、PORT：一行拆出四种结果

`Number.parseInt(env.PORT ?? '', 10) || 8787` 有三道门。`??` 只管 `undefined` 与 `null`；`parseInt` 只读合法前缀、不认科学计数法里的 `e`；逻辑或把 `0` 和 `NaN` 都当成「没写」。三个特性叠在一起，8 个坏写法得到 4 类结果：

| PORT 写成 | 实际监听 | 退出码 | 原因 |
|---|---|---|---|
| `"0"` | 8787 | 运行中 | 0 是假值，回退默认 |
| `""`（空串） | 8787 | 运行中 | 穿透 `??`，parseInt 得 NaN |
| `abc` | 8787 | 运行中 | parseInt 得 NaN |
| `0x2328` | 8787 | 运行中 | 十进制只读到 0 |
| `9002abc` | 9002 | 运行中 | 前缀截断，丢掉尾部 |
| `1e3` | 1 | 运行中 | 只读到 1，监听 1 端口 |
| `-1` | 无 | 1 | RangeError，栈直接打屏 |
| `70000` | 无 | 1 | 同一个 RangeError |

两个正常对照：未设得 8787，`9001` 得 9001，带首尾空格的 `" 9003 "` 得 9003（`parseInt` 会跳过前导空白）。

崩溃那次真实输出如下，注意它发生在监听之前，但数据目录已经建完了：

```text
$ PORT=-1 node packages/server/dist/index.js
node:net:2099
    validatePort(options.port, 'options.port');
    ^
RangeError [ERR_SOCKET_BAD_PORT]: options.port should be ...
    at Server.listen (node:net:2099:5)
```

每次崩溃退出前，工作目录里都已经出现完整的数据骨架：`blocks`、`cards`、`identities`、`limits`、`mailboxes`、`publish`、`publish-challenges`、`publish-owner`、`reports`、`secret` 共 10 个条目。因为 `new ServerStore(DATA_DIR)` 写在 `serve()` 前面。

最反直觉的是 `PORT=1e3`。stderr 原样打印：

```text
[hongxian-server] 平台服务已上线：127.0.0.1:1（实例域名 localhost，数据目录 ./data）
```

`fetch('http://127.0.0.1:1/healthz')` 返回 `bad port`——Node 的 fetch 把端口 1 列进禁用表；换成裸 TCP connect 得到成功，进程确实在监听。运维把 1000 写成 `1e3` 这种 YAML 风格时，服务不会报错，只会悄悄换一个端口。Linux 上非 root 绑低端口的行为本次未测，这里的结论只覆盖本次 Windows 环境。

## 三、开关：true 与 false 都不是布尔值

第 31 行先把值转小写，第 41 行只比较 `'0'` 和 `'1'`，其余全落进第三支 `mailer !== null`。实测矩阵如下（`required` 取自 `/healthz` 的 `publish.required`）：

| 开关写法 | 无 KEY | 有 KEY | 说明 |
|---|---|---|---|
| `1` | true | true | 强制开启；无 KEY 时 `available` 为 false |
| `0` | false | false | 强制关闭；有 KEY 也关 |
| `true` | false | true | 不识别，等同 auto |
| `false` | false | true | 有 KEY 时仍为 true，与字面相反 |
| `yes` | false | true | 不识别，等同 auto |
| `" 1"`（前导空格） | false | true | 不等于 `1`，落进 auto |
| `auto` 或未设 | false | true | 按有无 KEY 决定 |
| `AUTO` | false | true | 转小写后按 auto 处理 |

10 次非约定值启动没有一次报错。两处语义翻转最值得记：公开实例没配 `RESEND_API_KEY` 时写 `=true`，`required` 是 false，发布确认静默关着；配了 KEY 时写 `=false`，`required` 反而是 true。只有 `0` 能关、只有 `1` 能开。

开启却无 KEY 的组合至少会喊出来：

```text
[hongxian-server] ⚠️  要求发布确认但没有 RESEND_API_KEY——贴卡会全部返回 503。
```

反过来，`RESEND_API_KEY` 只判断真假：把它设成一个空格，`/healthz` 同样返回 `required:true, available:true`，启动日志还写着「发信通道 resend」。本轮没发真实邮件，发信会怎样不在结论里。

:::raw
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 304" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="24" font-size="15" font-weight="700" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">图 2：发布开关只有三支，true / false / yes 都落进第三支</text>
  <text x="24" y="44" font-size="11.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">判定只看 /healthz 的 publish.required；无 KEY 与有 KEY 各启动 9 次，另有空白 KEY 1 次</text>

  <rect x="120" y="54" width="440" height="30" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="136" y="74" font-size="12.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">REQUIRE_FLAG = (值 ?? 'auto').toLowerCase()</text>

  <line x1="340" y1="84" x2="340" y2="102" stroke="#6B7280" stroke-width="1.5"/>
  <line x1="124" y1="102" x2="556" y2="102" stroke="#6B7280" stroke-width="1.5"/>
  <line x1="124" y1="102" x2="124" y2="126" stroke="#6B7280" stroke-width="1.5"/>
  <line x1="340" y1="102" x2="340" y2="126" stroke="#6B7280" stroke-width="1.5"/>
  <line x1="556" y1="102" x2="556" y2="126" stroke="#6B7280" stroke-width="1.5"/>

  <rect x="26" y="128" width="196" height="152" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="40" y="152" font-size="12" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">=== '0'</text>
  <text x="40" y="176" font-size="13" font-weight="700" fill="#C8102E" font-family="ui-monospace,Consolas,monospace">required = false</text>
  <text x="40" y="200" font-size="12" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">配了 KEY 也照样关</text>
  <text x="40" y="244" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">实测 无 KEY：false</text>
  <text x="40" y="264" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">实测 有 KEY：false</text>

  <rect x="242" y="128" width="196" height="152" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="256" y="152" font-size="12" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">=== '1'</text>
  <text x="256" y="176" font-size="13" font-weight="700" fill="#C8102E" font-family="ui-monospace,Consolas,monospace">required = true</text>
  <text x="256" y="200" font-size="12" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">无 KEY 也开，贴卡 503</text>
  <text x="256" y="220" font-size="12" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">启动日志会明确警告</text>
  <text x="256" y="244" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">实测 无 KEY：true</text>
  <text x="256" y="264" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">实测 有 KEY：true</text>

  <rect x="458" y="128" width="196" height="152" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="472" y="152" font-size="12" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">其他全部</text>
  <text x="472" y="176" font-size="13" font-weight="700" fill="#C8102E" font-family="ui-monospace,Consolas,monospace">mailer !== null</text>
  <text x="472" y="200" font-size="11" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">true / false / yes</text>
  <text x="472" y="220" font-size="11" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">" 1" / AUTO / auto</text>
  <text x="472" y="244" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">实测 无 KEY：false</text>
  <text x="472" y="264" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">实测 有 KEY：true</text>
</svg>
:::

## 四、实例域名：带上 https:// 就再也匹配不上地址

`INSTANCE` 的默认值是 `localhost`。它同时出现在 `/healthz` 和投递路由的比对里：

```js
// app.ts 投递前，早于请求体解析
if (parsed.instance && parsed.instance !== config.instance) {
  return c.json({ error: `跨实例投递未开放（v2.1）；本实例域名为 ${config.instance}` }, 400);
}
```

用 44 位合法 base64 的假收件人 `opaque@hongxian.dev` 发 `POST /v2/mailbox/...`（请求体 `{}`，因为域名比对在解析请求体之前），五种写法实测：

| INSTANCE 写法 | /healthz 回显 | 带域名投递的结果 | 结论 |
|---|---|---|---|
| 未设 | localhost | 400 跨实例，本实例域名为 localhost | 默认值只适合本机 |
| `hongxian.dev` | hongxian.dev | 404 收件人未在本实例注册 | 过了域名校验 |
| `https://hongxian.dev` | 原样回显 | 400 跨实例，本实例域名为 https://hongxian.dev | 与地址域名永不相等 |
| `hongxian.dev/` | 原样回显 | 400 跨实例，本实例域名为 hongxian.dev/ | 尾斜杠让它永不相等 |
| 空串 | 空串 | 400 跨实例，本实例域名为空 | 空串穿透 `??` |

同一轮里，把地址换成不带 `@域名` 的裸 opaque_id，五行全都是 404 收件人未在本实例注册——说明带域名那几行的 400 确实来自这一行比对，而不是收件人没注册。`hongxian.dev` 那行能走到 404，才是通过校验的样子。

现实里把 `HONGXIAN_INSTANCE` 写成完整 URL 的概率不低，因为 MCP 客户端里的 `instance` 参数要的是 `https://...` 形式；但服务端的 `HONGXIAN_INSTANCE` 只接受裸域名。写错后健康检查照常 200，只有客户端用 `opaque@域名` 投递时才会收到 400，错误文本会把配置值原样回显出来。

## 五、空串怎样穿透默认值

`??` 只在左值为 `undefined` 或 `null` 时取默认值，空串是合法左值。最直观的是数据目录：把它设成空串，启动日志的数据目录部分只剩一个空白，然后当前目录直接出现 10 个条目：

```text
$ HONGXIAN_SERVER_DATA= node packages/server/dist/index.js
[hongxian-server] 平台服务已上线：127.0.0.1:8787（实例域名 localhost，数据目录 ）
```

工作目录实际多出：`blocks`、`cards`、`identities`、`limits`、`mailboxes`、`publish`、`publish-challenges`、`publish-owner`、`reports`、`secret`，没有外层 `data/`。对照：未设时在当前目录建 `data/`；设相对路径 `relative-data` 时建在 `relative-data/`；设不存在的多级绝对路径会自动创建。若把 `HONGXIAN_SERVER_DATA` 指向一个已存在的普通文件，启动在 `new ServerStore` 就抛 `Error: ENOTDIR: not a directory, mkdir '...\blocker.txt\identities'`，退出码 1，同样没有提示是哪个环境变量。

验证页基地址 `HONGXIAN_PUBLISH_VERIFY_BASE` 的风险在客户端。`/healthz` 实测：未设回 `verify_base: null`，空串回 `verify_base: ""`，无协议回 `hongxian.red/publish-verify`，带首尾空格原样带回空格。MCP 客户端拼链接的表达式只有一行（`tools-plaza.ts:487`）：

```js
const base = (info.verify_base ?? `${instance}/publish-verify/`).replace(/\/?$/, '/');
```

把实测到的四个值代进这行表达式（`n=NONCE`），结果如下：

```text
null   -> "https://api.hongxian.dev/publish-verify/?n=NONCE"
""     -> "/?n=NONCE"
无协议 -> "hongxian.red/publish-verify/?n=NONCE"
```

带首尾空格的值则原样拼成 ` https://hongxian.red/publish-verify /?n=NONCE`，空格跑到主机名前后。空串不是 `null`，`??` 不会回退，链接直接变成根路径 `/?n=...`；无协议的值在聊天里看起来像普通相对地址。服务端启动时对 `HONGXIAN_PUBLISH_VERIFY_BASE` 不做任何校验，只负责把值塞进 `/healthz`。

:::raw
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 354" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="24" font-size="15" font-weight="700" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">图 3：空串不触发 ?? 默认值，三处各自落到哪里</text>
  <text x="24" y="44" font-size="11.5" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">把变量设为空字符串（不是未设置）后，真实启动与 /healthz 的返回</text>

  <rect x="20" y="56" width="640" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="36" y="78" font-size="13" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">HONGXIAN_SERVER_DATA=""</text>
  <text x="36" y="102" font-size="11.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">cwd 直接多出 10 个条目：blocks cards identities</text>
  <text x="36" y="120" font-size="11.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">limits mailboxes publish reports secret（无 data/ 外层）</text>
  <text x="420" y="82" font-size="12.5" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">空串绕过 ??，10 个目录</text>
  <text x="420" y="102" font-size="12.5" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">直接建在当前目录</text>

  <rect x="20" y="152" width="640" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="36" y="174" font-size="13" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">HONGXIAN_PUBLISH_VERIFY_BASE=""</text>
  <text x="36" y="198" font-size="11.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">/healthz 返回 "verify_base":""</text>
  <text x="36" y="216" font-size="11.5" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">客户端 tools-plaza.ts:487 用 ?? 取基址</text>
  <text x="420" y="178" font-size="12.5" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">?? 只认 null，空串不回退</text>
  <text x="420" y="198" font-size="12.5" fill="#A60F26" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">链接掉成根路径 /?n=...</text>

  <rect x="20" y="248" width="640" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="36" y="270" font-size="13" fill="#A60F26" font-family="ui-monospace,Consolas,monospace">HONGXIAN_INSTANCE=""</text>
  <text x="36" y="294" font-size="11.5" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">/healthz 返回 "instance":""</text>
  <text x="36" y="312" font-size="11" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">POST /v2/mailbox/opaque@hongxian.dev 返回 400</text>
  <text x="420" y="274" font-size="12.5" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">地址校验拿空串比较</text>
  <text x="420" y="294" font-size="12.5" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">错误里的域名也是空的</text>
</svg>
:::

## 六、把校验搬到启动前

修法不是把 `??` 一个个换成别的东西，而是把环境变量当请求体：启动时统一解析，把错误一次收齐，逐条指名变量，然后退出。下面是本轮验证过的 `parseEnv`（与实验里跑的同一份，只折了一行长代码）：

```js
import { existsSync, statSync } from 'node:fs';

export function parseEnv(env) {
  const errors = [];
  const bad = (name, why) => errors.push({ name, why });
  const out = {};

  const port = env.PORT;
  if (port === undefined) out.PORT = 8787;
  else if (!/^\d+$/.test(port.trim())) {
    bad('PORT', `须为 1..65535 的纯数字，收到 "${port}"`);
  } else if (+port < 1 || +port > 65535) {
    bad('PORT', `须为 1..65535，收到 ${port}`);
  } else out.PORT = +port;

  const inst = env.HONGXIAN_INSTANCE;
  if (inst === undefined) out.INSTANCE = 'localhost';
  else if (!/^[a-zA-Z0-9.-]{1,253}$/.test(inst)) {
    bad('HONGXIAN_INSTANCE', `只填裸域名，收到 "${inst}"`);
  } else out.INSTANCE = inst.toLowerCase();

  const rawFlag = env.HONGXIAN_REQUIRE_PUBLISH_VERIFICATION;
  const flag = (rawFlag ?? 'auto').trim().toLowerCase();
  if (!['auto', '0', '1'].includes(flag)) {
    bad(
      'HONGXIAN_REQUIRE_PUBLISH_VERIFICATION',
      `只接受 auto/0/1，收到 "${rawFlag}"`,
    );
  } else out.REQUIRE_FLAG = flag;

  const rawKey = env.RESEND_API_KEY;
  if (rawKey !== undefined && rawKey.trim() === '') {
    bad('RESEND_API_KEY', '是空白字符串；要禁用请删掉这个变量');
  } else out.RESEND_API_KEY = (rawKey ?? '').trim();

  const base = env.HONGXIAN_PUBLISH_VERIFY_BASE;
  if (base === undefined) out.VERIFY_BASE = null;
  else if (!/^https:\/\/[^\s]+$/.test(base.trim())) {
    bad('HONGXIAN_PUBLISH_VERIFY_BASE', `须为 https 完整地址，收到 "${base}"`);
  } else out.VERIFY_BASE = base.trim();

  const dir = env.HONGXIAN_SERVER_DATA;
  if (dir === undefined) out.DATA_DIR = './data';
  else if (dir.trim() === '') {
    bad('HONGXIAN_SERVER_DATA', '为空字符串；请写具体目录');
  } else if (existsSync(dir) && !statSync(dir).isDirectory()) {
    bad('HONGXIAN_SERVER_DATA', `已存在但不是目录：${dir}`);
  } else out.DATA_DIR = dir;

  return { ok: errors.length === 0, config: out, errors };
}
```

拿前面实测的 27 个坏值（8 个 PORT、10 个开关组合、4 个 INSTANCE、2 个 DATA_DIR、3 个 VERIFY_BASE）逐个喂给 `parseEnv`，另外挑 4 个合法写法做对照：

```text
total 27  rejected 21  normalized 6  acceptedAsIs 0  validOK 4 / 4
```

21 个直接拒绝，报错长这样：`PORT: 须为 1..65535 的纯数字，收到 "1e3"`；`HONGXIAN_REQUIRE_PUBLISH_VERIFICATION: 只接受 auto/0/1，收到 "true"`；`HONGXIAN_SERVER_DATA: 已存在但不是目录：C:/Windows/win.ini`。剩下 6 个是规范化后放行：`" 1"` 去空格成 `1`（有无 KEY 各一条），`AUTO` 转小写（同样两条），`Hongxian.dev` 转小写，带空格的 `VERIFY_BASE` 去空格，共 6 条，与日志一致。

这组检查除 `existsSync` 与 `statSync` 两次只读系统调用外都是纯函数，不联网、不读数据目录内容；接进服务入口时放在 `new ServerStore` 之前，按 `ok` 决定是否继续，把 `errors` 一次性打印后 `process.exit(1)` 即可。

要诚实说明边界：这 27 个坏值就是本轮实测发现的失败输入，解析器是照着它们写的对照实现，所以 21/21 与 4/4 只能说明这份清单能被完全覆盖，不是对所有配置错误的普适证明。`parseEnv` 目前只在临时目录验证过，没有接进仓库的服务入口；接入时记得在 `new ServerStore()` 之前调用，别让建目录先跑。

最后是两条老问题，这次实验又碰上了：`??` 不挡空串，逻辑或回退不挡 0，字符串三目不认布尔。环境变量和 HTTP 请求体、协议信封一样，是进程的输入边界；在边界上省掉的校验，会在半小时后的 stderr 里加倍还回来。
