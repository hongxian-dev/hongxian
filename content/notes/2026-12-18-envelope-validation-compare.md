---
title: 消息信封校验：4 种写法实测横评
date: 2026-12-18
summary: 消息信封进服务端前要过结构校验、验签与指纹绑定三道关。用 16 个用例和交错计时横评 4 种写法：只解析、手写浅守卫、zod、完整链路，附可抄走的校验入口和未知字段被静默剥离的实测发现。
tags: 输入校验, zod, 协议, 实测
---

前六篇量过 npm 发布判据、匹配卡签发开销、退出码判定、MCP 启动耗时、安装体积与版本号漂移。这一篇回到消息入口：一封消息信封送到服务端，要过 JSON 解析、结构校验、Ed25519 验签、指纹绑定几道关。结构校验这一环常有人主张用手写守卫替掉 zod——「就几个字段，zod 太重」。这次用一封真实签名的 736 字节信封、16 个用例和交错计时，把这四种写法放在同一张表上比。

## 先说结论

| 方案 | 实测结果（16 例 / 7 轮交错计时） | 结论 |
|---|---|---|
| A 只 `JSON.parse` | 放行 15 例，只拦住非 JSON 文本；中位 2.2µs | 不构成校验 |
| B 手写浅守卫 | 10 个结构坏例只拦 6 个，三处同坏只报第一处；中位 2.4µs | 省约 19µs，漏 4 类 |
| C zod `safeParse` | 10/10 结构坏例全拦，一次报全部字段路径；中位 21.0µs | 结构校验单点真源 |
| D C + 验签 + 指纹绑定 | 合法与 2 个带未知字段的放行，12 个坏例全拒；中位 2.459ms | 服务端实际链路 |

:::raw
<svg viewBox="0 0 680 270" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　一枚 736 字节信封的入站校验链与每步耗时</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">2026-12-18 实测，Node v24.14.0 / zod 3.25.76，7 轮交错计时取中位数</text>
  <rect x="24" y="72" width="146" height="104" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="36" y="94" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">JSON.parse</text>
  <text x="36" y="116" font-family="ui-monospace,Consolas,monospace" font-size="13" font-weight="700" fill="#C8102E">2.2µs</text>
  <text x="36" y="138" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">非 JSON 抛异常</text>
  <text x="36" y="156" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">除此外不拦</text>
  <text x="179" y="130" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="14" fill="#6B7280">→</text>
  <rect x="186" y="72" width="146" height="104" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="198" y="94" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">safeParse</text>
  <text x="198" y="116" font-family="ui-monospace,Consolas,monospace" font-size="13" font-weight="700" fill="#C8102E">21.0µs</text>
  <text x="198" y="138" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">10/10 坏例全拦</text>
  <text x="198" y="156" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">未知字段被剥离</text>
  <text x="341" y="130" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="14" fill="#6B7280">→</text>
  <rect x="348" y="72" width="146" height="104" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="360" y="94" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">Ed25519 验签</text>
  <text x="360" y="116" font-family="ui-monospace,Consolas,monospace" font-size="13" font-weight="700" fill="#C8102E">2.288ms</text>
  <text x="360" y="138" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">zod 仅占其 0.92%</text>
  <text x="360" y="156" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">签名不过整封拒</text>
  <text x="503" y="130" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="14" fill="#6B7280">→</text>
  <rect x="510" y="72" width="146" height="104" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="522" y="94" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">指纹绑定</text>
  <text x="522" y="116" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#6B7280">owner_key_id =</text>
  <text x="522" y="133" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#6B7280">SHA-256(pub)</text>
  <text x="522" y="156" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">冒名签封在此被拒</text>
  <text x="24" y="206" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">整条 D 链路中位 2.459ms，大头全在验签；zod 约是 JSON.parse 的 9.62 倍，但只占验签的 0.92%。</text>
  <text x="24" y="228" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">用约 19µs 的差价换 4 类坏例漏检与单条报错，不划算。</text>
  <text x="24" y="252" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">node .workbuddy/tmp/bench-envelope-validation.mjs bench</text>
</svg>
:::

实验不在 HTTP 层做，也没有启动服务：脚本现场生成一对 Ed25519 密钥，按 Schema 拼出符合协议的 meta 与 payload，对 `canonicalBytes({ meta, payload })` 得到的规范化字节签名，再 `JSON.stringify` 成 736 字节文本。四把探针拿到的是同一份字符串，同一进程内交替运行，避免网络与调度噪声混进来。实测环境：Windows 10.0.26300 x64，Node v24.14.0，zod 3.25.76，仓库 HEAD `2f01477`，2026-12-18 当天串行执行。脚本放在 `.workbuddy/tmp/bench-envelope-validation.mjs`（临时文件，未入库）。读表时留意：A 与 B 只做结构检查、不验签，C 是服务端第一道结构闸，D 才是完整入站链路；四者真正的差别不在快慢，而在拦得住谁、报得出问题在哪个字段。

## 逐例实测：谁能拦、拦在哪

16 个用例分四类：1 个合法信封、2 个塞了未知字段的信封、10 个结构坏例、2 个结构合法但过不了真实性的（冒名与篡改）、1 个非 JSON 文本。先看几段原样输出：

```
$ node .workbuddy/tmp/bench-envelope-validation.mjs cases
信封 JSON 字节数: 736
no_signature: C=["signature"] | D=["signature"]
short_owner_key_id: C=["meta.owner_key_id"] | D=["meta.owner_key_id"]
string_depth: C=["meta.depth"] | D=["meta.depth"]
multi_bad: C=["meta.msg_type","payload.ct","signature"]
foreign_owner_id: C=通过 | D={"stage":"bind"}
tampered_payload: C=通过 | D={"stage":"verify"}
```

完整判定按版面整理成下表（放行＝没拦住，拒＝拦住）：

| 用例 | A 只解析 | B 手写守卫 | C zod | D 完整链路 |
|---|---|---|---|---|
| 合法原样 | 放行 | 放行 | 放行 | 放行 |
| 顶层加未知字段 | 放行 | 放行 | 放行 | 放行 |
| meta 加未知字段 | 放行 | 放行 | 放行 | 放行 |
| 缺 signature | 放行 | 拒 | 拒 | 拒（结构） |
| signature 为空串 | 放行 | 拒 | 拒 | 拒（结构） |
| msg_type 非法 | 放行 | 拒 | 拒 | 拒（结构） |
| payload.ct 为空 | 放行 | 拒 | 拒 | 拒（结构） |
| 顶层是数组 | 放行 | 拒 | 拒 | 拒（结构） |
| 三处同时坏 | 放行 | 拒（只报 1 处） | 拒（报 3 项） | 拒（结构） |
| owner_key_id 太短 | 放行 | 放行 | 拒 | 拒（结构） |
| card_id 非 UUIDv7 | 放行 | 放行 | 拒 | 拒（结构） |
| payload.nonce 为数字 | 放行 | 放行 | 拒 | 拒（结构） |
| meta.depth 为字符串 | 放行 | 放行 | 拒 | 拒（结构） |
| owner_key_id 冒名 | 放行 | 放行 | 放行 | 拒（绑定） |
| 篡改 payload.ct | 放行 | 放行 | 放行 | 拒（验签） |
| 非 JSON 文本 | 抛异常 | 抛异常 | 抛异常 | 抛异常 |

B 拦住的 6 个结构坏例，全是「顶层缺字段、类型不对、空串」级别；漏掉的 4 个恰好是「存在且类型对、但值不合法」：`owner_key_id` 只有 4 个 base64 字符（要求 32 字节指纹）、`card_id` 是 UUIDv4（要求 v7）、`nonce` 写成数字 123、`depth` 写成字符串 `"deep"`。手写守卫每处只写了 `typeof` 与非空判断，这 4 类全部放行。三处同时坏时，B 在第一个检查点 `msg_type` 就返回，只报 1 处；zod 一次返回 `meta.msg_type`、`payload.ct`、`signature` 三条路径。

把 B 的检查项摊开看，它只问了六件事：顶层是不是非数组对象、`meta` 在不在、`msg_type` 在不在 11 类白名单里、`card_id` 与 `owner_key_id` 是不是非空字符串、`payload` 是不是对象且 `ct` 是非空字符串、`signature` 是不是非空字符串。它没有问 `card_id` 的版本位、没有把 base64 解回字节数长度、没有看 `nonce` 与 `depth` 的嵌套类型，也没有看 `sig_public`、`kx_public` 是否 32 字节。输出也只有一句短因由，例如 `拒(signature 缺失)`、`拒(msg_type 非法)`、`拒(payload.ct 为空)`、`拒(不是对象)`；zod 则回到字段路径，`short_owner_key_id` 定位到 `meta.owner_key_id`，`string_depth` 定位到 `meta.depth`，排查时不用再猜是哪个字段坏了。

这 10 个结构坏例不是随手编的，每个都踩在 Schema 的真实约束上：`signature` 非空（`z.string().min(1)`）；`msg_type` 必须属于 11 类消息白名单；`owner_key_id` 是 32 字节指纹的 base64（`isBase64OfLength` 还会要求往返编码一致）；`card_id` 必须 UUIDv7（时间有序的 opaque ID）；`payload.nonce` 是字符串，空串表示整块是 sealed box；`payload.ct` 至少 1 个字符；`meta.depth` 是对象 `{interview_rounds, completeness, model_tier}`；顶层必须是对象。手写守卫只覆盖了其中「非空与非数组」这一半。

C 也有盲区：冒名和篡改两例的结构完全合法，zod 全部放行。这两类要靠 D 的后续两步拦住——服务端 `packages/server/src/app.ts` 的 `/v2/mailbox/:address` 正按这个顺序排：先 `MsgEnvelope.safeParse`，再 `verifyMsgSignature`，最后比对 `owner_key_id === keyIdOf(sig_public)`。所以「zod 通过」不等于可信，它只是第一道结构闸门。

:::raw
<svg viewBox="0 0 680 540" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　12 个坏信封 × 4 种写法：橙底＝放行（漏检），红底＝拒</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">另 4 例未画：合法、顶层加未知字段、meta 加未知字段三种放行；非 JSON 四种都抛异常</text>
  <text x="304" y="80" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">A 只解析</text>
  <text x="402" y="80" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#6B7280">B 手写守卫</text>
  <text x="500" y="80" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">C zod</text>
  <text x="598" y="80" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#6B7280">D 完整链路</text>
  <text x="30" y="102" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">缺 signature</text>
  <rect x="256" y="86" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="102" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="86" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="402" y="102" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="452" y="86" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="102" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="86" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="102" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="134" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">signature 为空串</text>
  <rect x="256" y="118" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="134" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="118" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="402" y="134" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="452" y="118" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="134" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="118" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="134" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="166" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">msg_type 非法</text>
  <rect x="256" y="150" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="166" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="150" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="402" y="166" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="452" y="150" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="166" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="150" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="166" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="198" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">payload.ct 为空</text>
  <rect x="256" y="182" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="198" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="182" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="402" y="198" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="452" y="182" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="198" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="182" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="198" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="230" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">顶层是数组</text>
  <rect x="256" y="214" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="230" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="214" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="402" y="230" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="452" y="214" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="230" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="214" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="230" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="262" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">三处同时坏（只报 1 处）</text>
  <rect x="256" y="246" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="262" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="246" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="402" y="262" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="452" y="246" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="262" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·3 项</text>
  <rect x="550" y="246" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="262" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="294" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">owner_key_id 太短</text>
  <rect x="256" y="278" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="294" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="278" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="402" y="294" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行·漏</text>
  <rect x="452" y="278" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="294" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="278" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="294" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="326" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">card_id 非 UUIDv7</text>
  <rect x="256" y="310" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="326" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="310" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="402" y="326" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行·漏</text>
  <rect x="452" y="310" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="326" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="310" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="326" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="358" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">payload.nonce 为数字</text>
  <rect x="256" y="342" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="358" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="342" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="402" y="358" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行·漏</text>
  <rect x="452" y="342" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="358" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="342" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="358" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="390" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">meta.depth 为字符串</text>
  <rect x="256" y="374" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="390" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="374" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="402" y="390" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行·漏</text>
  <rect x="452" y="374" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="500" y="390" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒</text>
  <rect x="550" y="374" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="390" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·结构</text>
  <text x="30" y="422" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">owner_key_id 冒名</text>
  <rect x="256" y="406" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="422" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="406" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="402" y="422" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="452" y="406" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="500" y="422" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="550" y="406" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="422" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·绑定</text>
  <text x="30" y="454" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">篡改 payload.ct</text>
  <rect x="256" y="438" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="304" y="454" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="354" y="438" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="402" y="454" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="452" y="438" width="96" height="24" rx="3" fill="#F08200"/>
  <text x="500" y="454" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">放行</text>
  <rect x="550" y="438" width="96" height="24" rx="3" fill="#C8102E"/>
  <text x="598" y="454" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">拒·验签</text>
  <rect x="24" y="480" width="10" height="10" rx="2" fill="#F08200"/>
  <text x="40" y="489" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">放行（漏检）</text>
  <rect x="150" y="480" width="10" height="10" rx="2" fill="#C8102E"/>
  <text x="166" y="489" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">拒（D 列小字标拦截阶段：结构 / 验签 / 绑定）</text>
  <text x="24" y="518" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">B 共拦 6 个结构坏例，漏 4 个「值不合法」；C 拦全 10 个结构坏例，但冒名与篡改要等 D 的后两步</text>
</svg>
:::

## 把 21.0 微秒放回链路里

```
$ node .workbuddy/tmp/bench-envelope-validation.mjs bench
轮数: 7 （交错执行，取中位数）
每轮迭代数:
  onlyParse=2000
  shallowGuard=2000
  zodOnly=2000
  fullPipeline=200
  verifyOnly=200
onlyParse      median=2.2µs      min=1.4µs      max=2.7µs
shallowGuard   median=2.4µs      min=1.7µs      max=3.9µs
zodOnly        median=21.0µs     min=14.0µs     max=33.1µs
fullPipeline   median=2.459ms    min=1.967ms    max=2.492ms
verifyOnly     median=2.288ms    min=2.160ms    max=2.374ms
zod / verify = 0.92%
zod / JSON.parse = 9.62x
```

zod 一次 21.0µs，是单独 `JSON.parse`（2.2µs）的 9.62 倍，但只占同次运行 Ed25519 验签（2.288ms）的 0.92%；整条 D 链路中位 2.459ms，大头在验签。当天重复跑 6 次（每轮 7 次交错），zod 中位数落在 19.0–23.5µs，验签落在 1.945–2.685ms，比值 0.85%–1.01%，量级稳定。

再看绝对差：把 zod 换成手写浅守卫，一封省约 19µs；哪怕每秒收 100 封，也只省 1.9ms/s 的 CPU。代价是 10 个结构坏例漏 4 个，多坏例只能看到第一条。想靠「先校验省 CPU」提速不成立——验签比 zod 贵约 100 倍，真要省应该先谈验签开销的归因（第二篇实测过验签占卡校验 91%），而不是拆掉结构校验。

计时方法上做了两件事防偏差：一是交错执行，每一轮内把五个探针各跑一遍再进入下一轮，不让某个函数独占 JIT 预热窗口；二是取 7 轮中位数而不是平均，打压冷启动尖刺。表里同时给出最小与最大值，zod 的波动区间（14.0–33.1µs）比它相对 JSON.parse 的倍数更值得记住。前一行只跑 `JSON.parse` 与浅守卫的差别只有 0.2µs，在这个量级上两者基本同价，手写守卫换来的速度优势几乎为零。

## 意外：未知字段被静默剥离，验签结果跟着对象走

```
-- 未知字段实验 --
safeParse 成功: true
data 顶层键: meta,payload,signature
data 含 future_field: false
对原始带未知字段对象验签: true
对 safeParse 后的对象验签: true
extra_meta safeParse: true | 原始对象验签: false | 剥离后验签: true
extra_meta 剥离后 meta 含 future_flag: false
```

顶层加 `future_field` 时两种验签都过，不奇怪——签名对象本来就只取 `{meta, payload}`，顶层多出来的键进不了签名。把 `future_flag` 塞进 meta 才有对比：签名是签发时对旧 meta 算的，拿原始带新字段的对象验签得 false，拿 `safeParse` 返回值验签反而得 true——因为 zod 默认把未知键剥离，`data.meta` 里已经没有 `future_flag`。也就是说向前兼容不是「验签宽容」，而是「先剥离再验签」的结果；前提是后续验签用的是 `parsed.data` 而不是原始 JSON。若自己写守卫并直接对原始对象验签，未来版本在 meta 里新增字段，老客户端会整封验签失败。

顺带一个不对称：消息侧 `MsgEnvelope.safeParse` 静默剥离不给告警；卡片侧 `validateEnvelope` 会收集 warnings。实测把一张 696 字节的广场卡在顶层与 meta 各加一个未知字段：

```
clean: ok=true warnings=0 errors=0
with extra top+meta: ok=true warnings=2 errors=0
未知字段已忽略：future_field（协议向前兼容） | 未知字段已忽略：meta.future_flag（协议向前兼容）
```

要审计「谁塞了未来字段」，卡片路径有现成 warnings，消息路径只能自己对比原始键集；不需要审计时可以接受静默剥离，但文档里要写明验签对象是剥离后的值。卡片侧之所以能报警，是 `validateEnvelope` 先逐层扫描顶层与 `meta`、三个密文块里的未知键、写入 warnings 数组并剥离，再把干净对象交给 `safeParse`；消息侧直接调 `MsgEnvelope.safeParse`，少了这一步扫描，换来的是更短的处理路径与更少的分配。

:::raw
<svg viewBox="0 0 680 252" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　meta 里多一个未知字段：验签结果取决于拿哪个对象</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">wire.meta.future_flag = true，签名仍是签发时对旧 meta 算的那一串</text>
  <rect x="24" y="68" width="300" height="136" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="38" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">A　拿原始 JSON 验签</text>
  <text x="38" y="112" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">canonicalBytes({ meta, payload })</text>
  <text x="38" y="130" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">待验字节里包含 future_flag</text>
  <rect x="38" y="146" width="150" height="28" rx="3" fill="#F08200"/>
  <text x="113" y="164" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#FDFBF7">原始对象验签 false</text>
  <text x="38" y="192" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">手写守卫直接验签会走到这里</text>
  <text x="340" y="140" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="16" fill="#6B7280">→</text>
  <rect x="356" y="68" width="300" height="136" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="370" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">B　拿 safeParse 返回值验签</text>
  <text x="370" y="112" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">parsed.data.meta 不含 future_flag</text>
  <text x="370" y="130" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">zod 默认剥离未知键，与签发时一致</text>
  <rect x="370" y="146" width="170" height="28" rx="3" fill="#C8102E"/>
  <text x="455" y="164" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#FDFBF7">剥离后对象验签 true</text>
  <text x="370" y="192" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">服务端 app.ts 用的是 parsed.data</text>
  <text x="24" y="234" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">卡片侧 validateEnvelope 对同样两处未知字段返回 warnings=2；消息侧 safeParse 不告警，只给剥离后的对象</text>
</svg>
:::

## 可直接抄走的校验入口

下面这段就是 D 链路（去掉计时壳），可直接放进校验层或测试：

```js
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import {
  MsgEnvelope, canonicalBytes, fromBase64, toBase64,
} from '@hongxian/schema';

export function checkEnvelopeText(text) {
  let raw;
  try { raw = JSON.parse(text); }
  catch { return { ok: false, stage: 'json' }; }
  const parsed = MsgEnvelope.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      stage: 'schema',
      issues: parsed.error.issues.map(
        (i) => i.path.join('.') || '(root)'),
    };
  }
  const env = parsed.data; // 未知字段已在此剥离
  let sigOk = false;
  try {
    sigOk = ed25519.verify(
      fromBase64(env.signature),
      canonicalBytes({ meta: env.meta, payload: env.payload }),
      fromBase64(env.meta.sig_public),
    );
  } catch { sigOk = false; }
  if (!sigOk) return { ok: false, stage: 'verify' };
  const fp = toBase64(sha256(fromBase64(env.meta.sig_public)));
  if (env.meta.owner_key_id !== fp) {
    return { ok: false, stage: 'bind' };
  }
  return { ok: true, env };
}
```

三条边界先说清：

1. 只针对 `MsgEnvelope` 消息。卡片信封走 `validateEnvelope`（返回 ok / data / errors / warnings），签名对象不同，别混用。
2. `meta.depth` 必须是对象 `{interview_rounds, completeness, model_tier}`，传字符串会被 zod 拒在验签之前，这是 `string_depth` 一例的结论。
3. 计时是单机单进程微基准，绝对值随机器与 JIT 漂移；多次重复的区间已列出，可迁移的是「zod 约为验签的 1%、约为 JSON.parse 的 9 倍」这类比例，以及 10 个结构坏例的拦截差异。未测并发、HTTP 层排队与其他 zod 主版本；也没验证别的运行时上 zod 是否仍默认剥离未知键。

最后补一句口径：这次实测的 B 是「典型手写浅守卫」，只做了存在性与类型判断；如果把 UUIDv7 版本位、base64 往返、嵌套对象类型全部补齐，拦截率当然可以接近 zod，但那就是把 Schema 手抄一遍，后续每加一个字段都要同步维护。单从耗时账算，抄这一遍最多省 19µs，而单进程按 2.459ms 一封推算的串行上限约 407 封/秒（推算值，未做并发压测），瓶颈显然不在校验层。下一篇继续找能现场跑出数字的工程题。
