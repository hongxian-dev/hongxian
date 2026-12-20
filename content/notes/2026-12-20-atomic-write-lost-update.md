---
title: 原子写只挡半截文件：4 种并发计数写法实测
date: 2026-12-20
summary: 仓库两处存储都写着「原子写」，但它只保证读到完整文件，不保证并发下不丢更新。6 进程各 20 次自增、5 轮轮换 4 种写法，附带半截文件把计数清零的复现与可直接抄走的加锁、追加函数。
tags: 并发, 原子写, Node.js, 实测
---

前八篇量过 npm 发布判据、匹配卡签发与验签、退出码、MCP 冷启动、安装体积、版本号漂移、消息信封校验和路径逃逸。这一篇第一次碰并发：仓库里两处存储的注释都写着「原子写」——`packages/server/src/store.ts` 的 `writeJson` 与 `packages/mcp/src/store-fs.ts` 的 `write`，做法都是临时文件加 `renameSync`；而每日投递限速用的 `bumpDeliveryCount` 是典型的读-改-写：读 `count`、加一、写回。原子写挡得住「读到半截文件」，挡不挡得住「两个写者各写各的」？我搭了一个 6 进程的实验场，把 4 种写法放进同一张表里量。

## 先说结论

| 写法 | 5 轮终值（期望 120） | 读坏 JSON | 结论 |
|---|---|---|---|
| A 直接覆盖写 | 9–29，中位 12 | 188 次 | 丢更新，还会读坏 |
| B tmp+rename 复刻 | 40–44，中位 42 | 0 | 不坏，但丢一半以上 |
| B* 真实 ServerStore | 24–34，中位 33 | 0 | 丢更新，且大量 EPERM |
| C JSONL 追加 | 120、120、120、120、120 | — | 零丢失，最快 |
| D mkdir 锁 + rename | 120、120、120、120、120 | 0 | 零丢失，2.8 倍耗时 |

:::raw
<svg viewBox="0 0 680 336" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　5 轮终值中位数：期望 120，实际落盘多少</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">每轮 6 进程 × 20 次自增，win32 / Node v24.14.0，数据目录 %TEMP%\hx-atomic</text>
  <text x="24" y="92" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">A 直接覆盖</text>
  <rect x="176" y="76" width="36" height="22" rx="3" fill="#C8102E"/>
  <text x="220" y="92" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">12</text>
  <text x="24" y="128" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">B rename 复刻</text>
  <rect x="176" y="112" width="126" height="22" rx="3" fill="#C8102E"/>
  <text x="310" y="128" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">42</text>
  <text x="24" y="164" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">B* 真实 Store</text>
  <rect x="176" y="148" width="99" height="22" rx="3" fill="#C8102E"/>
  <text x="283" y="164" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">33</text>
  <text x="24" y="200" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">C 追加 JSONL</text>
  <rect x="176" y="184" width="360" height="22" rx="3" fill="#F08200"/>
  <text x="528" y="200" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#FDFBF7">120</text>
  <text x="24" y="236" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">D mkdir 锁</text>
  <rect x="176" y="220" width="360" height="22" rx="3" fill="#1F2937"/>
  <text x="528" y="236" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#FDFBF7">120</text>
  <line x1="536" y1="64" x2="536" y2="252" stroke="#6B7280" stroke-dasharray="4 4"/>
  <text x="542" y="64" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">应增 120</text>
  <text x="24" y="286" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">A 读到坏 JSON 188 次；B / B* 的 EPERM 185 / 138 次；C 与 D 零丢失。</text>
  <text x="24" y="310" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">单进程对照为 120；判据 = 成功自增次数 − 落盘终值。</text>
</svg>
:::

表里的 B* 是直接 import 仓库编译产物、调用真实的 `ServerStore.bumpDeliveryCount`；B 是按 `writeJson` 写法复刻的对照；A、C、D 是另外三种落盘方式。判定只看两个落盘的数：终值（`count` 或日志行数）与每个 worker 汇报的成功自增次数。第一批 5 轮之外又独立重复了 5 轮：A 中位 11、B 39、B* 29、C 120、D 120，名次不变。B 与 B* 之间 42 对 33 的差，本次没有单独归因——两者是同一种写法的两份实现，单次操作分别是 3.09ms 与 3.40ms，只差约 10%，不足以解释全部差距，所以它们分别列一行，不合并。单进程对照：同一份真实代码连跑 120 次，返回 120，落盘 `{"count":120}`。

## 实验现场

脚本都在 `.workbuddy/tmp/atomic-lab/`（临时文件未入库），数据放在系统临时目录 `%TEMP%\hx-atomic` 下。每一轮新建空目录，同时拉起 6 个 Node 进程，每个进程自增 20 次，期望终值 120；每种写法跑 5 轮。worker 对每次操作做 try/catch，失败只记错误码不中断循环，所以能同时看到「写失败了几次」与「写成功了但被覆盖了几次」。逻辑丢失 = 成功自增次数 − 终值。另外，每次读计数时 `JSON.parse` 失败会单独记一笔，这就是「读到半截文件」的次数。环境：win32 x64（Windows 10.0.26300）、Node v24.14.0、18 逻辑核、15GB 内存、仓库 HEAD `db5066c`，2026-12-20 当天执行。只在 Windows 上跑过，Linux 和 macOS 没有数据，本文不替它们下结论。

单进程下每次读-改-写有多宽？7 轮交错、每轮 300 次：真实 `bumpDeliveryCount` 中位 3.40ms，复刻写法 3.09ms。窗口在毫秒量级，6 个进程一起跑，重叠几乎是必然。

这里还踩了一个与代码无关的坑：同样的 D 写法，第一版放在仓库 `.workbuddy/tmp/` 下跑，单轮要 21.2 秒；挪到 `%TEMP%` 后是 0.59 秒。单独量目录操作，仓库目录下 `mkdir+rmdir` 一次 414ms，`%TEMP%` 下 0.9ms，而两处的 `write+rename` 都在 1.1–1.3ms。原因没有验证（像是该目录被某种监控或过滤驱动拦了目录创建），但教训是清楚的：测 IO 之前先量一下目录基线，否则会把环境的账记到写法头上。下文所有数字都来自 `%TEMP%`。

## A 直接覆盖：写和读一起出事

`writeFileSync(path, JSON.stringify(...))` 是最直白的写法。5 轮终值 9、12、11、15、29，中位 12；成功自增中位 98，逻辑丢失 86。两件事同时在发生：一是两个进程读到同一个旧值，后写的覆盖先写的；二是写者在截断和写入之间，读者正好来读，拿到半截字符串，这一步在本次 5 轮里发生了 188 次 `JSON.parse` 失败。写本身也撞车：5 轮共 133 次 `EBUSY`，`writeFileSync` 在目标正被别的进程打开时直接抛错。读坏、写抛错、改写覆盖，三种毛病一个不落。

## B tmp+rename：读者安全了，写者还是撞

临时文件写完整再 `renameSync` 换上去，修掉了「读坏」：5 轮终值 40–44，中位 42，`JSON.parse` 失败 0 次。但 6 个进程仍然各自完成「读 42 → 算 43 → 写 43」这一整段，中间没有任何东西挡住另一个进程也读到 42。5 轮里成功自增中位 85 次，逻辑丢失 43 次，占应增 120 次的三分之一以上。另一组数字是 `EPERM`：5 轮共 185 次，平均每轮 37 次 `renameSync` 失败——在 Windows 上，目标文件被另一个进程的 rename 或读取触到时，覆盖式 rename 会直接报 `operation not permitted`，而仓库代码没有重试。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　两次成功的自增，为什么只加了 1</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">示意：B 写法下两个进程的读-改-写窗口重叠，读 40、写 41 各发生两次</text>
  <text x="24" y="103" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">P1</text>
  <rect x="83" y="84" width="78" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="122" y="102" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">读 40</text>
  <line x1="161" y1="98" x2="265" y2="98" stroke="#6B7280" stroke-dasharray="3 3"/>
  <polygon points="265,93 274,98 265,103" fill="#6B7280"/>
  <text x="213" y="76" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">窗口约 3ms</text>
  <rect x="274" y="84" width="78" height="28" rx="3" fill="#C8102E"/>
  <text x="313" y="102" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#FDFBF7">写 41</text>
  <text x="368" y="102" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#A60F26">→ 落盘 41</text>
  <text x="24" y="159" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">P2</text>
  <rect x="174" y="140" width="78" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="213" y="158" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">读 40</text>
  <line x1="252" y1="154" x2="356" y2="154" stroke="#6B7280" stroke-dasharray="3 3"/>
  <polygon points="356,149 365,154 356,159" fill="#6B7280"/>
  <rect x="365" y="140" width="78" height="28" rx="3" fill="#C8102E"/>
  <text x="404" y="158" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#FDFBF7">写 41</text>
  <text x="459" y="158" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#A60F26">→ 落盘 41</text>
  <text x="24" y="204" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">P2 的读发生在 P1 写之前，两次都基于 40 计算，于是 2 次成功自增只留下 41。</text>
  <text x="24" y="226" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">rename 保证每次替换是完整的，但不保证「读」和「写」之间没人插进来。</text>
  <line x1="70" y1="250" x2="600" y2="250" stroke="#E7E1D6"/>
  <line x1="70" y1="250" x2="70" y2="256" stroke="#E7E1D6"/>
  <text x="70" y="272" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">0</text>
  <line x1="202" y1="250" x2="202" y2="256" stroke="#E7E1D6"/>
  <text x="202" y="272" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">1</text>
  <line x1="334" y1="250" x2="334" y2="256" stroke="#E7E1D6"/>
  <text x="334" y="272" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">2</text>
  <line x1="466" y1="250" x2="466" y2="256" stroke="#E7E1D6"/>
  <text x="466" y="272" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">3</text>
  <line x1="598" y1="250" x2="598" y2="256" stroke="#E7E1D6"/>
  <text x="598" y="272" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">4 ms</text>
</svg>
:::

## B* 真实 ServerStore：一样丢，还多一层抛错

换成真实代码跑，5 轮终值 33、24、31、34、33（中位 33），成功自增中位 93，逻辑丢失 60；`EPERM` 5 轮共 138 次，读坏 0 次，单轮中位 378ms。`writeJson` 只做「写临时文件 + rename」，没有重试；`readJson` 则把解析失败吞成 `null`，源码注释写着「半截文件视为不存在（原子写保证正常情况不会发生）」——在单写者前提下这话没错，6 个写者时这句保证就不成立了。还要说明边界：`bumpDeliveryCount` 一路同步调用，单进程里不会被打断（所以单进程 120 次是 120），`store.ts` 每次写入前还有一次 `mkdirSync`，单次 3.40ms 略慢于复刻的 3.09ms；真实代码里 `rename` 抛出的 `EPERM` 没有任何捕获，会直接冒给调用方（线上路由由框架兜底成什么状态码，本次没有测）。

## 半截文件的放大效应：104 变 1

读坏不是少记一次这么轻。`readJson` 解析失败返回 `null`，调用方写的是 `?.count ?? 0`，等于把「读不出来」当成「计数是 0」：

```
$ node .workbuddy/tmp/atomic-lab/misc.mjs
1) 单进程 120 次 bump：返回 120，落盘 {"count":120}
2) 完好时 {"count":104} → 砍尾成 {"count":104
   再 bump 一次返回 1，落盘 {"count":1}
```

把末尾的 `}` 砍掉模拟半截文件，下一次自增读到 `null`，从 0 加起，直接写回 1。限速计数一旦被这样清零，当日已投递的额度就重新归零；`addReport` 的举报数组用的是同一套 `?? 空结构` 写法，读坏一次等于把已有记录当成没有。B 与 B* 的 0 次读坏，正是 `rename` 唯一稳拿的那一半功劳。

:::raw
<svg viewBox="0 0 680 286" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　一次半截读，把计数从 104 清到 1</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">仓库 readJson 把 JSON.parse 失败返回 null，调用方用 ?? 0 兜底</text>
  <rect x="24" y="74" width="136" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="92" y="96" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">{"count":104</text>
  <text x="92" y="115" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">半截文件（缺右括号）</text>
  <line x1="160" y1="100" x2="176" y2="100" stroke="#6B7280"/>
  <polygon points="176,95 185,100 176,105" fill="#6B7280"/>
  <rect x="185" y="74" width="136" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="253" y="96" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">JSON.parse 抛错</text>
  <text x="253" y="115" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">catch 后 return null</text>
  <line x1="321" y1="100" x2="337" y2="100" stroke="#6B7280"/>
  <polygon points="337,95 346,100 337,105" fill="#6B7280"/>
  <rect x="346" y="74" width="136" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="414" y="96" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">cur = null ?? 0</text>
  <text x="414" y="115" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">读不出来当成 0</text>
  <line x1="482" y1="100" x2="498" y2="100" stroke="#6B7280"/>
  <polygon points="498,95 507,100 498,105" fill="#6B7280"/>
  <rect x="507" y="74" width="149" height="52" rx="4" fill="#C8102E"/>
  <text x="581" y="96" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#FDFBF7">next = 0 + 1 = 1</text>
  <text x="581" y="115" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#FDFBF7">写回 {"count":1}</text>
  <rect x="24" y="152" width="632" height="46" rx="4" fill="#FDFBF7" stroke="#F08200"/>
  <text x="40" y="180" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">实测：{"count":104 → 再 bump 一次返回 1，落盘 {"count":1}</text>
  <text x="24" y="228" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">不是少记一次，是整份计数归零：限速额度重新算，已举报记录当作没有。</text>
  <text x="24" y="252" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">tmp+rename 下读者只会拿到完整的旧文件或新文件，这一条链不会启动（5 轮 0 次）。</text>
  <text x="24" y="274" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">注：箱内为示意流程，加粗红框为本次确定性复现的落点。</text>
</svg>
:::

## C JSONL 追加：只增不改

限速计数只问「今天第几次」，根本不需要把整数读出来再加一：往当天文件追加一行，读的时候数行数。`appendFileSync(file, '1\n')` 一行 2 字节，5 轮终值全是 120，成功自增 120，0 错误，单轮中位 208ms，比 B* 的 378ms 还快，是五种里最快的。没有读-改-写，就没有窗口；只要单次追加不交错，计数就不会丢。本次 5 轮共 600 行全部可解析（每行就是 `1`），代价是文件只增不减：按天分文件时第二天自然是新文件；若单文件会涨到很大，压缩窗口仍要加锁，属于低频操作。它也解决不了 `reports` 这类需要数组结构的对象，那类还是得回到锁或者同样改成事件日志。

## D mkdir 锁 + rename：对，但要多付 2.8 倍

`mkdirSync(lockDir)` 是原子创建，已存在就抛 `EEXIST`；拿到锁的进程才做读-改-写，写完 `rmdirSync` 释放。5 轮终值全是 120，成功自增 120，0 错误，单轮中位 591ms，比 C 慢 2.8 倍；5 轮里锁重试 68–85 次，平均每次自增等锁不到 1 次。锁挡得住覆盖，挡不住 `EPERM`：独立重复批次里有一轮终值 118，因为锁里那次 `rename` 仍然撞了 2 次 `EPERM` 且没重试——所以锁要配重试才算完整。还有两处细节：持锁进程被强杀会留下空目录，需要按 mtime 判陈旧锁（抄走版设 15 秒）；`Atomics.wait` 的 1ms 在本机 Windows 上实测平均等 15.4ms（50 次共 771.7ms），轮询等待的真实粒度是 15ms 档，这也是锁写法耗时的主要来源。

## 边界：现在该不该改

`bumpDeliveryCount` 在 `app.ts` 的投递路由里同步调用，单进程事件循环不会在「读」和「写」两次同步调用之间切走，所以一个容器一个进程的现状不会丢——单进程对照组 120 次返回 120 说的就是这件事。这篇量的是第二个写者出现的边界：多 worker 集群、滚动发布时新旧容器短暂共用一个卷、数据目录放到两台机器同时挂载的网络盘、或运维脚本在服务运行时改同一个计数文件。这些场景本文没有搭环境验证，只是说一旦发生，读-改-写就落进了图 2 的形态。另外单写者也不完全免疫 `EPERM`：在 `%TEMP%` 下顺序 1200 次 `rename` 没撞到（0 次），并发下 5 轮 185 次与 138 次，真实代码没有重试。自查的办法很土：在存储层搜 `?? 0` 与 `?? {`，凡是「读失败当空」之后还会写回的路径，都是候选；这次翻出来的就是 `limits/` 计数与 `reports/` 列表两处。

## 可直接抄走的两个函数

`withLock` 用 mkdir 做跨进程互斥并按 mtime 清陈旧锁，`writeJsonAtomic` 在 `EPERM`/`EBUSY` 时短暂重试（最多 5 次），`bumpGuarded` 把读-改-写包进锁里；`bumpAppend`/`readAppendCount` 是只增计数的无锁写法。文件 `.workbuddy/tmp/atomic-lab/guarded.mjs`：

```js
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync,
  renameSync, rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
const pause = (ms) => Atomics.wait(sleepBuf, 0, 0, ms);

/** 跨进程互斥：mkdir 是原子创建，已存在则 EEXIST */
export function withLock(lockDir, fn, opts = {}) {
  const { timeoutMs = 10000, staleMs = 15000 } = opts;
  const t0 = Date.now();
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
          rmdirSync(lockDir);
          continue;
        }
      } catch { /* 锁刚被释放 */ }
      if (Date.now() - t0 > timeoutMs) {
        throw new Error(`lock timeout: ${lockDir}`);
      }
      pause(1);
    }
  }
  try {
    return fn();
  } finally {
    try { rmdirSync(lockDir); } catch { /* 已被清理 */ }
  }
}

/** 原子写：tmp + rename；Windows 偶发 EPERM/EBUSY 时短暂重试 */
export function writeJsonAtomic(file, data, { retries = 5 } = {}) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(tmp, JSON.stringify(data));
  for (let i = 0; ; i += 1) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= retries || (e.code !== 'EPERM' && e.code !== 'EBUSY')) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
      pause(2 + i * 2);
    }
  }
}

/** 跨进程安全的计数自增：锁内读-改-写 */
export function bumpGuarded(file, lockDir, field = 'count') {
  return withLock(lockDir, () => {
    let cur = 0;
    if (existsSync(file)) {
      try {
        cur = JSON.parse(readFileSync(file, 'utf8'))[field] ?? 0;
      } catch { cur = 0; }
    }
    const next = cur + 1;
    writeJsonAtomic(file, { [field]: next });
    return next;
  });
}

/** 只增不减的计数：追加一行，读时数行数 */
export function bumpAppend(file) {
  appendFileSync(file, '1\n');
}
export function readAppendCount(file) {
  if (!existsSync(file)) return 0;
  let n = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) if (line) n += 1;
  return n;
}
```

同一套并发压测（6 进程 × 20 次 × 5 轮）对这两个函数的验证输出：

```
lock: 终值 [120,120,120,120,120] / 期望 120，单轮耗时 [660,546,557,545,569]ms，错误 0
append: 终值 [120,120,120,120,120] / 期望 120，单轮耗时 [180,188,178,180,176]ms，错误 0
```

落点建议按数据类型分：只增的计数（限速、统计）改 JSONL 追加，最便宜也最难写错；需要保留结构、会被修改的对象（举报列表、阻断表、发布索引）用 `withLock` 包住整段读-改-写，并保留 `writeJsonAtomic` 的重试；仓库现在的单进程同步调用形态可以维持，但要清楚边界——一旦同一个数据目录出现第二个写者（多进程部署、滚动发布重叠、共享卷挂载），限速计数就开始少记，而半截文件在直接覆盖写之下会把计数清零。`bumpDeliveryCount` 与 `writeJson` 本次没有改动仓库代码，上面只是实验结论与可抄走实现。

最后交代口径：以上数字全部出自 2026-12-20 本机一次串行执行，环境 win32 x64 / Node v24.14.0 / 仓库 HEAD `db5066c`，数据目录在 `%TEMP%\hx-atomic`；所有用例 6 进程并发，5 轮（另有一组独立 5 轮重复验证），单机结果不代表 Linux 或生产服务器，也未测多线程 worker_threads 场景。
