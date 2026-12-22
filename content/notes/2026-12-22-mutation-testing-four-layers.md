---
title: 改坏 24 处代码，四层测试各抓到几处
date: 2026-12-22
summary: 向红线服务端与月老的 24 处关键判断逐行注入单点故障：单测拦 20 个、服务端 E2E 拦 2 个、MCP E2E 拦 3 个、宿主冒烟拦 2 个，2 个变体穿过全部四层。附变异脚本、逐项失败数与两处漏网的现场探针。
tags: 变异测试, 软件测试, Node.js, 实测
---

前十篇量过 npm 发布判据、匹配卡加解密、退出码、MCP 冷启动、安装体积、版本漂移、信封校验、路径逃逸、并发写与工具清单 token。这一篇换个问法：当 `npm run verify` 全绿时，单测、服务端 E2E、MCP E2E、宿主冒烟这四层到底各自守住了什么？做法是变异测试——把服务端与月老里的 24 处关键判断逐行改坏，看哪一层亮红灯。第七篇《消息信封校验》比的是「校验怎么写」，这篇比的是「校验被拿掉时，测试能不能发现」。

## 先说结论

对仓库 HEAD `fe4e343` 的隔离副本逐项注入 24 个单点故障，每次只改一处、只改一行，构建后跑全部四套。结果按变体类型拆开：

| 测试层 | 基线规模 | 服务端负向 20 | 服务端主流程 2 | 协议面 2 | 合计 |
|---|---|---|---|---|---|
| 单测（vitest） | 32 文件 384 项 | 18 | 2 | 0 | 20 / 24 |
| 服务端 E2E | 21 项 | 0 | 2 | 0 | 2 / 24 |
| MCP E2E | 125 项 | 0 | 1 | 2 | 3 / 24 |
| 宿主冒烟 | 21 项 | 0 | 0 | 2 | 2 / 24 |

四层去重后拦住 22 / 24，只有 2 个变体穿过全部四层：**S01（删掉注册时的 `opaque_id` 指纹绑定）与 S13（删掉发码的同 IP 每小时 10 次限速）**。20 个「把负向防线拿掉」的服务端变体里，单测拦下 18 个，服务端 E2E、MCP E2E、宿主冒烟全部是 0。这不是说 E2E 没用——另外 2 个主流程变体（S21 投递回执改成 `false`、S22 广场池恒返回空）两套 E2E 都抓到了；但负向边界的失败信号，几乎只在最便宜的单测层出现。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　24 个单点故障：四层测试各拦住几个</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">2026-12-22 实测，HEAD fe4e343；每组满分 24，条长按 16px / 个等比</text>
  <line x1="200" y1="64" x2="200" y2="272" stroke="#E7E1D6" stroke-width="1"/>
  <text x="24" y="87" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">单测 384 项</text>
  <rect x="200" y="72" width="320" height="20" rx="3" fill="#C8102E"/>
  <text x="528" y="87" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">20 / 24</text>
  <text x="24" y="121" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">服务端 E2E 21 项</text>
  <rect x="200" y="106" width="32" height="20" rx="3" fill="#F08200"/>
  <text x="240" y="121" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">2 / 24</text>
  <text x="24" y="155" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">MCP E2E 125 项</text>
  <rect x="200" y="140" width="48" height="20" rx="3" fill="#F08200"/>
  <text x="256" y="155" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">3 / 24</text>
  <text x="24" y="189" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">宿主冒烟 21 项</text>
  <rect x="200" y="174" width="32" height="20" rx="3" fill="#F08200"/>
  <text x="240" y="189" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">2 / 24</text>
  <text x="24" y="223" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">四层去重合计</text>
  <rect x="200" y="208" width="352" height="20" rx="3" fill="#1F2937"/>
  <text x="560" y="223" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">22 / 24</text>
  <text x="24" y="257" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#A60F26">全层漏网</text>
  <rect x="200" y="242" width="32" height="20" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="240" y="257" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#A60F26">2 / 24（S01、S13）</text>
  <text x="200" y="288" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">0</text>
  <text x="392" y="288" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">12</text>
  <text x="584" y="288" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">24</text>
</svg>
:::

## 实验现场

隔离副本放在 `%TEMP%`，源码拷自 HEAD `fe4e343`，`node_modules` 用目录联接指回原仓库；每个变体只对一份 `.ts` 做一次字符串替换，替换前断言目标串恰好出现 1 次，构建后顺序跑四套，跑完还原并重建。机器 win32 x64，Node v24.14.0，时间 2026-12-22。基线先在副本里跑一遍确认可观：单测 32 文件 384/384，服务端 E2E 21/21，MCP E2E 125/125，宿主冒烟 21/21，与原仓库基线一致。

24 个变体逐个跑完合计 514.7 秒，平均每个 21.4 秒；中位数：`tsc` 构建 1.39 秒，单测 9.72 秒，服务端 E2E 0.64 秒，MCP E2E 9.53 秒，宿主冒烟 0.52 秒。判定只读子进程退出码与汇总计数，不经过 shell 管道，避开第三篇里 `| tail` 把失败退出码换成 0 的老坑。

改坏的 24 处分布：`packages/server/src/app.ts` 21 处（19 处负向防线 + S21、S22 两处主流程）、`packages/server/src/auth.ts` 1 处（S02 验签恒真）、`packages/mcp/src/server.ts` 2 处（M01 少注册 1 个工具、M02 少注册 1 条 prompt）。全部是单行替换，例如把重复注册的 `if (store.getIdentity(opaque_id)) {` 改成 `if (false) {`，把发码冷却的 `< PUBLISH_OTP_COOLDOWN_SEC * 1000` 改成 `< -1`。

## 24 个变体逐项结果

格内数字是该项失败的测试数，`—` 表示全过。S01、S13 四层全是 `—`。

| 编号 | 改坏的一处 | 单测 | 服 E2E | MCP E2E | 冒烟 |
|---|---|---|---|---|---|
| S01 | 注册不校验指纹绑定 | — | — | — | — |
| S02 | 认证验签恒为真 | 5 | — | — | — |
| S03 | 重复注册不返 409 | 1 | — | — | — |
| S04 | 贴卡不校验 owner | 1 | — | — | — |
| S05 | 贴卡验签失败仍收 | 1 | — | — | — |
| S06 | 广场收 match_card | 1 | — | — | — |
| S07 | 过期卡可进池 | 1 | — | — | — |
| S08 | 取消卡 TTL 封顶 | 1 | — | — | — |
| S09 | 跨实例投递放行 | 1 | — | — | — |
| S10 | 同 card_id 重复收 | 1 | — | — | — |
| S11 | 取消每日投递上限 | 1 | — | — | — |
| S12 | 举报即断失效 | 2 | — | — | — |
| S13 | 取消发码 IP 限速 | — | — | — | — |
| S14 | 取消发码 60 秒冷却 | 1 | — | — | — |
| S15 | 验证码错满不作废 | 1 | — | — | — |
| S16 | 许可码可重复认领 | 1 | — | — | — |
| S17 | 一邮箱绑多身份 | 1 | — | — | — |
| S18 | 允许举报自己 | 1 | — | — | — |
| S19 | 举报理由不校验 | 1 | — | — | — |
| S20 | 举报阻断变单向 | 3 | — | — | — |
| S21 | 投递回执改 false | 2 | 1 | — | — |
| S22 | 广场池恒返回空 | 2 | 2† | 4† | — |
| M01 | 少注册 interview | — | — | 11† | 4 |
| M02 | 少注册 1 条 prompt | — | — | 1‡ | 1 |

† 失败若干项后脚本抛异常中止，没打印汇总；‡ 打印 124/125 后在进程退出阶段触发 libuv 断言（退出码 3221226505）。S20 除「双向闭合」外还连带失败「数据面不留明表」与「幂等」两项，因为单向阻断让阻断文件只剩一条，两项断言都依赖那个双边结构。

## 主流程改坏：E2E 的灯会亮

S21 把信箱投递成功响应的 `entered_mailbox: true` 改成 `false`，单测 2 项失败，服务端 E2E 输出一行 `✗ 投递 201 + 已入信箱 —— {"id":"…","entered_mailbox":false}`，20/21；MCP E2E 125 项照旧全过，说明它没断言这个字段。S22 把广场池 `items` 改成空数组：单测 2 项失败，服务端 E2E 先报 `池中一张卡`、`响应无 key_l1` 两项失败，随后在取 `payload_L1` 时抛 `TypeError` 中止；MCP E2E 报 4 项失败（轮廓、内容、协商公钥等）后也在取 `card_id` 时中止。

这两处证明 E2E 对「主流程断了」很敏感。但在另外 20 个负向变体上，服务端 E2E 与 MCP E2E 合计抓到 0 个。看两段代码就能理解：服务端 E2E 的「未认证拉取 401」请求完全没带认证头，`verifyAuthHeader` 第一行就返回「缺少认证头」，永远走不到被 S02 改坏的验签那一行；MCP E2E 的「举报事由必须取自受控枚举」在 S19 删掉服务端枚举校验后照旧通过，因为请求在到达服务端之前已被客户端或工具入参拦下。**E2E 用真实客户端和合法数据走通主流程，这既是它的长处，也是它对负向防线失明的根因。**

## 漏网一：S01 的夹具到不了被删的那一行

`packages/server/test/api.test.ts` 里有一条名字很硬核的断言：「opaque_id 与 sig_public 指纹不匹配 → 400（协议 §7 绑定）」。但它的请求体是 `opaque_id: 'bogus-opaque'`、`kx_public: 'k'`——两个都过不了入口的形状校验（`opaque_id`、`sig_public`、`kx_public` 都必须是 32 字节材料的 base64），所以在指纹绑定那行之前就被 400 挡下。把绑定判断直接删掉，这条断言照样绿：单测输出 `Test Files 32 passed (32)`、`Tests 384 passed (384)`，其余三套也全过。

用形状合法的请求重打一次就原形毕露。探针用随机 32 字节的 base64 当 `opaque_id`（不是该公钥的 SHA-256 指纹），`kx_public` 用合法公钥，签名由对应私钥完成：

探针输出（长的 opaque_id 值已用 `…` 截短）：

```
原版    status=400
        {"error":"opaque_id 必须等于 sig_public 的 SHA-256 指纹…"}
变异版  status=201
        {"opaque_id":"Hp7SOZjCk…","registered":true}
```

同一条夹具把 `kx_public` 换成合法值后，原版会停在指纹绑定这一行报错，变异版则直接放行，测试才算真正测到它。教训很朴素：**断言只看到 400，没看到是哪一个 400**；写「某道检查拦住」的用例，夹具必须先通过前面所有检查，否则测的是上一道门。

## 漏网二：S13 的 IP 限速没有任何测试

`packages/schema/src/publish.ts` 里写着 `PUBLISH_OTP_PER_IP_PER_HOUR = 10`，`app.ts` 的 `bumpIp` 按 IP 哈希维护一小时的滑动窗口。单测里能看到同邮箱 60 秒冷却的用例，但把 IP 限速判断整个删掉后，384 项单测与三套 E2E 全绿——没有任何一条测试打到这一道。

探针用同一份代码起 `createApp`（挂假 mailer），从同一个 `X-Forwarded-For: 203.0.113.7` 连发 12 次 `POST /v2/publish/otp`，每次换 nonce 与邮箱，避开同 nonce 与同邮箱的其它限制：

探针输出（节选）：

```
原版    201×10，第 11、12 次 429，mailerSent=10
        第 11 次 error=这个网络一小时内的发码次数已到上限，请稍后再试。
              code=publish_rate_limited
变异版  201×12（全部放行），mailerSent=12
```

两处漏网都在测试侧：S01 有测试，但夹具到不了被删的那一行；S13 根本没有打到 IP 限速的用例。补法也很直接：S01 换形状合法的夹具并断言错误文本；S13 用不同 nonce、不同邮箱、同一 XFF 发 11 次，断言第 11 次 429 且 mailer 只被调 10 次。

:::raw
<svg viewBox="0 0 680 344" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　两个漏网变体的现场探针：改坏后四套测试仍全绿</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">请求直接打 createApp，不经过客户端；每组上为原版、下为变异版</text>
  <text x="24" y="82" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">S01　删掉注册指纹绑定后，换一个形状合法的错配 opaque_id</text>
  <text x="24" y="106" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">原版</text>
  <rect x="88" y="90" width="88" height="24" rx="3" fill="#1F2937"/>
  <text x="132" y="107" font-family="ui-monospace,Consolas,monospace" font-size="11.5" text-anchor="middle" fill="#FDFBF7">HTTP 400</text>
  <text x="190" y="107" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">opaque_id 必须等于 sig_public 的 SHA-256 指纹（协议 §7）</text>
  <text x="24" y="138" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">变异版</text>
  <rect x="88" y="122" width="88" height="24" rx="3" fill="#C8102E"/>
  <text x="132" y="139" font-family="ui-monospace,Consolas,monospace" font-size="11.5" text-anchor="middle" fill="#FDFBF7">HTTP 201</text>
  <text x="190" y="139" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#A60F26">registered: true（错配公钥注册成功）</text>
  <line x1="24" y1="160" x2="656" y2="160" stroke="#E7E1D6" stroke-width="1"/>
  <text x="24" y="184" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">S13　取消同 IP 每小时 10 次限速后，同一 XFF 连发 12 次发码</text>
  <text x="24" y="211" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">原版</text>
  <rect x="96" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="118" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="140" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="162" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="184" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="206" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="228" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="250" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="272" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="294" y="196" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="316" y="196" width="18" height="18" rx="2" fill="#F08200"/>
  <rect x="338" y="196" width="18" height="18" rx="2" fill="#F08200"/>
  <text x="372" y="211" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">201×10 → 429×2</text>
  <text x="24" y="243" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">变异版</text>
  <rect x="96" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="118" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="140" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="162" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="184" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="206" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="228" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="250" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="272" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="294" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="316" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <rect x="338" y="228" width="18" height="18" rx="2" fill="#C8102E"/>
  <text x="372" y="243" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#A60F26">201×12（全部放行）</text>
  <rect x="96" y="266" width="10" height="10" rx="2" fill="#C8102E"/>
  <text x="112" y="275" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">201 已发码</text>
  <rect x="190" y="266" width="10" height="10" rx="2" fill="#F08200"/>
  <text x="206" y="275" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">429 已限速</text>
  <text x="24" y="302" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">探针直接调用 createApp：S01 的 opaque_id 是随机 32 字节的 base64（形状合法但非公钥指纹）；</text>
  <text x="24" y="326" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">S13 每次换 nonce 与邮箱，避开同 nonce 次数、同邮箱冷却与每日上限，只留 IP 限速这一道。</text>
</svg>
:::

## 单测与 E2E 各守什么

把 24 个变体按「谁抓到」归并：仅单测抓到 18 个，单测 + 服务端 E2E 抓到 1 个（S21），单测 + 两套 E2E 抓到 1 个（S22），MCP E2E + 宿主冒烟抓到 2 个（M01 少注册工具、M02 少注册 prompt），四层全绿 2 个。**在这 24 个样本里，没有任何一个变体只被 E2E 抓到**——E2E 抓到的 3 个，单测或宿主冒烟也都抓到了。

协议面的两个变体说明另一件事：单测不检查 `tools/list` 数量和 `prompts/list` 条数（缺 1 个工具、缺 1 条 prompt，384 项单测全绿），而宿主冒烟直接断言「21 件工具」「8 条指引」，少 1 个工具就掉到 17/21，少 1 条 prompt 掉到 20/21。MCP E2E 也抓到了这两个，其中 M01 在连续 11 项失败后抛 `MCP error -32602: Tool interview not found` 中止，M02 打印 124/125 后在进程退出时触发 libuv 断言。

所以四层不是互为备份的同一张网：单测守分支与边界，服务端 E2E 与 MCP E2E 守主流程连通，宿主冒烟守 stdio 协议面的数量与形状。E2E 并非多余——启动、端口、依赖解析、真实子进程握手这些只有它们会碰到，本次 24 个变体没往那些地方改；但拿 E2E 替代单测去守边界，等于主动放弃 20 个负向变体里的 18 个红灯。

:::raw
<svg viewBox="0 0 680 260" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　24 个变体的捕获归属：18 个只有单测抓到</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">每格 1 个变体，按捕获组合分组排列，不是编号顺序</text>
  <rect x="24" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="46" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="68" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="90" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="112" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="134" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="156" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="178" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="200" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="222" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="244" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="266" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="288" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="310" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="332" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="354" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="376" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="398" y="86" width="18" height="18" rx="3" fill="#C8102E"/>
  <rect x="420" y="86" width="18" height="18" rx="3" fill="#A60F26"/>
  <rect x="442" y="86" width="18" height="18" rx="3" fill="#F08200"/>
  <rect x="464" y="86" width="18" height="18" rx="3" fill="#1F2937"/>
  <rect x="486" y="86" width="18" height="18" rx="3" fill="#1F2937"/>
  <rect x="508" y="86" width="18" height="18" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <rect x="530" y="86" width="18" height="18" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <rect x="24" y="132" width="12" height="12" rx="2" fill="#C8102E"/>
  <text x="44" y="143" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">仅单测抓到：18 个（S02–S12、S14–S20）</text>
  <rect x="24" y="158" width="12" height="12" rx="2" fill="#A60F26"/>
  <text x="44" y="169" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">单测 + 服务端 E2E：1 个（S21）</text>
  <rect x="24" y="184" width="12" height="12" rx="2" fill="#F08200"/>
  <text x="44" y="195" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">单测 + 两套 E2E：1 个（S22）</text>
  <rect x="360" y="132" width="12" height="12" rx="2" fill="#1F2937"/>
  <text x="380" y="143" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">MCP E2E + 冒烟：2 个（M01、M02）</text>
  <rect x="360" y="158" width="12" height="12" rx="2" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="380" y="169" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#A60F26">四层全绿：2 个（S01、S13）</text>
  <text x="24" y="228" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">E2E 抓到的 3 个变体，单测或宿主冒烟也抓到了；本次样本里没有只被 E2E 抓到的变体。</text>
  <text x="24" y="246" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">单测 384 项覆盖 20 个；两处漏网都是测试侧缺口，原版实现本身是好的。</text>
</svg>
:::

## 可直接抄走的脚本

下面脚本从仓库根执行，把一处判断改坏、构建、跑四套、在 `finally` 里还原并重建。约 23 秒一个变体。若进程中途被杀，源文件可能停在变异状态，`git checkout -- packages/server/src/app.ts` 即可。本次在临时副本实跑的是 S03：

```js
// mutate-once.mjs —— 从仓库根跑：node mutate-once.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const M = {
  file: 'packages/server/src/app.ts',
  find: 'if (store.getIdentity(opaque_id)) {',
  repl: 'if (false) {',
  build: 'packages/server/tsconfig.json',
};
const S = [
  ['unit', 'node_modules/vitest/vitest.mjs', ['run']],
  ['server-e2e', 'packages/server/e2e/run-e2e.mjs', []],
  ['mcp-e2e', 'packages/mcp/e2e/run-e2e.mjs', []],
  ['smoke', 'packages/mcp/e2e/host-smoke.mjs', []],
];
const orig = readFileSync(M.file, 'utf8');
if (orig.split(M.find).length - 1 !== 1) {
  throw new Error('变异锚点必须恰好出现 1 次');
}
const run = (bin, args) => spawnSync(process.execPath, [bin, ...args], {
  encoding: 'utf8', timeout: 180000,
});
const sum = (t) => (t.match(/Tests\s+.*/) || [''])[0].trim()
  || (t.match(/完成：\d+\/\d+/) || [''])[0];
try {
  writeFileSync(M.file, orig.replace(M.find, M.repl));
  const b = run('node_modules/typescript/bin/tsc', ['-p', M.build]);
  console.log('build', b.status);
  if (b.status !== 0) process.exit(1);
  for (const [name, bin, args] of S) {
    const r = run(bin, args);
    const out = (r.stdout || '') + (r.stderr || '');
    console.log(name, 'exit=' + r.status, sum(out));
  }
} finally {
  writeFileSync(M.file, orig);
  run('node_modules/typescript/bin/tsc', ['-p', M.build]);
}
```

实跑输出（S03，重复注册不再返回 409）：

```
$ node mutate-once.mjs
build 0
unit exit=1 Tests  1 failed | 383 passed (384)
server-e2e exit=0 完成：21/21
mcp-e2e exit=0 完成：125/125
smoke exit=0 完成：21/21
```

## 边界与没做的事

这是 24 个手工挑的判断点，不是覆盖率报告，也没有做等价变异判定：改一处后测试全绿，可能是测试漏了，也可能是语义等价（本次两处漏网都用探针确认了语义不等价：原版 400 / 201 与 10+2 次限速都真实变化）。只改了 `app.ts`、`auth.ts`、`mcp/server.ts` 三个文件，没碰 `store.ts` 与 schema 包；单测、E2E、冒烟均在 win32 x64 / Node v24.14.0 上跑，没在 Linux 复测；官网校验 `verify:web` 的 76 项与服务端、月老源码无关，没有纳入。S01、S13 两处缺口与对应补法已记录，本次只做测量，未改仓库里的测试代码。
