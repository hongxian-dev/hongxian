---
title: 月老安装包 22MB：96% 是第三方依赖
date: 2026-12-15
summary: 实装 @hongxian/mcp@0.1.2，给 106 个包逐个称重：SDK 及依赖 14.26MB、密码学 7.11MB，自有四包仅 0.84MB；再用解析钩子看握手时真正加载的文件，并实测四种锁法哪种能起来。
tags: npm, 依赖体积, 版本漂移, 实测
---

上一篇量的是「启动要等多久」，这篇换一把秤，称「装到本地占多大」。上一篇末尾顺手提过一句：全局装完后 `node_modules` 31MB、106 个包、自家代码占不到 2%——那是 `du -sk` 的块分配口径，也没有拆开看「谁贡献的」和「启动时用没用到」。这篇把那句话拆成三个能复查的问题：22MB 由谁贡献，装下来的包握手时解析了几个，改版本范围能不能安全瘦身。

## 先说结论

每次都在一个全新的空目录里 `npm install @hongxian/mcp@0.1.2 --omit=dev`，再跑同一段握手脚本（`initialize` → `notifications/initialized` → `tools/list`）：

| 装法 | 实装结果 | 磁盘 | 握手结果 |
|---|---|---|---|
| 默认安装，范围由 npm 解析 | 106 包 / 4640 文件 | 22.22MB | 通过，返回 21 个工具 |
| 锁 SDK 1.12.0 + zod 3.24.1 | 101 包 / 2685 文件 | 17.73MB | 启动失败：`ERR_PACKAGE_PATH_NOT_EXPORTED` |
| 再补锁 zod-to-json-schema 3.24.6 | 101 包 / 2686 文件 | 17.73MB | 启动失败：`server.registerPrompt is not a function` |
| 只把 @noble/hashes 对齐到 1.8.0 | 105 包 / 4393 文件 | 21.12MB | 通过，返回 21 个工具 |

前两种「省 4.49MB」的锁法装得上、起不来；唯一能跑又立刻省下空间的是消掉重复的 hashes，省 1.10MB。而体积大头既不是我们的代码，也不是密码学，是 MCP SDK 拖进来的整套 HTTP 栈和 zod。

## 测试台

Windows 10.0.26300，node v24.14.0，npm 11.9.0，同一天、同一个 registry 状态下串行执行。每个方案一个独立目录，`npm init -y` 后只装生产依赖。

称重脚本读 `package-lock.json` 的 `packages` 列表，对每个已安装目录逐文件 `stat` 求和，嵌套 `node_modules` 单独归到子包、不重复计入父包。这里统一用文件字节数：同一个 `node_modules`，`du -sk` 报 31741KB（4KB 块对齐会放大），文件字节合计 22749KB，即 22.22MB。文章里的「磁盘」都是后者。数包数可以偷懒用 `npm ls --all --parseable | wc -l`，本次输出 107 行（含根目录 1 行，即 106 个包）；但它给不了每个包多大。

握手脚本用 `spawn` 拉起 `node_modules/@hongxian/mcp/dist/index.js`，按行收发 JSON-RPC，收到 `id=2` 的 `tools/list` 响应就记下工具数并关闭 stdin。

:::raw
<svg viewBox="0 0 680 270" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　22.22MB 的依赖占用构成（按首次引入方归组）</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">@hongxian/mcp@0.1.2 干净目录安装；文件字节合计 22.22MB，共 106 个包</text>
  <text x="640" y="78" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">满条 22.22MB</text>
  <rect x="40" y="86" width="385" height="44" rx="3" fill="#1F2937"/>
  <rect x="425" y="86" width="192" height="44" rx="3" fill="#C8102E"/>
  <rect x="617" y="86" width="23" height="44" rx="3" fill="#F08200"/>
  <text x="50" y="113" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">SDK 组 14.26MB · 64%</text>
  <text x="435" y="113" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">密码学 7.11MB · 32%</text>
  <line x1="628" y1="130" x2="628" y2="150" stroke="#F08200" stroke-width="1"/>
  <text x="640" y="164" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#A60F26">自有四包 0.84MB · 4%</text>
  <rect x="40" y="180" width="10" height="10" rx="2" fill="#1F2937"/>
  <text x="58" y="190" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">SDK 及其传递依赖：95 个包，含 zod 3.43MB、hono 1.26MB、ajv 0.99MB</text>
  <rect x="40" y="204" width="10" height="10" rx="2" fill="#C8102E"/>
  <text x="58" y="214" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">密码学生态：@noble/curves 2.01MB、hash-wasm 1.72MB、两份 hashes 各 1.12MB</text>
  <rect x="40" y="228" width="10" height="10" rx="2" fill="#F08200"/>
  <text x="58" y="238" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">自有四包：439 + 189 + 186 + 51KB = 0.84MB，196 个文件</text>
  <text x="24" y="260" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">口径：node_modules 内文件字节合计 22.22MB；其中 .d.ts 与 .map 合计 7.34MB，约占三分之一。</text>
</svg>
:::

## 22MB 里谁最重

按「第一次把它拉进来的直接依赖」归组，106 个包的字节归属是这样：

| 归属 | 包数 | 字节 | 占比 | 最重的几个 |
|---|---|---|---|---|
| SDK 及其传递依赖 | 95 | 14.26MB | 64% | SDK 4.28MB、zod 3.43MB、hono 1.26MB、ajv 0.99MB |
| 密码学生态 | 7 | 7.11MB | 32% | curves 2.01MB、hash-wasm 1.72MB、两份 hashes 共 2.19MB |
| 自有四个包 | 4 | 0.84MB | 4% | mcp 439KB、core 189KB、schema 186KB、crypto 51KB |

自己的四个包发布时压缩后合计 259.7kB、解开 866.2kB，装进 `node_modules` 是 0.84MB、196 个文件——连零头都算不上。四个包里最重的 mcp 439KB，而它依赖的 `@modelcontextprotocol/sdk` 自己就 4.28MB，再加 SDK 拉进来的 hono、ajv、express、jose、eventsource 等一大堆 HTTP 相关包。

两个细节值得单独看。第一，全部文件里有 7.34MB 是类型声明（`.d.ts` 3.13MB）和 source map（`.map` 4.21MB），它们不参与运行，但 npm 照样下载、解包、落盘。第二，zod 装到 3.25.76，包里同时带了 `v3/`（442KB）、`v4/`（1387KB）和 `src/`（1668KB），合计 3.43MB。`@hongxian/schema` 与 mcp 的源码里全是 `import { z } from 'zod'`，没有一处引用 `zod/v4`；多出来的那一套不会因为不用就少占一个字节。

还有一层是「谁把谁拉进来」。`npm ls --all` 里 zod 同时挂在 schema 和 SDK 的 `zod-to-json-schema` 下面；hono 和 ajv 只挂在 SDK 下面；`@noble/*`、`@scure/*` 和 `hash-wasm` 只挂在 crypto 下面。归因表按「第一次引入它的直接依赖」分桶，SDK 桶装走了 95 个包，密码学桶 8 个包（含自有的 crypto 包），剩下三个自有包各自独立。分组不会改变总字节，但决定了你要动手时该找谁。

## 装下来 106 个包，握手只解析 18 个

装下来的东西和跑起来真正碰到的东西是两件事。写一个预加载脚本，用 `node:module` 的 `registerHooks` 记录每一次 `resolve` 到的 `file:` URL，再用 `node --import` 拉起月老跑同一条握手：

- 解析到的 `node_modules` 文件 285 个，合计 2043KB（约 2.00MB）；
- 涉及 18 个包，占 106 个包的 17%；文件数占 4640 的 6%，字节占 22.22MB 的 9%；
- 按文件数排前几：zod 84、ajv 63、zod-to-json-schema 39、@hongxian/mcp 21、SDK 16；
- 18 个包的全名单：ajv、ajv-formats、@hongxian/core、@hongxian/crypto、@hongxian/mcp、@hongxian/schema、@modelcontextprotocol/sdk、@noble/ciphers、@noble/curves、@noble/hashes、@scure/base、@scure/bip39、fast-deep-equal、fast-uri、hash-wasm、json-schema-traverse、zod、zod-to-json-schema；
- 剩下 88 个包、约 20.2MB 的字节，在本次握手中一次都没被解析，包括 express、hono、jose、eventsource、ip-address。

这里顺手记一个踩坑：Windows 上给 `node --import` 直接传 `D:/.../trace-hook.mjs` 这种裸路径，会报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`（Received protocol 'd:'），必须传 `file://` URL，用 `pathToFileURL(...).href` 拼出来。预加载钩子记录的是本次模块解析经过的文件 URL，不测加载耗时；拿它对照「装了多少、碰了多少」刚好，拿它测性能则不行。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　装下来的 106 个包，握手时只解析了 18 个</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">module.registerHooks 记录本次 resolve 到的 node_modules 文件，范围到 tools/list 响应为止</text>
  <rect x="24" y="59" width="9" height="9" rx="2" fill="#E7E1D6"/>
  <text x="38" y="68" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">装下来</text>
  <rect x="90" y="59" width="9" height="9" rx="2" fill="#C8102E"/>
  <text x="104" y="68" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">握手时解析到</text>
  <text x="138" y="103" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">包数</text>
  <rect x="150" y="88" width="450" height="16" rx="2" fill="#E7E1D6"/>
  <text x="592" y="100" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#1F2937">106 个包</text>
  <rect x="150" y="110" width="76" height="16" rx="2" fill="#C8102E"/>
  <text x="234" y="122" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#C8102E">18 个 · 17%</text>
  <text x="138" y="169" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">文件数</text>
  <rect x="150" y="154" width="450" height="16" rx="2" fill="#E7E1D6"/>
  <text x="592" y="166" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#1F2937">4640 个文件</text>
  <rect x="150" y="176" width="28" height="16" rx="2" fill="#C8102E"/>
  <text x="186" y="188" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#C8102E">285 个 · 6%</text>
  <text x="138" y="235" text-anchor="end" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">磁盘字节</text>
  <rect x="150" y="220" width="450" height="16" rx="2" fill="#E7E1D6"/>
  <text x="592" y="232" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#1F2937">22.22MB</text>
  <rect x="150" y="242" width="41" height="16" rx="2" fill="#C8102E"/>
  <text x="199" y="254" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#C8102E">2.00MB · 9%</text>
  <text x="24" y="284" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">口径：本次握手中被解析到的文件样本，不等于常驻内存；未解析的 88 个包合计约 20.2MB。</text>
</svg>
:::

需要说清口径：这只覆盖到 `tools/list` 返回为止，别的工具调用之后可能再解析更多模块（例如签名路径），所以 2.00MB 是一次握手的下界观测，不是内存占用。但「express、hono、jose 装着却连模块加载都没走到」这件事本身，已经足够说明 SDK 的体积构成：它把 stdio 和 HTTP 两种传输的依赖一起声明，用 stdio 的人替 HTTP 栈付了磁盘。

## 四种锁版本装法的实测

既然 22MB 里只有 0.84MB 是自己的，最直觉的动作就是锁版本。做了四组对照，每组都独立装、独立跑握手：

**第一组，只锁 SDK 和 zod。** 在 `package.json` 加 `overrides`，把 `@modelcontextprotocol/sdk` 钉到 `1.12.0`、`zod` 钉到 `3.24.1`。安装过程零报错，`added 101 packages`，磁盘从 22.22MB 降到 17.73MB，文件从 4640 降到 2685。但握手第一帧就退出：

```
Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath './v3' is not
defined by "exports" in .../node_modules/zod/package.json
imported from .../node_modules/zod-to-json-schema/dist/esm/selectParser.js
```

原因是 `zod-to-json-schema` 的 `^3.24.1` 解析到了 3.25.2，它的 `peerDependencies` 写着 `zod: ^3.25.28 || ^4` 并且 import 了 `zod/v3`，而 3.24.1 没有导出这个子路径。只降 zod 不降它的下游，等于自己造了一个 npm 不报错的坏组合。这 4.49MB 的差额里，zod 从 3.43MB 降到 678KB 占了大头（约 2.77MB），其余约 1.7MB 是 SDK 1.32.2 才带的 HTTP 相关包没被装上；文件数则从 4640 降到 2685，仅 zod 一个包就少了五百多个文件。

**第二组，把下游也一起锁。** 再加一条 `zod-to-json-schema: 3.24.6`，安装通过，101 包、17.73MB。握手仍然失败，报错换了：

```
TypeError: server.registerPrompt is not a function
    at createServer (.../node_modules/@hongxian/mcp/dist/server.js:108)
```

这回是 SDK 1.12.0 没有 `registerPrompt` 这个 API。也就是说 `@hongxian/mcp` 声明的是 `^1.12.0`，但声明的最低版本根本跑不起来；这个下限从未被冒烟验证过，具体从哪个版本才有 `registerPrompt`，本篇没有逐版本定位。

**第三组，只对齐 hashes。** 不加 SDK 和 zod 的锁，只加 `overrides: { "@noble/hashes": "1.8.0" }`。结果 105 包、21.12MB、4393 文件，`npm ls @noble/hashes` 显示 curves、crypto、bip39 三处全部 deduped 到 1.8.0，握手正常返回 21 个工具。省下 1.10MB、247 个文件。根源是 `@noble/curves@1.9.7` 精确依赖 `@noble/hashes: 1.8.0`，而 `@hongxian/crypto` 声明的 `^1.8.0` 解析到 1.8.2，两份并存各 1.12MB。

:::raw
<svg viewBox="0 0 680 320" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　改 package.json 锁版本：四种装法的实测结果</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">每次在独立空目录安装后跑同一握手（initialize → tools/list），失败信息取真实报错</text>
  <line x1="24" y1="122" x2="656" y2="122" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="24" y1="180" x2="656" y2="180" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="24" y1="238" x2="656" y2="238" stroke="#E7E1D6" stroke-width="1"/>
  <text x="24" y="86" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">默认安装（全部按 ^ 取最新）</text>
  <text x="24" y="104" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">106 包 · 22.22MB · 4640 文件</text>
  <text x="430" y="86" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">✓ 通过，21 个工具</text>
  <text x="430" y="104" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">SDK 1.32.2 · zod 3.25.76</text>
  <text x="24" y="144" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">锁 SDK 1.12.0 + zod 3.24.1</text>
  <text x="24" y="162" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">101 包 · 17.73MB · 2685 文件（少 4.49MB）</text>
  <text x="430" y="144" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">✗ 启动失败</text>
  <text x="430" y="162" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#A60F26">ERR_PACKAGE_PATH_NOT_EXPORTED</text>
  <text x="24" y="202" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">再补锁 zod-to-json-schema 3.24.6</text>
  <text x="24" y="220" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">101 包 · 17.73MB · 2686 文件</text>
  <text x="430" y="202" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">✗ 启动失败</text>
  <text x="430" y="219" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#A60F26">TypeError: server.registerPrompt</text>
  <text x="430" y="231" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#A60F26">is not a function</text>
  <text x="24" y="260" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">只对齐 @noble/hashes 1.8.0</text>
  <text x="24" y="278" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">105 包 · 21.12MB · 4393 文件（少 1.10MB）</text>
  <text x="430" y="260" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">✓ 通过，21 个工具</text>
  <text x="430" y="278" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">三处引用全部 deduped 到 1.8.0</text>
  <text x="24" y="312" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">省下 4.49MB 的那两组装得上跑不起来；能跑又省下的 1.10MB 来自消除重复 hashes。</text>
</svg>
:::

三组对照放在一起看，规则很清楚：体积结论必须附带「起没起来」。前两组省得多，但一次 npm install 没报错不代表装出来能跑，peer 约束、子路径导出、API 下限任意一项错位，省下的空间都白搭；第三组省得少，却是唯一可以复制到线上的答案。

还要补一条适用边界：`overrides` 只在「使用方自己拥有 package.json」时生效。月老的分发路径里有一种是宿主按 `npx -y @hongxian/mcp@0.1.2` 或全局安装直接拉起，那种场景下子依赖树完全由包自己的声明决定，用户写不了 overrides。所以第三组的 1.10MB 只是证明了「若把声明对齐就能省这么多」，真正的修法在 `@hongxian/crypto` 的依赖声明里，而不是让每个用户去改配置。

再把这 22.22MB 按「功能成本」算一笔账：自有四包 0.84MB，加上密码学依赖 7.11MB，是月老这套东西真正用到的部分；SDK 桶的 14.26MB 里，zod 占 3.43MB、SDK 本体 4.28MB，剩下约 6.55MB 是 HTTP 栈和零碎依赖。若哪天想让用户少下一点，先看那 6.55MB 里哪些在 stdio 路径上永远不加载，比抠自家的 0.84MB 或加密算法的源码体积更有意义；但删依赖前需要逐工具调用追踪加回归测试，这篇只做完了握手这一步。

## 可以直接抄走的脚本

**称重脚本**，放任意目录，`node weigh.mjs <装好的目录>`，输出与本文同口径的字节数：

```js
// weigh.mjs — node weigh.mjs ./app
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
const app = path.resolve(process.argv[2]);
const lockPath = path.join(app, 'package-lock.json');
const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const keys = Object.keys(lock.packages).filter(Boolean);
const size = (dir) => readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.name !== 'node_modules')
  .reduce((sum, e) => {
    const p = path.join(dir, e.name);
    return sum + (e.isDirectory() ? size(p) : statSync(p).size);
  }, 0);
const rows = keys.map((k) => [
  k.replace(/^node_modules\//, ''), size(path.join(app, k)),
]);
rows.sort((a, b) => b[1] - a[1]);
for (const [name, bytes] of rows.slice(0, 10)) {
  console.log((bytes / 1048576).toFixed(2).padStart(6), 'MB', name);
}
const total = rows.reduce((s, r) => s + r[1], 0);
console.log('TOTAL', (total / 1048576).toFixed(2), 'MB', keys.length);
```

**解析追踪脚本**，`node --import ./trace-hook.mjs <入口>` 启动服务，`TRACE_OUT` 指向输出 JSON，跑完握手后统计 URL 落在哪个包目录：

```js
// trace-hook.mjs
import { registerHooks } from 'node:module';
import { writeFileSync } from 'node:fs';
const seen = new Set();
const out = process.env.TRACE_OUT;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const r = nextResolve(specifier, context);
    if (r?.url?.startsWith('file:')) {
      seen.add(r.url);
      if (out) writeFileSync(out, JSON.stringify([...seen]));
    }
    return r;
  },
});
```

**给维护者的三条改法**（前两条只验证了问题存在，尚未改包发布；第三条是测试过的有效组合）：

1. `@modelcontextprotocol/sdk` 的下限 `^1.12.0` 实测跑不起来，需要抬到实测能启动的版本，并把这条握手加进发布前冒烟；具体最低版本待定位。
2. `zod` 的 `^3.24.1` 与 `zod-to-json-schema` 的 peer 约束会一起漂到 3.25.x，单点锁 zod 会炸在 `zod/v3` 子路径；要收紧必须同时验证整条链。
3. 把 `@hongxian/crypto` 的 `@noble/hashes` 声明对齐 `@noble/curves` 精确要求的 1.8.0（或升级 curves），可以消掉重复的那份 1.12MB；使用方用 `overrides` 已实测可行，包自身改完重发后的效果待下一版验证。

最后留一句边界：这篇没有尝试「删掉 SDK 的 HTTP 依赖还能不能工作」。能确认的只是，在 stdio 握手这一步，那 88 个包没有被解析到；要据此做减法，得另做一次逐工具调用的追踪和回归测试。
