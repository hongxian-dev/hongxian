---
title: MCP 冷启动：300 毫秒花在哪一层
date: 2026-12-14
summary: 三条安装路径交错实测各 10 轮，到 tools/list 的中位耗时分别是 361、384、1136 毫秒。再把 300 毫秒拆到包一级：MCP SDK 吃掉 160 毫秒，注册 21 个工具只花 6 毫秒。附一个顺序测会把 5 毫秒测成 30 毫秒的对照，以及可直接抄走的交错计时脚本。
tags: MCP, 启动耗时, 实测, 工程习惯
---

stdio 模式的 MCP 服务，是一个子进程。宿主启动或重连时才把它拉起来，之后用 JSON-RPC 跟它说话。所以它的启动时间不是内部指标，是用户等第一句回答时的那段空白——这段时间里没有加载动画，也没人可以插话。

前三篇分别写的是「npm 包到底发出去没有」「一次密码学操作有多贵」「退出码凭什么算通过」。这篇换对象：同一台机器、同一份 `dist`，从三个不同的起点把一个已有服务拉起来，量到它把 21 个工具列出来为止。

## 先说结论

三条路径交错跑（每轮各一次，共 10 轮），统一量到 `tools/list` 的响应帧：

| 起点 | 中位耗时 | 最小 | 相对基线 | 结论 |
|---|---|---|---|---|
| `node packages/mcp/dist/index.js` | 361ms | 336ms | 1.00× | 基线，也是上限 |
| 全局安装后的 bin（`.cmd` shim） | 384ms | 355ms | 1.06× | 多付 23 毫秒，可接受 |
| `npx -y @hongxian/mcp@0.1.2` | 1136ms | 1116ms | 3.14× | 别写进安装物料 |

差的那 775 毫秒跟服务本身无关，全部花在 npm 身上：包名解析、缓存查找、确定 bin、再 spawn node。包已缓存在本地也一样，因为这一层在每次启动时都要重走一遍。

## 测试台

Windows 10.0.26300（Intel Core Ultra 5 125H），node v24.14.0，npm 11.9.0。被测对象是本仓库 `packages/mcp/dist/index.js`，用 `npm run build` 现场构建的产物。

握手序列固定三步，计时终点是 `tools/list` 那一帧的响应落进管道：

```
spawn(node, ['packages/mcp/dist/index.js'])   // t0
→ initialize                                  // 记下 init 时刻
→ notifications/initialized
→ tools/list                                  // 到这一帧响应为 T
```

用交错而不是「A 跑完 20 次再跑 B 跑 20 次」，是因为这台机器的漂移比多数优化效应还大——下面有一节专门算这笔账。

几处刻意固定住的条件：npx 那一路锁死版本号 `@0.1.2` 而不是 `latest`，否则每次启动多一次 dist-tag 查询，量的就不只是启动；每个变体都重新 spawn 进程，测完立刻 kill，不复用、不预热；仓库内直跑与 npx 用的是同一个 tarball 里的同一份 `dist`，产物层面没有差异。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　同一个服务，三个起点的启动耗时</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">统一量到 tools/list 响应；n=10 交错，取中位数；满轴 1200 毫秒</text>
  <line x1="120" y1="70" x2="120" y2="250" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="250" y1="70" x2="250" y2="250" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="380" y1="70" x2="380" y2="250" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="510" y1="70" x2="510" y2="250" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="640" y1="70" x2="640" y2="250" stroke="#E7E1D6" stroke-width="1"/>
  <text x="112" y="101" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">仓库内直跑</text>
  <rect x="120" y="80" width="156" height="34" rx="3" fill="#1F2937"/>
  <text x="284" y="102" font-family="ui-monospace,Consolas,monospace" font-size="12.5" font-weight="700" fill="#1F2937">361ms</text>
  <text x="112" y="161" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">全局安装后 bin</text>
  <rect x="120" y="140" width="166" height="34" rx="3" fill="#C8102E"/>
  <text x="294" y="162" font-family="ui-monospace,Consolas,monospace" font-size="12.5" font-weight="700" fill="#C8102E">384ms</text>
  <text x="112" y="221" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">npx -y 拉起</text>
  <rect x="120" y="200" width="492" height="34" rx="3" fill="#F08200"/>
  <text x="620" y="222" font-family="ui-monospace,Consolas,monospace" font-size="12.5" font-weight="700" fill="#A60F26">1136ms</text>
  <line x1="120" y1="250" x2="640" y2="250" stroke="#1F2937" stroke-width="1.2"/>
  <text x="120" y="268" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">0</text>
  <text x="250" y="268" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">300</text>
  <text x="380" y="268" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">600</text>
  <text x="510" y="268" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">900</text>
  <text x="640" y="268" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">1200ms</text>
  <text x="24" y="290" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">多出的 775 毫秒是 npm 的解析开销，与服务代码无关——包早已缓存在本机。</text>
</svg>
:::

## 300 毫秒是怎么切开的

单进程内顺序 `import`，各段相加即总时间；同一个脚本起 7 个进程，每段取中位：

| 段 | 中位耗时 | 占合计 332ms |
|---|---|---|
| node 本体启动（`node -e ""` 单独测） | 57ms | 17% |
| `zod` | 13ms | 4% |
| `@hongxian/schema` | 13ms | 4% |
| `@hongxian/crypto` | 40ms | 12% |
| `@hongxian/core` | 13ms | 4% |
| `@modelcontextprotocol/sdk/server/mcp.js` | 160ms | 48% |
| 月老装配（`dist/server.js` 本身） | 30ms | 9% |
| `createServer()`：注册 21 工具 + 8 prompts | 6ms | 2% |
| 合计 | 332ms | 100% |

被测总时长是 361 毫秒，拆分只解释到 332 毫秒，剩下的 29 毫秒落在 stdio 首帧写出与进程收尾上，没有细测——这里如实留白，不硬摊。

:::raw
<svg viewBox="0 0 680 320" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　361 毫秒的构成（各段为本机中位值）</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">注册 21 个工具只占 6 毫秒：工具数量不是启动慢的原因</text>
  <rect x="80" y="72" width="82" height="46" rx="2" fill="#1F2937"/>
  <rect x="162" y="72" width="114" height="46" rx="2" fill="#C8102E"/>
  <rect x="276" y="72" width="230" height="46" rx="2" fill="#A60F26"/>
  <rect x="506" y="72" width="52" height="46" rx="2" fill="#F08200"/>
  <rect x="558" y="72" width="42" height="46" rx="2" fill="#E7E1D6" stroke="#6B7280" stroke-width="0.8"/>
  <text x="121" y="100" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">57</text>
  <text x="219" y="100" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">79</text>
  <text x="391" y="100" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">160ms</text>
  <text x="532" y="100" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#FDFBF7">36</text>
  <text x="579" y="100" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#1F2937">29</text>
  <rect x="80" y="150" width="12" height="12" rx="2" fill="#1F2937"/>
  <text x="100" y="160" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">node 本体启动　57ms（进程创建到此为止，不含任何依赖）</text>
  <rect x="80" y="180" width="12" height="12" rx="2" fill="#C8102E"/>
  <text x="100" y="190" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">依赖加载　79ms（zod 13　+ schema 13　+ crypto 40　+ core 13）</text>
  <rect x="80" y="210" width="12" height="12" rx="2" fill="#A60F26"/>
  <text x="100" y="220" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">MCP SDK　160ms（单项最大，且换不掉：传输与协议都在这里）</text>
  <rect x="80" y="240" width="12" height="12" rx="2" fill="#F08200"/>
  <text x="100" y="250" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">月老装配 30ms　+　注册 21 工具与 8 prompts　6ms</text>
  <rect x="80" y="270" width="12" height="12" rx="2" fill="#E7E1D6" stroke="#6B7280" stroke-width="0.8"/>
  <text x="100" y="280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">未归因　29ms（stdio 首帧写出与进程收尾，未细测）</text>
  <text x="24" y="306" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">段长按 361 毫秒满轴换算；五段相加 57+79+160+36+29=361。</text>
</svg>
:::

两件事值得记下来。

第一，SDK 一项将近一半。它换不掉——`StdioServerTransport`、`McpServer`、`tools/list` 的响应编解码全在里面。想省这 160 毫秒，只能设法不进 SDK，那等于不用 MCP。

第二，注册 21 个工具加 8 个 prompts，一共 6 毫秒，占 2%。`createServer()` 只是把 21 个工具定义挂到 map 上，真正花钱的 schema 构建早在 `import` 阶段就付过了。所以「工具太多导致启动慢」在这个量级上是错觉：把 21 个砍到 10 个，最多省 3 毫秒，用户感知不到；而 npx 那 775 毫秒是它的 250 倍。

顺手把 crypto 那 40 毫秒也拆了——五个独立进程，各自中位：

| 依赖 | 中位耗时 |
|---|---|
| `@noble/curves/ed25519.js` | 24ms |
| `@scure/bip39` | 6ms |
| `hash-wasm` | 6ms |
| `@noble/hashes/sha2.js` | 0.5ms |

24 毫秒在 `@noble/curves` 的曲线表预计算上：Ed25519 的基点倍加表在模块加载时就算好了。这笔钱买的是签名速度，属于正当支出，不值得为 24 毫秒去改成延迟加载。

## SDK 值不值这 280 毫秒

既然最大一项是 SDK，那就做一次代价明确的反证：手写一个最小 stdio 服务，`node:readline` 逐行读 JSON，只答 `initialize` 和 `tools/list`（同样列 21 个工具），不引 SDK、不引 zod。与月老交错跑，各 10 轮：

| 实现 | 到 tools/list 的 p50 | 最小 | 它没有的东西 |
|---|---|---|---|
| 月老（SDK + zod） | 349ms | 337ms | — |
| 手写最小服务 | 65ms | 59ms | 输入校验、版本协商、能力声明、通知与进度、工具 schema 的类型保障 |

65 毫秒基本就是 node 本体的 57 毫秒，加上几十行读写的开销。也就是说 SDK 的价钱在 280 毫秒上下，买到的是「协议层不用自己保证正确」。

这个价钱对月老这种服务是划算的：21 个工具、每个都带输入 schema、还要跟不同宿主的协议版本对齐。手写这些，省下的 280 毫秒迟早以 bug 的形式还回去——尤其是「宿主发来的 `initialize` 带了个没见过的版本号」这类只在真机上出现的情况。

但它也划出一条线：如果你只是想给本地脚本套一个 MCP 壳，工具不超过三五个，也没有跨宿主兼容压力，这 280 毫秒是白花的。这张表的用途不是让人照抄最小实现，是让人知道自己在为哪一部分付钱。

## 这 300 毫秒只付一次

同一进程内连发两次 `tools/list`，n=10 轮：第一次 336 毫秒（含进程启动），第二次中位 1 毫秒，10 轮里的极值是 1.3 到 2.2 毫秒。

也就是说，这 300 毫秒不是「每次调用都要交的税」，是进程创建的一次性成本，只在 spawn 那一刻付：宿主第一次连上，或者重连的时候。列 21 个工具、读一张卡、比一对画像，动作本身都在毫秒级。

这直接改变了对策的方向。把 336 压到 300，收益 11%，要动 SDK 或改 crypto 的加载方式，还可能引入延迟加载的失败点；而「让用户不要每次都重新 spawn」的收益是 100%——但这件事不归服务端管，stdio 服务的生命周期由宿主决定。我们能做的只有保证自己的启动不含额外失败点：不出网、不读远程配置、不扫描大目录。这三条现在都成立。

顺手把「装一次要多大」也量了。全局安装到临时前缀后：`node_modules` 31MB、1418 个 `.js` 文件、`added 106 packages`。而服务自身的产物 `packages/mcp/dist` 只有 570KB。也就是说，用户机器上落盘的体积里，我们的代码占不到 2%，其余全是依赖——包括那 160 毫秒的 SDK 和 24 毫秒的曲线表。

## npx 多的那 775 毫秒

`npx` 不是 `node` 的别名，它是个包管理器前端：解析 `@hongxian/mcp@0.1.2`、查本地缓存里有没有对应 tarball、没有就下载、解包、确定 bin 入口，最后才 spawn node。这条链在每次启动都完整走一遍。

它省下的是别的东西：用户不用先装、不用管版本漂移、`npx -y` 一行就能进配置。所以真实的取舍不是「npx 慢所以别用」，而是：**让用户每次多等 0.8 秒，换来零前置步骤。** 我们自己的结论是——安装物料里保留 npx（它解决的是「没装过」那一步），但凡是有可能长期使用的用户，都值得在文末补一句「装一次、指向 bin，启动快三倍」。

一次性的安装成本实测：`npm i -g --prefix <临时目录> @hongxian/mcp@0.1.2`，输出 `added 106 packages in 20s`，墙钟 20.7 秒。这 20 秒只付一次，换掉之后每次启动都省 775 毫秒。

有一条我没测成，记在这里免得读者以为漏了：本想量「缓存完全为空时首次要多久」，把 `npm_config_cache` 指向一个空目录跑 `npx -y @hongxian/mcp@0.1.2 --version`。命令 1.5 秒就返回了，但事后查那个目录只有 4KB，tarball 根本没写进去——说明它没走我指定的缓存。所以「首次下载耗时」这篇不给数字。

## 顺序测会把 5 毫秒测成 30 毫秒

分层测完之后我想验证一个假说：既然 300 毫秒里有一大半是「解析 + 编译 JS」，那 Node 的编译缓存（`NODE_COMPILE_CACHE`）应该有效。这是一个只改环境变量、代码零改动的理想对照，适合拿来检验测法本身。

先把缓存目录预热，1.8MB、279 个文件，确认缓存确实写进去了。然后三种量法：

| 量法 | 基线 p50 | 开缓存 p50 | Δ |
|---|---|---|---|
| 顺序：A 连跑 20 次，再 B 连跑 20 次（第一次） | 356ms | 362ms | +6ms |
| 顺序：同一条命令再跑一遍 | 373ms | 368ms | −5ms |
| 交错：每轮 A、B 各一次，取 20 个配对差的中位 | 395ms | 402ms | +5ms |

顺序法两次跑出了相反的符号。而交错法的 20 个配对差，实际分布是 −60 到 +78 毫秒，开缓存更快的轮数 10/20，正好一半。

结论有两层。表层：编译缓存这条路上没有可测收益，省下的量小于噪声。里层更要紧：**同一份代码、同一条命令、各 20 次，p50 在不同轮次之间从 356 漂到 403 毫秒**——在 Windows 上，杀毒扫描子进程、CPU 调度、文件缓存状态都会掺进来。这意味着任何小于 100 毫秒的「优化」，用「跑一遍 A、再跑一遍 B」的方式验证，得到的数字基本是噪声的另一种排法。

:::raw
<svg viewBox="0 0 680 310" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　三种量法给出的「编译缓存收益」</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">横轴为 Δ（开缓存 − 不开），0 线右侧表示更慢；灰带是单轮配对差的实测范围</text>
  <rect x="276" y="80" width="331" height="110" fill="#E7E1D6" fill-opacity="0.45"/>
  <text x="441" y="95" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">单轮配对差 −60 ~ +78ms</text>
  <line x1="228" y1="108" x2="612" y2="108" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="228" y1="140" x2="612" y2="140" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="228" y1="172" x2="612" y2="172" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="228" y1="76" x2="228" y2="196" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="612" y1="76" x2="612" y2="196" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="420" y1="76" x2="420" y2="196" stroke="#1F2937" stroke-width="1.2"/>
  <line x1="228" y1="196" x2="612" y2="196" stroke="#1F2937" stroke-width="1.2"/>
  <text x="228" y="212" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">−80</text>
  <text x="420" y="212" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#1F2937">0</text>
  <text x="612" y="212" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">+80</text>
  <text x="210" y="112" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">顺序测 · 第一次</text>
  <circle cx="434" cy="108" r="5" fill="#C8102E"/>
  <text x="446" y="112" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#A60F26">+6ms</text>
  <text x="210" y="144" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">顺序测 · 第二次</text>
  <circle cx="408" cy="140" r="5" fill="#C8102E"/>
  <text x="398" y="144" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#A60F26">−5ms</text>
  <text x="210" y="176" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">交错 · 配对差中位</text>
  <circle cx="432" cy="172" r="5" fill="#F08200"/>
  <text x="444" y="176" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#A60F26">+5ms</text>
  <text x="270" y="245" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">变体之间的 Δ</text>
  <rect x="280" y="236" width="14" height="10" fill="#C8102E"/>
  <text x="302" y="245" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#A60F26">+6ms</text>
  <text x="270" y="273" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">同一命令的漂移</text>
  <rect x="280" y="264" width="113" height="10" fill="#6B7280"/>
  <text x="401" y="273" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">47ms</text>
  <text x="24" y="298" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">效应 6 毫秒，漂移 47 毫秒：顺序测读到的通常是后者，符号会随轮次翻转。</text>
</svg>
:::

## 抄走

计时脚本 47 行（含空行），交错 + 配对差，改一次 `NODE_COMPILE_CACHE` 那行就能量自己的东西：

```js
// node bench.mjs 20 —— 两变体交错，报 p50 与配对差区间
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const N = Number(process.argv[2] || 20);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

function once(env) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const p = spawn(process.execPath, ['dist/index.js'], { env });
    let buf = '';
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error('timeout'));
    }, 30000);
    p.stdout.on('data', (b) => {
      buf += b;
      for (const line of buf.split('\n')) {
        if (!line.startsWith('{')) continue;
        const m = JSON.parse(line);
        if (m.id === 1) p.stdin.write('{"jsonrpc":"2.0",' +
          '"method":"notifications/initialized"}\n' +
          '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n');
        if (m.id === 2) {
          clearTimeout(timer);
          p.kill();
          return resolve(performance.now() - t0);
        }
      }
    });
    p.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":' +
      '{"protocolVersion":"2024-11-05","capabilities":{},' +
      '"clientInfo":{"name":"bench","version":"0"}}}\n');
  });
}

const A = [], B = [], d = [];
for (let i = 0; i < N; i++) {
  const a = await once({ ...process.env });
  const b = await once({ ...process.env, NODE_COMPILE_CACHE: './cc' });
  A.push(a); B.push(b); d.push(b - a);
}
const ds = [...d].sort((x, y) => x - y);
const lo = ds[0].toFixed(0), hi = ds[N - 1].toFixed(0);
console.log(`A p50=${med(A).toFixed(0)} B p50=${med(B).toFixed(0)}`);
console.log(`配对差中位=${med(d).toFixed(0)} 区间=[${lo},${hi}]`);
```

三条判据，比脚本更重要：

1. **小于 100 毫秒的差异，顺序测不算证据。** 报配对差区间和「更快的轮数占几成」，别只报一个 Δ。要拿它做 CI 门禁的话，阈值必须按漂移带宽设：这台机器上 p50 自己就能漂 47 毫秒，阈值定在 50 毫秒以内，每次提交都会随机红。
2. **先确认对照真的生效再比时间。** 编译缓存那组我先查了目录 1.8MB、279 个文件——缓存没写进去的话，那组数字测的是「什么都没改」。
3. **拆分表要允许不闭合。** 332 对 361，差的 29 毫秒写「未归因」，比硬摊到某一段上诚实得多；一旦硬摊，后面所有决策都建在那个假数上。

回到最初的问题：一个 21 工具的 MCP 服务，从 spawn 到能列出工具，在这台 Windows 机器上是 300 到 400 毫秒，其中 160 毫秒交给 SDK、24 毫秒交给曲线表、6 毫秒交给工具注册。这个量级不值得优化代码，值得优化的是不要在每次连接时都重新走一遍 npm。
