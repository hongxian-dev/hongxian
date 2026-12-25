---
title: 游标指向的卡被撤掉后，广场分页从头再来
date: 2026-12-25
summary: 用真实服务复现广场分页边界：游标卡被撤下或 TTL 清扫后，下一页不报错，而是静默回第一页并重发前两条。横评 findIndex、报错、键集比较、偏移量四种写法在五种场景下的数据，附 1000 卡逐页重扫成本与可抄改法。
tags: 游标分页, 键集分页, Node.js, 实测
---

前十三篇量过验签开销、退出码、冷启动、打包体积、版本漂移、信封校验、路径逃逸、并发写、工具清单 token、变异测试、限速窗口与规范化 JSON，分页一直是空白。这一篇的主角是 `packages/server/src/store.ts` 里最短的一行：

```js
const start = cursor
  ? all.findIndex((c) => cursorKey(c) === cursor) + 1
  : 0;
```

`cursorKey` 是 `uploaded_at|owner_hex` 拼接的字符串。问题就藏在 `findIndex` 的返回值里：游标指向的那张卡不在了，`findIndex` 返回 `-1`，`+1` 恰好是 `0`。分页不会报错，而是静默从第一条重新切一页。下面用真实 `createApp` 把这条路径跑出来，再横评四种游标写法，并量一量逐页重扫全池的代价。所有数字来自 2026-12-25 本次运行。

## 先说结论

| 写法 | 游标卡被撤后走完全程 | 伪造游标 | 结论 |
|---|---|---|---|
| A 现用 `findIndex + 1` | 12 条，去重 10，重复 2 | 200 静默回第一页 | 不报错但重发 |
| B 未命中即报错 | 第 2 页报错，只拿到 3/10 | 报错 | 安全但误伤合法删卡 |
| C 键集比较 `key > cursor` | 10 条，0 重复，0 漏 | 报错（格式校验） | 推荐 |
| D 偏移量 `offset` | 9 条，漏 1 | 报错 | 任意前置删除都漏项 |

另有两组数字：10 张卡按 `limit=3` 正常翻页是 3/3/3/1 共 4 页、10 条全唯一；1000 张卡单次全读 124.48ms，按 `limit=100` 翻完 10 页共 1272.28ms，是单次读取的 10.22 倍。

一句话读法：**游标不是位置指针，是排序键的边界。** 拿游标去数组里找下标，删除就会把它变成「从头开始」；拿游标去比较键，删除只是少一个元素。

## 实验现场

HEAD `68380af`，Windows x64，Node v24.14.0。脚本放在系统临时目录，不写仓库。服务端用真实 `ServerStore`（临时数据目录）与 `createApp`，通过 Hono 的 `app.request` 走真实路由（同进程，不经 TCP）。10 个真实 Ed25519 密钥各自注册（`POST /v2/identity/register`），再上传签名过的 `plaza_card`（`POST /v2/cards`），10 次全部 201，`uploaded_at` 10 个互不相同（每次间隔 6ms）。策略横评用同一份有序 10 条数据做纯函数实现；扫描成本用 1000 张同形状卡直写存储后计时。

## 一、正常翻页与游标长什么样

先看基线。池里 10 张卡，`GET /v2/cards?limit=3` 走到底：

```
p1 status = 200 n = 3
p1 cursor = 2026-12-25T12:49:05.936Z|184bcf4d8e85...dec69
p1 cursor length = 89
walk pages = [3, 3, 3, 1]   next_cursor = [cursor, cursor, cursor, null]
total = 10  unique = 10  dups = 0
```

游标 89 个字符：24 位 ISO 时间戳，加 1 位竖线，加 64 位 `owner_key_id` 的十六进制。带上 owner 十六进制是为了同一毫秒上传的卡也有确定键。一切正常时，这个设计没有任何毛病。

## 二、撤掉游标那一张，下一页回到开头

第一页拿到 3 张，记下 `next_cursor`（指向第 3 张卡）。然后用卡主的密钥签名 `DELETE /v2/cards/<指纹>` 把第 3 张撤下：

```
DELETE cursor card status = 200 body = {"withdrawn":true}
pool size after delete = 9
old page1 ids = ["6f333d", "dae41f", "7d8302"]
next page with old cursor: status = 200 n = 3
old page2 ids = ["6f333d", "dae41f", "00483d"]
next_cursor same as new page1 last? => true
after-old-cursor pages =
  [["6f333d","dae41f","00483d"],
   ["f2e25f","87b799","dcf40a"],
   ["5a1128","2bdaf4","3659f5"]]
combined total = 12  unique = 10  dups = 2
```

用旧游标请求，服务端返回 200 和 3 张卡，前两张与第一页一模一样；从旧游标继续翻到底，全程 12 条里有 10 个唯一键、2 个重复（`6f333d` 与 `dae41f` 各出现两次）。

这不是死循环：第二页返回的 `next_cursor` 指向现存卡，再下一页就接上了。代价是前一页的条目被重发一遍。注意出错条件很窄——**只有游标指向的那张卡不在了才触发**。把第一页第一张（非游标卡）撤掉再翻页，游标那张仍在，`findIndex` 能命中，下一页返回 3 张新卡且 `next_cursor` 为 null，没有重复。

再看 TTL 路径。6 张卡里让第 3 张 1.5 秒后过期，等 1.8 秒后先不清扫：

```
after expiry, before sweep: listed n = 6  expired card still listed? true
sweepExpired() = {"cards":1,"envelopes":0,"challenges":0}
after sweep: listed n = 5
next page with old cursor: status = 200 ids = ["6daa74","785cc7","3cedf6"]
client filterPlazaPool(page2, seen=page1):
  passed = 1  rejected = 2  reasons = ["已浏览过","已浏览过"]
```

两层事实叠在一起：列表不按 `expires_at` 过滤，过期卡在被清扫前照常返回；清扫把游标卡删掉后，下一页同样回到开头，客户端本地去重把重复的两张标成「已浏览过」，于是这一页本该给 3 张新卡，实际只剩 1 张。读源码可知清扫只在启动时和每小时的 `setInterval` 里触发（`packages/server/src/index.ts:49-57`，周期 3600_000ms）——**定时周期是读代码得到的，本次没有等一小时去实测**，只是直接调用 `store.sweepExpired()` 模拟清扫发生后的状态。

同一写法也出现在信箱 `listEnvelopes`（`store.ts:330`）。实测 4 封信、`limit=2`：第一页 `["1","2"]`、游标指向第 2 封；删掉第 2 封后再取，返回 `["1","3"]`、新游标指向第 3 封，第一封被重发。客户端 `mailbox_pull` 有 20 页防呆上限，所以不会无限转，但分页契约一样是坏的。

## 三、伪造游标：200，不是 400

换一个干净的 6 卡实例，直接传 `cursor=not-a-real-cursor`：

```
normal p1 status = 200 ids = ["253d5d", "27f7be", "aa84eb"]
forged cursor status = 200 n = 3 ids = ["253d5d", "27f7be", "aa84eb"]
forged == normal p1 ids? true
forged next_cursor === normal p1 next_cursor? true
```

状态码 200，条目与正常第一页逐项相同，连 `next_cursor` 都一样。服务端对游标内容零校验，任何字符串都走 `-1 + 1 = 0` 这条暗道。客户端如果因为网络重试或本地状态错乱传了旧游标，看到的不是「游标失效」，而是「又给我发了第一页」。语义上更麻烦的是：调用方拿不到任何可用于判断失败的信号，只能靠自己做内容去重，而游标本身已经把「出错」伪装成了「正常的一页」。

## 四、四种写法，五种场景

同样 10 张卡（C1–C10），`limit=3` 翻到 `next_cursor` 为 null 或报错为止，重复 = 总条数减唯一键数，漏 = 最终池里从未返回过的卡。横评结果：

| 场景 | A 现用 | B 报错 | C 键集 | D 偏移 |
|---|---|---|---|---|
| 无变更 | 10 条 / 0 重 | 10 条 / 0 重 | 10 条 / 0 重 | 10 条 / 0 重 |
| 撤掉游标卡 C3 | 12 条 / 重 2 | 第 2 页报错 / 缺 7 | 10 条 / 0 重 | 9 条 / 漏 1 |
| 撤掉第一页首卡 C1 | 10 条 / 0 重 | 10 条 / 0 重 | 10 条 / 0 重 | 9 条 / 漏 1 |
| 伪造游标 | 13 条 / 重 3 | 报错 / 缺 7 | 报错 / 缺 7 | 报错 / 缺 7 |
| 中途追加 C11 | 11 条 / 0 重 | 11 条 / 0 重 | 11 条 / 0 重 | 11 条 / 0 重 |

逐行看差别：

- **A 现用**：删游标卡后重发 2 条；伪造游标时回到第一页，但新 `next_cursor` 指向有效的 C3，后面又能接上，所以是 13 条、3 个重复，而不是卡死。
- **B 报错**：游标找不到就返回错误。不再静默给错数据，但合法的「卡刚被撤」也会让整个翻页中断；最终池 9 张里只拿到 3 张，7 张没返回。
- **C 键集**：不查下标，直接取 `key > cursor` 的剩余项。游标卡被删，边界还在，下一页从 C4 继续，10 条全唯一；伪造游标被格式校验拦成 400。代价是排序必须与键的字典序一致——现用排序只比 `uploaded_at`，相等时返回 0，键集版必须把 `cursorKey` 当排序比较器，否则同毫秒的卡跨页可能乱序。
- **D 偏移**：页码式 `slice(offset, offset+limit)`。删除任意一张前页项，后面整体前移，下一页跳过一条：删 C3 会漏 C4，删 C1 也会漏 C4。

B 与 C 的差别不在「要不要报错」，而在「删除算异常还是算正常」。游标卡被撤、被 TTL 清扫都是系统允许的常规事件，键集分页把它当作少一个元素继续走，调用方一次都不用重来；B 把这类事件升级成错误，客户端得自己实现「收到 400 就从第一页重扫」，否则翻页当场中断。C 的代价是正则与 `cursorKey` 格式绑死：服务端用 `new Date().toISOString()` 生成时间戳，格式永远是毫秒 ISO，将来若改时间戳精度，必须同步改正则，否则所有请求都会 400。D 唯一的长处是实现短，适合列表几乎不发生删除的场景；红线广场有主动撤卡和过期清扫，正好不在其列。

## 五、逐页重扫的成本

正确性之外，还有一笔固定开销：`listCards` 每次被调用都 `readdirSync` 整个目录、逐个 `readFileSync` 加 `JSON.parse`、排序，再切片。游标不减少任何一次读盘。用 1000 张卡（结构化后单张约 750 B，直写 store，先做一次 5 条预热读）计时：

```
single full read (1000) = 124.48 ms, items=1000
walk 10 pages (limit=100) total = 1272.28 ms
per page ms = [152.85, 127.62, 132.12, 151.34, 133.45,
               110.62, 111.26, 108.22, 116.45, 128.26]
rescan ratio = 10.22x
```

10 页就是 10 次全量扫描，累计 1272.28ms，平均每页 127ms，最慢 152.85ms、最快 108.22ms。绝对耗时依赖本机临时目录，换成 SSD 或容器 overlayfs 会变；10.22 倍来自「每页重扫」这个结构，不来自磁盘型号。1000 张卡在这个单线程服务里翻 10 页要占住 CPU 一秒多，量级已经不该忽略。

顺带说一句：十几张卡的实例上，A 的问题在「没有删除、没有过期」的真空里不会出现，这也是它一直没被现有测试抓到的原因；一旦引入主动撤卡、TTL 清扫或客户端长期缓存游标，重复页才会露面。CI 里加一条「撤掉游标卡再翻页」的用例，比任何人工回归都便宜。

:::raw
<svg viewBox="0 0 680 320" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
<text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="15" font-weight="700" fill="#1F2937">游标指向的卡被删后：下一页从第一页重来</text>
<line x1="340" y1="48" x2="340" y2="300" stroke="#E7E1D6" stroke-width="1"/>
<text x="24" y="66" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">第一页返回（limit=3）</text>
<rect x="24" y="80" width="84" height="40" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="66" y="105" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="13" fill="#1F2937">C1</text>
<rect x="122" y="80" width="84" height="40" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="164" y="105" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="13" fill="#1F2937">C2</text>
<rect x="220" y="80" width="84" height="40" rx="4" fill="#FDFBF7" stroke="#C8102E" stroke-width="2"/>
<text x="262" y="105" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="13" fill="#C8102E">C3</text>
<text x="168" y="138" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#C8102E">next_cursor → C3 的键</text>
<text x="24" y="170" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#F08200">撤卡 / TTL 清扫后：C3 不在池中</text>
<line x1="262" y1="178" x2="262" y2="194" stroke="#6B7280" stroke-width="1.5"/>
<polygon points="257,193 267,193 262,201" fill="#6B7280"/>
<text x="24" y="222" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">旧游标请求（仍在池中 9 张）</text>
<rect x="24" y="234" width="84" height="34" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="2"/>
<text x="66" y="256" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">C1</text>
<rect x="122" y="234" width="84" height="34" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="2"/>
<text x="164" y="256" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">C2</text>
<rect x="220" y="234" width="84" height="34" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="262" y="256" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">C4</text>
<text x="24" y="292" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#C8102E">findIndex = -1 → +1 = 0 → 从第 1 条重切 3 张</text>
<text x="356" y="66" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">把两页拼起来看</text>
<text x="356" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">第 1 页</text>
<rect x="356" y="98" width="64" height="34" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="2"/>
<text x="388" y="120" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">C1</text>
<rect x="430" y="98" width="64" height="34" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="2"/>
<text x="462" y="120" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">C2</text>
<rect x="504" y="98" width="64" height="34" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="536" y="120" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">C3</text>
<text x="356" y="160" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">第 2 页（旧游标）</text>
<rect x="356" y="168" width="64" height="34" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="2"/>
<text x="388" y="190" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">C1</text>
<rect x="430" y="168" width="64" height="34" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="2"/>
<text x="462" y="190" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">C2</text>
<rect x="504" y="168" width="64" height="34" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="536" y="190" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">C4</text>
<rect x="572" y="176" width="14" height="14" rx="2" fill="#F08200"/>
<text x="592" y="188" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#F08200">重复</text>
<text x="356" y="238" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">全程 12 条 · 唯一 10 · 重复 2</text>
<text x="356" y="264" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">不是死循环：新游标指向 C4，下一页接上</text>
<text x="356" y="288" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">删除非游标卡（如 C1）不触发，游标仍能命中</text>
</svg>
:::

上图的 12 条来自第二节真实请求的拼接：第一页 3 条加旧游标之后三页共 9 条，去重后 10 条。

:::raw
<svg viewBox="0 0 680 240" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
<text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="15" font-weight="700" fill="#1F2937">1,000 张卡：单次全读 124.48ms，逐页 10 次共 1,272.28ms</text>
<text x="24" y="54" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">两段同比例（0.30 px/ms）；条长按耗时绘制，limit=100</text>
<text x="24" y="96" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" fill="#1F2937">单次全读 1000 张</text>
<rect x="200" y="78" width="37" height="26" rx="3" fill="#6B7280"/>
<text x="250" y="96" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#6B7280">124.48 ms</text>
<text x="24" y="144" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" fill="#1F2937">逐页 10 页累计</text>
<rect x="200" y="126" width="382" height="26" rx="3" fill="#C8102E"/>
<text x="200" y="174" font-family="ui-monospace,Consolas,monospace" font-size="13" fill="#C8102E">1,272.28 ms（每页 108.22–152.85 ms）</text>
<text x="486" y="98" font-family="ui-monospace,Consolas,monospace" font-size="20" font-weight="700" fill="#C8102E">10.22×</text>
<text x="486" y="116" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">逐页累计 ÷ 单次全读</text>
<text x="24" y="210" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">测于本机临时目录（1000 个约 750 B 的 JSON 文件，预热一次后计时）；游标每次都会重读全池并排序</text>
</svg>
:::

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
<text x="24" y="28" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="15" font-weight="700" fill="#1F2937">游标卡 C3 被删后：四种写法把哪几张交给了调用方</text>
<rect x="24" y="42" width="12" height="12" rx="2" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="42" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#374151">返回一次</text>
<rect x="108" y="42" width="12" height="12" rx="2" fill="#F08200"/>
<text x="126" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#F08200">重复返回</text>
<rect x="206" y="42" width="12" height="12" rx="2" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="224" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#C8102E">最终池里漏掉</text>
<rect x="320" y="42" width="12" height="12" rx="2" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
<text x="338" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">已撤下 / 未轮到</text>
<text x="24" y="92" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">A 现用</text>
<text x="24" y="108" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#6B7280">findIndex+1</text>
<rect x="176" y="78" width="34" height="26" rx="3" fill="#F08200"/>
<text x="193" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#FDFBF7">C1</text>
<rect x="213" y="78" width="34" height="26" rx="3" fill="#F08200"/>
<text x="230" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#FDFBF7">C2</text>
<rect x="250" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
<text x="267" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">C3</text>
<rect x="287" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="304" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C4</text>
<rect x="324" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="341" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C5</text>
<rect x="361" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="378" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C6</text>
<rect x="398" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="415" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C7</text>
<rect x="435" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="452" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C8</text>
<rect x="472" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="489" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C9</text>
<rect x="509" y="78" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="526" y="95" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C10</text>
<text x="556" y="95" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#1F2937">12 条 重 2</text>
<text x="24" y="138" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">B 报错</text>
<text x="24" y="154" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#6B7280">未命中即 400</text>
<rect x="176" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="193" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C1</text>
<rect x="213" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="230" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C2</text>
<rect x="250" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
<text x="267" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">C3</text>
<rect x="287" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="304" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C4</text>
<rect x="324" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="341" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C5</text>
<rect x="361" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="378" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C6</text>
<rect x="398" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="415" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C7</text>
<rect x="435" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="452" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C8</text>
<rect x="472" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="489" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C9</text>
<rect x="509" y="124" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="526" y="141" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C10</text>
<text x="556" y="141" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#C8102E">报错 缺 7</text>
<text x="24" y="184" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">C 键集</text>
<text x="24" y="200" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#6B7280">key &gt; cursor</text>
<rect x="176" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="193" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C1</text>
<rect x="213" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="230" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C2</text>
<rect x="250" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
<text x="267" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">C3</text>
<rect x="287" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="304" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C4</text>
<rect x="324" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="341" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C5</text>
<rect x="361" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="378" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C6</text>
<rect x="398" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="415" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C7</text>
<rect x="435" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="452" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C8</text>
<rect x="472" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="489" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C9</text>
<rect x="509" y="170" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="526" y="187" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C10</text>
<text x="556" y="187" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#1F2937">10 条 0 漏</text>
<text x="24" y="230" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">D 偏移</text>
<text x="24" y="246" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#6B7280">slice(offset)</text>
<rect x="176" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="193" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C1</text>
<rect x="213" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="230" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C2</text>
<rect x="250" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
<text x="267" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">C3</text>
<rect x="287" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
<text x="304" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">C4</text>
<rect x="324" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="341" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C5</text>
<rect x="361" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="378" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C6</text>
<rect x="398" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="415" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C7</text>
<rect x="435" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="452" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C8</text>
<rect x="472" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="489" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C9</text>
<rect x="509" y="216" width="34" height="26" rx="3" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
<text x="526" y="233" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">C10</text>
<text x="556" y="233" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#C8102E">9 条 漏 1</text>
<text x="24" y="278" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">起始 10 张、limit=3；C3 在第 1 页返回后被撤下，最终池 9 张；左列标注写法，右列标注全程条数与异常</text>
</svg>
:::

## 能直接抄走的改法

把「查下标」换成「比键」，并给游标加形状校验（下面示意改法未提交进仓库）：

```js
const CURSOR_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\|[0-9a-f]{64}$/;

function cursorKey(card) {
  return `${card.uploaded_at}|${hexOf(card.envelope.meta.owner_key_id)}`;
}

function listCards(cursor, limit) {
  if (cursor !== null && !CURSOR_RE.test(cursor)) {
    return { error: 'cursor 非法' };
  }
  const all = this.listFiles('cards')
    .map((f) => this.readJson(`cards/${f}`))
    .filter((c) => c !== null)
    .sort((a, b) => {
      const ka = cursorKey(a), kb = cursorKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  const rest = cursor
    ? all.filter((c) => cursorKey(c) > cursor)
    : all;
  const items = rest.slice(0, limit);
  const next = rest.length > limit
    ? cursorKey(items[items.length - 1])
    : null;
  return { items, next_cursor: next };
}
```

路由层接住错误，别让 `error` 混进正常响应：

```js
const page = store.listCards(cursor, limit);
if (page.error) return c.json({ error: page.error }, 400);
```

三点说明：

1. 排序比较器必须换成完整的 `cursorKey`，不能只比 `uploaded_at`。否则同一毫秒上传的卡在排序里是并列，字典序与数组序不一致，键集过滤会跨页错位。
2. `listEnvelopes` 同理：把 `card_id` 当键做 `>` 过滤，或至少改成「未命中返回 400」；不要保留 `-1 + 1 = 0`。
3. 仓库现有测试 `packages/server/test/store.test.ts:81-95` 只覆盖无变更翻页（5 张、`limit=2`、三页取尽），没有删卡、没有非法游标。建议补两条：翻完第一页后撤掉游标卡，断言下一个页从下一张开始且无重复；传 `cursor=garbage`，断言 400。

键集只解决正确性，不解决第五节的重扫成本：每次调用仍然全量读目录。要省掉 10.22 倍那笔开销，得在内存里缓存排序结果或维护目录索引——那又是另一个话题，本次没有实测，不写进结论。

## 边界与适用范围

本次只在 Windows x64、Node v24.14.0、临时目录文件系统上测；HTTP 层走同进程 `app.request`，没有经过 TCP、nginx 与容器 overlayfs，绝对毫秒数换成生产环境会变，正确性结论与「每页全量重扫」的结构不随环境改变。TTL 部分直接调用 `store.sweepExpired()` 模拟清扫，没有等源码里 1 小时的定时器；「清扫只在启动和每小时一次」来自读 `packages/server/src/index.ts`，未做实机计时。

回到那一行 `findIndex(...) + 1`：它的默认分支是 `0`，这是把「游标失效」写成了「从头再来」。键集比较的成本只多一次字符串比较，换掉的却是一整类删除、过期、伪造游标导致的重复页面。
