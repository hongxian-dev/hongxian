---
title: 同一 IP 限 10 次，三种限速窗口实测
date: 2026-12-23
summary: 对真实的发码限速（同一 IP 每小时 10 次）打 6 组请求：整点边界、被拒重试、3 万次冲击、1 万个 IP 灌表，再横评固定窗口、滑动日志、令牌桶的放行数与开销，附验证过的令牌桶实现。
tags: 限速算法, 后端工程, Node.js, 实测
---

第十一篇变异测试里，S13 把发码的同 IP 限速整段删掉，单测 384 项、服务端 E2E 21 项、MCP E2E 125 项、宿主冒烟 21 项没有一项亮红灯。那一篇问的是「测试能不能发现」，这一篇接着问代码本身：`packages/server/src/app.ts` 第 103–111 行的 `bumpIp` 把「同一 IP 每小时 10 次」（`PUBLISH_OTP_PER_IP_PER_HOUR = 10`）写成了内存滑动日志。它到底限住了什么，代价有多大，换成固定窗口或令牌桶会怎样。前六篇分别比过发布判据、信封校验、路径守卫、并发写入、版本漂移与工具清单，没有一篇量过这 12 行。

## 先说结论

对配额 10 次/小时、同一套场景，三种写法的实测结果：

| 写法 | 关键实测 | 结论 |
|---|---|---|
| 固定窗口（按整点切窗） | 边界 70 秒内 20 次放行 20 次；3 万次同键 1.7ms | 最便宜，但整点边界漏 2 倍 |
| 滑动日志（仓库现用） | 边界只放 10 次；3 万次同键 8,864.6ms；每分钟重试 180 分钟一次不放 | 判定准，代价在被拒请求 |
| 令牌桶（容量 10，每小时补 10） | 边界只放 10 次；3 万次同键 2.0ms；每分钟重试第 6 分钟放行 | 最省 CPU，但滑窗峰值可达 19 |

真实服务端上另外量出三件事，都在 `bumpIp` 里：

- **被拒也记账**：`hits.push(now)` 写在判断之前，429 的请求同样留下时间戳。发满 10 次后每分钟重试，180 分钟一次没解封；不重试的对照 IP 第 61 分钟就恢复 201。
- **被拒请求照样进数组**：同一 IP 被拒后连打 30,000 次，总耗时 17.4 秒，六个分段从 1.28 秒涨到 5.44 秒，全部 429。
- **整表清空**：第 110 行在键数超过 10,000 时 `clear()` 整张表。灌入 10,001 个不同 IP（各 1 次，全 201，44.1 秒）后，此前已 429 的两个 IP 再请求都变回 201。

:::raw
<svg viewBox="0 0 680 268" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　整点边界 70 秒内发 20 次：固定窗口放行 20 次</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">配额 10 次/小时；59:50 发 10 次，60:10 再发 10 次；2026-12-23 实测</text>
  <line x1="360" y1="66" x2="360" y2="216" stroke="#C8102E" stroke-width="1" stroke-dasharray="4 4"/>
  <text x="360" y="64" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#C8102E" text-anchor="middle">配额 10</text>
  <text x="24" y="95" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">固定窗口（整点切窗）</text>
  <rect x="190" y="78" width="340" height="22" rx="3" fill="#F08200"/>
  <text x="538" y="94" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">20 次</text>
  <text x="24" y="141" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">滑动日志（仓库现用）</text>
  <rect x="190" y="124" width="170" height="22" rx="3" fill="#C8102E"/>
  <text x="368" y="140" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">10 次</text>
  <text x="24" y="187" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">令牌桶</text>
  <rect x="190" y="170" width="170" height="22" rx="3" fill="#1F2937"/>
  <text x="368" y="186" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">10 次</text>
  <text x="24" y="228" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">只有固定窗口越线：两次突发共放行 20 次，达到配额的 2 倍。</text>
  <text x="24" y="250" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">滑动日志与令牌桶的第二次突发 10 次全部 429。</text>
</svg>
:::

## 实验现场

从 HEAD `9acb1af` 的构建产物 `packages/server/dist/app.js` 导入真实的 `createApp` 与 `ServerStore`，挂一个不发信的假 mailer，把 `Date.now` 换成可拨动的固定时钟；每个请求带唯一 nonce、唯一邮箱，用请求头 `x-forwarded-for` 指定 IP，直接调 `app.request('/v2/publish/otp', …)`。这样避开同 nonce 3 次、同邮箱 60 秒冷却与每日 5 封，只剩待测的 IP 限速。三种窗口算法另写成纯函数，与仓库同样的配额 10 次/小时，跑同一套场景。环境：win32 x64、Node v24.14.0、2026-12-23。没有真实邮件与网络，耗时都不含外网发信。

还要交代三条边界。第一，每次只起一个 `createApp` 实例，限速表在进程内存里，副本之间不共享；仓库预发目前是单容器，多副本下的实际额度本次没有测。第二，固定时钟让同一毫秒内的请求全部落在同一窗口位置，这是最坏情况，真实流量会被时间摊平，但触发条件只需要「一个 IP 在 429 后继续打」。第三，44.1 秒的清表实验包含约两万次小文件写入（每个 201 写 challenge 与载体计数各一个文件），这个耗时不代表纯内存限速器的开销，只能说明灌 1 万个键在真实服务端上是秒级可完成的动作。

## 真实服务端六问

### 一、同 IP 连发 12 次：10 个 201，2 个 429

```
$ node --expose-gc exp1.mjs
"exp1": {
  "counts": { "201": 10, "429": 2 },
  "errs": {
    "10": "这个网络一小时内的发码次数已到上限，请稍后再试。",
    "11": "这个网络一小时内的发码次数已到上限，请稍后再试。"
  }
}
```

前 10 次放行，第 11 与第 12 次返回 429，错误码是 `rateLimited`。限速只在 `bumpIp` 返回值大于 10 时触发，与文档写的「10 次/小时」一致。

### 二、整点边界：70 秒内 20 次，只放 10 次

```
# 时钟拨到整点前 10 秒发 10 次，再拨到整点后 10 秒发 10 次
"exp2": {
  "beforeBoundary": { "201": 10 },
  "afterBoundary": { "429": 10 }
}
```

滑动窗口不认整点。第二次突发在整点后 10 秒，窗口起点是 59 分钟前，第一批 10 条还在窗口里，加上新的一条满 11，全部 429。这是三种写法里判定最严的一种。

### 三、被拒请求也记账：每分钟重试 180 次，一次没解封

三个 IP 在同一时刻各发满 10 次。A 组之后每分钟重试一次；B 组不重试，直到第 61 分钟才再请求；C 组第 61 分钟才第一次请求：

```
{ "ctrl61": 201, "retryGroupAtMinute61": 429, "freshIpAtMinute61": 201 }
"exp3": { "retryCounts": { "429": 180 }, "firstAllowedMinute": null }
```

B 与 C 都是 201，只有 A 是 429，并且连续 180 分钟 180 次全部 429。原因在第 107–108 行：先 `filter` 旧时间戳，再 `push(now)`，最后返回数组长度，被拒的那次已经写进了窗口。每分钟试一次，窗口里就始终躺着约 60 条被拒记录，远大于 10。按这个机制推演：间隔 5 分钟是 12 条、1 分钟是 60 条，都会把窗口顶在 10 以上；只有把间隔拉到 6 分钟以上，窗口内的记录才可能回落到 10 条以内。也就是说，客户端越着急重试，解封越晚。

### 四、3 万次被拒的 CPU 与内存账

同一 IP 发满 10 次后，冻结时钟连打 30,000 次，每 5,000 次记一段：

```
"exp4": {
  "n": 30000, "statuses": [429], "totalMs": 17432.6,
  "blockMs": [1282.9, 1535.8, 2039.6, 2886.8, 4250.9, 5436.5],
  "heapDeltaKB": 219
}
```

全部 429，没有一次走到落盘，时间全花在 `filter` 扫数组上。六段耗时从 1.28 秒涨到 5.44 秒（4.2 倍），总计 17.4 秒；GC 后堆只多 219KB，约每个时间戳 7.5 字节。这是单进程 Node 的事件循环，17.4 秒同步 CPU 足以卡住整个服务。按同一机制推演，每秒 100 次持续一小时会堆下 36 万条，每次请求都要扫一遍（此推演未实测）。

### 五、灌 10,001 个 IP，整张限速表被清空

先让 A、B 各发满 10 次并确认第 11 次 429，再用 10,001 个不同 `x-forwarded-for` 各请求 1 次：

```
"exp5": {
  "aBlockedBefore": 429, "bBlockedBefore": 429,
  "floodFirst1000": { "201": 1000 }, "floodTotalMs": 44111,
  "aAfter": 201, "bAfter": 201
}
```

10,001 次灌入全部 201，耗时 44.1 秒（约 4.4ms/次，因为每个 201 都要写 challenge 与 `limits/otp-<hmac>-<day>.json` 两个文件，见 `store.ts`）。灌完后 A、B 再请求都变回 201。第 110 行是 `if (ipHits.size > 10_000) ipHits.clear();`——本意是防内存涨，实际效果是任何能造出 1 万个不同键的流量都能拿到一次「全员赦免」，而不是只淘汰新来的键。

把第 110 行换掉并不难：按时间淘汰闲置键，或者至少只拒绝新键、不动已有计数，都比整表清零安全。但这不是单纯的性能问题，而是限速承诺本身——「同一 IP 一小时 10 次」在遇到 1 万个不同键的流量时会变成「所有人重新开始」。攻击者只要用两批不同的伪装 IP 轮换，就能在两次清表之间多拿一轮额度；这一句是按机制推演，本次只验证了「清表后此前被限的 IP 额度归零」这一半。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　灌 10,001 个 IP 后，此前被限的 IP 又能发码了</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">app.ts 第 110 行 size &gt; 10_000 时整表 clear()；2026-12-23 实测 createApp</text>
  <rect x="24" y="80" width="180" height="104" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="38" y="104" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">① IP A 连发 12 次</text>
  <text x="38" y="129" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">前 10 次 → 201</text>
  <text x="38" y="151" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">第 11、12 次 → 429</text>
  <text x="38" y="173" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#A60F26">IP B 同样卡在 429</text>
  <line x1="208" y1="132" x2="232" y2="132" stroke="#C8102E" stroke-width="1.5"/>
  <polygon points="232,127 240,132 232,137" fill="#C8102E"/>
  <rect x="238" y="80" width="196" height="104" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="252" y="104" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">② 灌 10,001 个不同 IP</text>
  <text x="252" y="129" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">每个只请求 1 次，全 201</text>
  <text x="252" y="151" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">合计耗时 44.1 秒</text>
  <text x="252" y="173" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">每次换一个 XFF 值</text>
  <line x1="438" y1="132" x2="462" y2="132" stroke="#C8102E" stroke-width="1.5"/>
  <polygon points="462,127 470,132 462,137" fill="#C8102E"/>
  <rect x="468" y="80" width="188" height="104" rx="4" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="482" y="104" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">③ 键数到 10,001</text>
  <text x="482" y="129" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">判 size &gt; 10_000 → clear()</text>
  <text x="482" y="151" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#A60F26">整张 Map 被清空</text>
  <text x="482" y="173" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">不是只淘汰新键</text>
  <line x1="562" y1="184" x2="562" y2="202" stroke="#C8102E" stroke-width="1.5"/>
  <polygon points="557,202 562,210 567,202" fill="#C8102E"/>
  <rect x="238" y="212" width="418" height="60" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
  <text x="252" y="236" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">④ 再请求：计数从零开始</text>
  <text x="252" y="258" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">实测 IP A → 201，IP B → 201；清表前两者都是 429</text>
  <text x="24" y="294" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">ipHits.size &gt; 10_000 → ipHits.clear()</text>
</svg>
:::

### 六、换一个 XFF 就是一份新配额

```
"exp6": { "twelveDistinctXff": { "201": 12 } }
```

限速键是 `sha256("ip|" + ip)` 的前 16 位十六进制（第 105 行），而 ip 取 `x-forwarded-for` 第一个逗号前的值，没有该头才看 `x-real-ip`（第 114–118 行）。12 个不同 XFF 各发 1 次全部 201。上线后是否安全，取决于反向代理是否覆盖这个头。按仓库《部署与运维》，平台预发只绑 `127.0.0.1:8787`、经 SSH 隧道访问、不经 nginx——若真如此，请求既无 XFF 也无 X-Real-IP，`bumpIp(null)` 直接 `return 0`，IP 限速一次都不会生效。**这一条是读码加文档的推断，本次未在线上实测**，正式对外前应单独验证。

## 三种写法横评

把三种窗口算法写成同接口的纯函数，配额都设 10 次/小时，场景与实测：

| 场景 | 固定窗口 | 滑动日志 | 令牌桶 |
|---|---|---|---|
| 边界 70 秒内发 20 次，放行 | 20 | 10 | 10 |
| 每 6 分钟 1 次共 31 次，放行 | 31 | 31 | 31 |
| 任意 60 分钟滑窗内峰值 | 10 | 10 | 10 |
| 先打满 10 次再每 6 分钟 1 次，60 分钟内放行 | 10 | 10 | 19 |
| 30,000 次同键耗时 | 1.7ms | 8,864.6ms | 2.0ms |
| 平均每次 | 0.1µs | 295.5µs | 0.1µs |
| 30,000 次后留下的状态 | 1 个计数 | 30,000 个时间戳 | 令牌数加时间 |
| 发满后每分钟重试，首次放行 | 第 60 分钟 | 120 分钟内未放行 | 第 6 分钟 |

稳态那一行三者完全一样：每 6 分钟 1 次时都放行 31 次、滑窗峰值都是 10。差别只出现在三个地方——整点边界、被拒之后、单次开销。固定窗口最便宜，但整点切换时旧账全清，两次突发最坏能放到 2 倍。滑动日志判定最严，代价是数组随请求线性增长、每次全扫，而且仓库把被拒请求也记了进去。令牌桶单次开销与固定窗口同量级，被拒不扣令牌也不留痕，代价是语义不同：它允许先打满 10 次再按每小时 10 个的速率补，实测「先打满再每 6 分钟 1 次」在 60 分钟内放行了 19 次，并不是严格的「任意 60 分钟最多 10 次」。

落到选型上，要看业务守的是哪句话。如果只在意「别让一个 IP 把发信配额打满」，固定窗口的边界漏放 2 倍在每小时 10 次这种小额度上只多出 10 次，勉强可以接受，但在每秒级限速上会被打穿；如果在意的是承诺语义，现用滑动日志最贴合，只需改掉记账与清表两处；如果最在意 CPU 与内存可预测，令牌桶最稳，但要接受滑窗峰值高于标称并把它写进说明。发验证码邮件、按小时计数的场景下，我倾向保留滑动窗口语义，先修那三处，而不是换算法。

:::raw
<svg viewBox="0 0 680 330" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　同一 key 连打 30,000 次：滑动日志越跑越慢</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">时间冻结在同一时刻，每 5,000 次计一段耗时（ms），纯函数实测</text>
  <line x1="76" y1="260" x2="640" y2="260" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="76" y1="184" x2="640" y2="184" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="76" y1="108" x2="640" y2="108" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="76" y1="70" x2="640" y2="70" stroke="#E7E1D6" stroke-width="1"/>
  <text x="68" y="264" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="end">0</text>
  <text x="68" y="188" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="end">1000</text>
  <text x="68" y="112" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="end">2000</text>
  <text x="68" y="74" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="end">2500</text>
  <polyline points="100,249.4 196,232.5 292,213.9 388,141.4 484,81.6 580,73.4" fill="none" stroke="#C8102E" stroke-width="2"/>
  <circle cx="100" cy="249.4" r="3.5" fill="#C8102E"/>
  <circle cx="196" cy="232.5" r="3.5" fill="#C8102E"/>
  <circle cx="292" cy="213.9" r="3.5" fill="#C8102E"/>
  <circle cx="388" cy="141.4" r="3.5" fill="#C8102E"/>
  <circle cx="484" cy="81.6" r="3.5" fill="#C8102E"/>
  <circle cx="580" cy="73.4" r="3.5" fill="#C8102E"/>
  <text x="100" y="240" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937" text-anchor="middle">139.9</text>
  <text x="196" y="223" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937" text-anchor="middle">362.3</text>
  <text x="292" y="204" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937" text-anchor="middle">607.0</text>
  <text x="388" y="132" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937" text-anchor="middle">1560.0</text>
  <text x="484" y="72" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937" text-anchor="middle">2346.8</text>
  <text x="580" y="64" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937" text-anchor="middle">2455.3</text>
  <line x1="100" y1="257" x2="580" y2="257" stroke="#6B7280" stroke-width="1.5"/>
  <text x="580" y="248" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="end">固定 0.4–0.5 / 令牌桶 0.1–0.3（每段）</text>
  <text x="100" y="282" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">第1段</text>
  <text x="196" y="282" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">第2段</text>
  <text x="292" y="282" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">第3段</text>
  <text x="388" y="282" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">第4段</text>
  <text x="484" y="282" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">第5段</text>
  <text x="580" y="282" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280" text-anchor="middle">第6段</text>
  <text x="24" y="310" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">滑动日志六段合计 8,864.6ms；固定窗口与令牌桶 30,000 次合计为 1.7ms 与 2.0ms。</text>
</svg>
:::

## 可直接抄走的实现

如果「任意 60 分钟最多 10 次」是硬约束，保留滑动日志的判定、改三处即可：只对放行的请求记时间戳（数组长度因此不会超过 10）、把整表 `clear()` 换成逐出闲置键。把「先 `push` 再比较」改成「先比较，放行才 `push`」后实测：边界仍是 10/0，稳态 31 次、峰值 10，每分钟重试在第 60 分钟解封，3 万次冲击六段耗时从 `260.8→2394.3ms` 降到 `1.7→1.2ms`，每键最多留 10 条。

如果产品接受「容量 10、每小时补 10 个」的平滑语义，用下面这个令牌桶，代码按原样跑过：

```js
export function makeRateLimiter({
  capacity = 10,
  refillPerHour = 10,
  windowMs = 3_600_000,
} = {}) {
  const rate = refillPerHour / windowMs;
  const buckets = new Map(); // key -> { tokens, updatedAt }
  let lastSweep = -Infinity;

  function sweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    const idle = windowMs * (capacity / refillPerHour) + 60_000;
    for (const [key, b] of buckets) {
      if (now - b.updatedAt > idle) buckets.delete(key);
    }
  }

  return {
    // 放行返回 true 并扣 1 个；被拒不扣，也不写任何历史
    take(key, now) {
      sweep(now);
      let b = buckets.get(key);
      if (!b) {
        b = { tokens: capacity, updatedAt: now };
        buckets.set(key, b);
      }
      b.tokens = Math.min(
        capacity,
        b.tokens + (now - b.updatedAt) * rate,
      );
      b.updatedAt = now;
      if (b.tokens < 1) return false;
      b.tokens -= 1;
      return true;
    },
    size() {
      return buckets.size;
    },
  };
}
```

自测输出（同一次运行）：

```
{ "twelve": 10, "boundary": { "first": 10, "second": 0 },
  "fiveMin": false, "sixMin": true,
  "sweep": { "oldAllowedAfter": 10, "oldBlockedFresh": false },
  "threeTenThousandMs": 3.5, "mapSize": 1 }
```

几个坑提前说清：清扫按「补满一桶再加 1 分钟」判闲置，实测闲置 2 小时的旧键被删除后重新拿满 10 个（第 11 次拒绝），不会整表清空；`b.tokens` 更新用了 `Math.min` 封顶，防止闲置越久令牌无限涨；被拒分支在扣减之前，所以重试不会惩罚自己。还要注意，取不到 IP 时现在的代码是直接不计数的，换实现时必须明确决定这一分支，别让它继续藏在 `null` 里；XFF 信任问题也不会因为换算法而消失。接回 `app.ts` 时，调用点在 `POST /v2/publish/otp` 第 457 行，判断方向要从 `bumpIp(...) > 10` 改成 `!limiter.take(key, now)`。另外 429 的文案只说「请稍后再试」，没有给出还要等多久，换实现时可以顺带算出令牌补回时间返回给客户端，减少无谓重试。
