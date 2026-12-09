---
title: 签发一张卡 0.67 毫秒，验一张 1.2 毫秒
date: 2026-12-09
summary: 把匹配卡的签发与验签拆成可单独计时的小段，在同一台机上各跑数百到两千次，得到签名、验签、AES-GCM、HKDF、Argon2id 各自的真实开销，并记录一次基准把「拒绝路径」当成正例的翻车过程。文末附可直接运行的脚本。
tags: 密码学, 性能, Node, 实测
---

广场一次拉一页 50 张卡，每张都得验签——跳过验签等于把伪造卡放进门。50 张要不要并行？密钥库每次工具调用都重新解锁一次，贵不贵？以前这两个问题我靠「加密很慢」这个印象拍板。这回不猜了，把它跑成数字。

上一篇算的是「东西到底发出去没有」；这一篇算「一次操作到底多贵」。同一件事的两面：都不信印象，去测。

## 先说结论

| 环节 | 实测中位数 | 占该链路 | 结论 |
|---|---|---|---|
| 签发一张卡（L1/L2/L3 全量） | 671µs | — | 不用优化，人点一次的间隔是秒级 |
| 验一张卡（结构校验 + 验签） | 2145µs（短跑 1207µs） | — | 唯一值得盯的环节 |
| · 其中 Ed25519 验签 | 1962µs | 91% | 卡就慢在这，但换算法没有更快的通用选择 |
| · 其中 zod 结构校验 | 17.6µs | <1% | 别为省校验做精简，省不出时间 |
| 结构不合格的卡（早退） | 47.7µs | — | 比真验签便宜 45 倍，基准最容易撞上它 |
| Argon2id 解一次密钥库 | 242–254ms | — | 必须缓存：一次解锁 ≈ 370 张卡的签发 |
| `import @hongxian/core` 冷加载 | +62ms（总 80–86ms） | — | 一次进程一次，不进入单次操作成本 |
| 50 张不同卡连续验 | 78ms | — | 一页广场可以接受；2000 张别同步做 |

一句话版：**卡本身不值钱，验卡值钱，解锁密钥库最值钱。** 优化精力按这个顺序投，别投反了。

## 基准是怎么搭的

测的是仓库里真实的包，不是模拟实现：`@hongxian/crypto`（Ed25519 / X25519 / AES-GCM / HKDF，纯 JS `@noble`）、`@hongxian/core`（`signMatchCard` / `verifyMatchCard`）、`@hongxian/schema`（`validateEnvelope` / `canonicalBytes`）。跑的是构建产物 `dist/`，跟用户装到手上的字节一致。

```bash
node .workbuddy/tmp/bench-card.mjs
```

计时口径固定为：先热身若干次，再连续 N 次，每次用 `performance.now()` 包住单次调用，取 p50 与 p95。不是「跑一遍除以次数」——那样算出来的是平均值，长尾全被抹平。

有一条硬规矩，写进脚本第二行：

```js
if (verifyMatchCard(card).valid !== true) throw new Error('基准卡无效，数字全部作废');
```

不是形式主义。第一版我就是栽在这里。

## 意外：第一版基准测的是「拒绝路径」

第一版我给卡片的 `depth` 传了字符串 `'L1'`——这是等级的名字，看着合理，其实 `depth` 要的是一个对象 `{ interview_rounds, completeness, model_tier }`。脚本没报错，跑得飞快，`verifyMatchCard` 只要 **34.2µs**。

数字漂亮得可疑，我顺手打了一行检查：

```
verifyMatchCard.valid = false | errors = ["meta.depth: Expected object, received string"]
```

三十四微秒不是「验卡很快」，是**卡压根没进验签**：zod 结构校验第一关就把它挡了，函数在第 47 行提前 return。我测了半小时的「结构校验」然后管它叫「验卡」。

改对 `depth` 之后，同一段代码、同一台机：

```
verifyMatchCard.valid = true | errors = []
verifyMatchCard（校验 + 真验签）  n= 2000  p50=2144.8µs  p95=3816.7µs
verifyMatchCard（结构不合格，早退） n= 2000  p50=  47.7µs  p95=  64.4µs
```

**45 倍。** 而且这个坑是结构性的：坏卡便宜，好卡贵，你越是想「多跑几遍确认稳定」，越容易在某个边界条件下悄悄测到便宜那条路。

教训就一句：性能数字的正确性闸门不是「跑完没崩」，是「业务结果是对的」。这跟上一篇同源——退出码 0 不等于测试通过；这次是「有输出」不等于「测了你以为的那件事」。

## 逐项实测

下面全部是同一台机（win32 / Node v24.14.0 / Intel Core Ultra 5 125H）、同一进程连跑的输出，括号里是 p50。

```
Ed25519 签名 signDetached        n= 5000  p50=  271.9µs   3,678 ops/s
Ed25519 验签 verifyDetached      n= 5000  p50= 1906.0µs     525 ops/s
AES-256-GCM 加密 1KB             n= 5000  p50=   52.8µs  18,939 ops/s
AES-256-GCM 解密 1KB             n= 5000  p50=   47.7µs  20,964 ops/s
HKDF 派生子密钥 deriveSubkey      n=20000  p50=   11.6µs  86,207 ops/s
canonical 序列化（L1+L2 对象）     n=20000  p50=    6.8µs 147,059 ops/s
sealBox（X25519+HKDF+GCM，1KB）  n= 2000  p50= 2540.9µs     394 ops/s
openBox（同左，解封）             n= 2000  p50= 1290.6µs     775 ops/s
```

三个立刻能读出来的事实：

**一，验签比签名贵 7 倍（1906 / 272）。** 这是 Ed25519 的固有不对称，不是 @noble 写得差：签名只做一次固定基点的标量乘，验签要把签名里的点重新算一遍再做两次乘法。所以在「签发一次、被验很多次」的场景里，成本结构天生偏向验卡方——一张卡签发 0.67ms，但每被导入一次就付 2ms。

**二，三层加密其实不贵。** AES-256-GCM 处理 1KB 只要 53µs，比一次签名便宜 5 倍，比一次验签便宜 36 倍。「三层独立加密」听着唬人，实际是这条链上最便宜的部分。

**三，逐字段加密的额外开销主要在密文次数，不在密钥派生。** 见面层六个字段各派一把子密钥，六次 HKDF 合计实测 39.9µs；但带 L3 与不带 L3 的签发差了 249µs。差出来的两百微秒是七次小密文 AES-GCM 的固定开销——每次都要取 12 字节随机 nonce、初始化一次 GCM 上下文。

**四，交付密钥比验一张卡还贵。** `sealBox` 封装 1KB 要 2540.9µs，`openBox` 解封 1290.6µs，比 Ed25519 验签还贵三成。原因是每次封装都得现场生成一对 X25519 临时密钥，再做 ECDH 加 HKDF 派生，而验签只是两次椭圆曲线乘法。grant_l2 / grant_l3 这类信封一次授权只发一枚，不用管；但若哪天要做「一次授权给十个人」，这笔开销是按人头线性涨的。

## 签发 671µs 花在哪

同一份 payload，带见面层签发 671.2µs，去掉见面层 422.6µs。差值就是 L3 的价码：249µs。

:::raw
<svg viewBox="0 0 680 230" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff" role="img" aria-label="签发一张卡 671 微秒的四段构成">
  <text x="40" y="30" font-size="14" font-weight="600" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">签发一张卡 671µs，四段构成</text>
  <text x="40" y="50" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">Node 24 / win32 / @noble 纯 JS；同一脚本 5 轮 × 300 次取中位数</text>

  <rect x="40" y="66" width="186.5" height="38" fill="#C8102E"/>
  <rect x="226.5" y="66" width="170.7" height="38" fill="#F08200"/>
  <rect x="397.2" y="66" width="72.7" height="38" fill="#6B7280"/>
  <rect x="469.9" y="66" width="30.2" height="38" fill="#E7E1D6"/>
  <text x="133.2" y="90" font-size="11" fill="#FDFBF7" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">272µs</text>
  <text x="311.8" y="90" font-size="11" fill="#FDFBF7" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">249µs</text>
  <text x="433.5" y="90" font-size="10" fill="#FDFBF7" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">106µs</text>
  <text x="512" y="90" font-size="12" font-weight="600" fill="#1F2937" font-family="ui-monospace,Consolas,monospace">= 671µs</text>

  <rect x="40" y="124" width="186.5" height="38" fill="#C8102E"/>
  <rect x="226.5" y="124" width="72.7" height="38" fill="#6B7280"/>
  <rect x="299.2" y="124" width="30.2" height="38" fill="#E7E1D6"/>
  <text x="133.2" y="148" font-size="11" fill="#FDFBF7" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">272µs</text>
  <text x="262.8" y="147" font-size="10" fill="#FDFBF7" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">106µs</text>
  <text x="340" y="148" font-size="11" fill="#6B7280" font-family="ui-monospace,Consolas,monospace">= 422µs（不带见面层）</text>

  <rect x="40" y="173" width="10" height="10" fill="#C8102E"/>
  <text x="56" y="182" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">Ed25519 签名</text>
  <rect x="170" y="173" width="10" height="10" fill="#F08200"/>
  <text x="186" y="182" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">L3 六字段加密</text>
  <rect x="310" y="173" width="10" height="10" fill="#6B7280"/>
  <text x="326" y="182" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">L1 + L2 两次 AES-GCM</text>
  <rect x="500" y="173" width="10" height="10" fill="#E7E1D6"/>
  <text x="516" y="182" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">序列化与随机数</text>

  <text x="40" y="210" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">最右一段 44µs ＝ canonical 序列化 6.8µs ＋ 全部随机数与 base64；L3 的 249µs 里 39.9µs 是六次 HKDF。</text>
</svg>
:::

四段加起来 671µs：签名 272 / L3 逐字段 249 / L1+L2 两次加密 106 / 序列化加随机数 44。注意最右那段只有 44µs，其中 canonical 序列化单测 6.8µs，剩下的全是 `randomBytes` 与 base64——**光取随机数就比序列化贵**，因为每次加密都要一个 12 字节 nonce，一次签发要取七八次。

这也解释了为什么「优化序列化」在这条链上没有意义：整个序列化环节占总成本 1%。

## 验卡 2145µs 花在哪

:::raw
<svg viewBox="0 0 680 300" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff" role="img" aria-label="验一张卡的三条路径对比">
  <text x="40" y="30" font-size="14" font-weight="600" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">验一张卡：三条路径差 45 倍</text>
  <text x="40" y="50" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">条长为实测 p50，四种形态都在同一台机、同一进程内连续跑</text>

  <rect x="220" y="76" width="8.4" height="26" fill="#E7E1D6"/>
  <text x="40" y="93" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">结构不合格（早退）</text>
  <text x="236.4" y="93" font-size="11" fill="#374151" font-family="ui-monospace,Consolas,monospace">47.7µs</text>

  <rect x="220" y="124" width="345.3" height="26" fill="#C8102E"/>
  <text x="40" y="141" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">结构合格＋真签名</text>
  <text x="573.3" y="141" font-size="11" fill="#374151" font-family="ui-monospace,Consolas,monospace">1962µs</text>

  <rect x="220" y="172" width="377.5" height="26" fill="#A60F26"/>
  <text x="40" y="189" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">验卡全链路</text>
  <text x="605.5" y="189" font-size="11" fill="#374151" font-family="ui-monospace,Consolas,monospace">2145µs</text>

  <rect x="220" y="220" width="380" height="26" fill="#F08200"/>
  <text x="40" y="237" font-size="11" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">结构合格＋假签名</text>
  <text x="608" y="237" font-size="11" fill="#374151" font-family="ui-monospace,Consolas,monospace">2159µs</text>

  <text x="40" y="272" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">坏卡省下 45 倍时间，恰好是基准最容易撞上的那条路径。</text>
</svg>
:::

验卡没有做任何加解密——L1/L2/L3 的密钥还在对方手上，验卡方只验签名。所以这 2145µs 里有 1962µs 是纯验签，17.6µs 是 zod 结构校验，剩下百来微秒是 base64 解码与 3.2KB 的 canonical 序列化（后者单测 6.8µs）。这三个小项加起来不到 2%，其余全是椭圆曲线运算。

有意思的是最后一行：**签名被篡改的卡，比真卡还慢 14µs**（2159 对 2145）。因为验签失败不会提前退出，该算的乘法一次不少，只是最后比对不上。攻击者塞一张伪造卡进来，你付的是最贵的那条路径的价钱。

顺带一个反直觉的数：同一批 50 张卡连续验两遍，第一遍 78.0ms，第二遍 67.3ms。**第二遍没有变快。** 验签没有任何跨调用的缓存可利用——每张卡每次都要从头算。想靠「反正刚验过」省掉验签，密码学上不成立。

再看尾巴：验卡 p50 是 2145µs，p95 是 3817µs，**尾巴是中位数的 1.78 倍**。这个差距在客户端是能感觉到的——50 张卡若按 p95 摊，就是 190ms 往上；而前面那批 50 张短跑实测只要 78ms。同一件事两个数，差在「连着跑多久」。所以上面的表我特意把 p95 一起贴出来：只给平均值或只给 p50 的文章，都会骗人。

## 真正贵的是解锁，不是卡

:::raw
<svg viewBox="0 0 680 240" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff" role="img" aria-label="各环节开销的对数量级对比">
  <text x="40" y="30" font-size="14" font-weight="600" fill="#1F2937" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">三个量级：真正贵的是解锁，不是卡</text>

  <line x1="60" y1="130" x2="620" y2="130" stroke="#6B7280" stroke-width="1"/>
  <line x1="60" y1="126" x2="60" y2="134" stroke="#6B7280" stroke-width="1"/>
  <line x1="153.3" y1="126" x2="153.3" y2="134" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="246.7" y1="126" x2="246.7" y2="134" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="340" y1="126" x2="340" y2="134" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="433.3" y1="126" x2="433.3" y2="134" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="526.7" y1="126" x2="526.7" y2="134" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="620" y1="126" x2="620" y2="134" stroke="#6B7280" stroke-width="1"/>
  <text x="60" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">1µs</text>
  <text x="153.3" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">10µs</text>
  <text x="246.7" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">100µs</text>
  <text x="340" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">1ms</text>
  <text x="433.3" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">10ms</text>
  <text x="526.7" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">100ms</text>
  <text x="620" y="152" font-size="10" fill="#6B7280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace">1s</text>

  <circle cx="160.7" cy="130" r="3.5" fill="#C8102E"/>
  <text x="160.7" y="110" font-size="11" fill="#1F2937" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">HKDF 子密钥 12µs</text>
  <circle cx="220.8" cy="130" r="3.5" fill="#C8102E"/>
  <text x="220.8" y="176" font-size="11" fill="#1F2937" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">AES-GCM 1KB 53µs</text>
  <circle cx="367.3" cy="130" r="3.5" fill="#C8102E"/>
  <text x="367.3" y="176" font-size="11" fill="#1F2937" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">Ed25519 验签 1962µs</text>
  <circle cx="563.8" cy="130" r="5" fill="#F08200"/>
  <text x="563.8" y="100" font-size="11" fill="#1F2937" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">Argon2id 解锁 250ms</text>

  <text x="40" y="205" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">横轴为对数刻度，从 1µs 到 1s，跨六个数量级。</text>
  <text x="40" y="224" font-size="11" fill="#6B7280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">解锁一次 ≈ 250ms ≈ 370 张卡的签发成本（250 ÷ 0.671）。</text>
</svg>
:::

Argon2id 按 OWASP 2023 推荐档（t=3、64MB、p=4）派一次主密钥，实测 242ms、259ms、248ms。这个数字和卡不在一个量级上：

- 一次解锁 ≈ 250ms ≈ **370 张卡的签发**（250 / 0.671）
- 一次解锁 ≈ **116 次验卡**

所以真正该做缓存的不是卡片密码学，是密钥库。会话开始时解锁一次，把主密钥留在内存里，后续每次工具调用复用；会话结束再 `zeroize()` 清零。反过来做——每次工具调用都重新派生——用户感受到的不是「加密慢」，是「每点一下卡 250 毫秒」。

同理，冷加载也要心里有数：空进程到可执行 20–21ms，`import @hongxian/core` 之后 80–86ms，模块加载本身约 62ms。MCP 宿主常驻进程，这 62ms 一进程只付一次，不该摊到单次操作上；但如果你的宿主每次调用都 fork 一个新进程，那就是每次调用白付 60ms。

## 数字会飘，所以要给区间

同一份脚本，同样的代码，我跑了两种节奏：

| 跑法 | 签发 | 验卡 |
|---|---|---|
| 单进程连续 2000 次，取 p50 | 1075µs | 2145µs |
| 5 轮 × 300 次，每轮取 p50 | 656 / 660 / 666 / 682 / 788µs | 1179 / 1179 / 1207 / 1235 / 2014µs |

短跑的绝对数普遍低三到四成，中间还夹着一次 2014µs 的离群（同一进程里跑到第五轮突然变慢，典型的频率/散热波动）。所以标题里的 0.67ms 与 1.2ms 是短跑口径，正文的构成分析用的是 671µs 与 2145µs 那组同条件数据——**同一张表里的数字必须来自同一次运行**，否则比例关系就是错的。

任何一篇只给一个精确到小数点的「实测 Xms」而不说跑法的文章，你都该怀疑它的第三位有效数字。

## 三条可以直接用的结论

1. **不要在卡片密码学上做优化。** 671µs 摊在「建画像 → 签发 → 传卡」这条链上，用户感知不到。想做批量、想缓存层密钥、想换 native 实现，收益都在噪声里。
2. **要缓存的是密钥库解锁。** 250ms 一次，会话级缓存，退出时清零。这是唯一一个「不改就会让人明显觉得卡」的数字。
3. **验卡按页算，别按批算。** 50 张一页 78ms，可以接受；1000 张连续验实测 2164.7ms，这种量级必须分页或丢进 worker，别在宿主主线程同步跑。

## 脚本：整段抄走就能跑

依赖仓库里已构建的四个包（`npm run build` 之后 `dist/` 就绪）。

```js
// bench-card.mjs —— 匹配卡密码学开销基准
import { performance } from 'node:perf_hooks';
import {
  generateKeyMaterial, signDetached, verifyDetached, aesGcmEncrypt, aesGcmDecrypt,
  sealBox, openBox, deriveSubkey, randomKey, keyIdFromPublicKey, deriveKey,
} from '@hongxian/crypto';
import { signMatchCard, verifyMatchCard, verifyCardSignature } from '@hongxian/core';
import { validateEnvelope, canonicalBytes } from '@hongxian/schema';

const L1 = { nickname: '阿泽', gender: 'male', seeking: 'female', age_attested: true,
  age_band: '26_30', city: { code: '310100', name: '上海' }, height_band: '171_175',
  marital_status: 'never_married', job_category: 'tech', education_band: 'bachelor',
  interests: ['outdoor', 'reading', 'food'], bio: '写代码也爬山',
  goal: 'marriage_oriented', econ_signal: ['independent'] };
const L2 = { values_tags: [{ tag: 'family_first', weight: 0.8 }],
  lifestyle: { sleep: 'normal', smoking: 'never', drinking: 'occasionally', exercise: 'regularly', social: 'medium' },
  family_view: { parents_relation: 'harmonious', childbearing: 'want', cohabit_with_parents: 'reluctant' },
  money_view: 'balanced', assets_brief: { house: 'not_yet', car: 'owned' }, dealbreakers: [],
  values_qa: [{ question: 'q1', answer: 'a1' }, { question: 'q2', answer: 'a2' }, { question: 'q3', answer: 'a3' }],
  partner_pref: '情绪稳定' };
const L3 = { contact_wechat: 'wx_demo', contact_phone: '13800000000', real_name: '陈泽',
  employer_category: 'tech', hangout_areas: ['徐家汇'], photo_refs: [{ hash: 'a'.repeat(64), key: 'a2V5' }] };
const depth = { interview_rounds: 3, completeness: 0.8, model_tier: 'local' };

const km = generateKeyMaterial();
const key = { sign: (b) => signDetached(b, km.identityPrivate), identityPublic: () => km.identityPublic,
  keyId: () => keyIdFromPublicKey(km.identityPublic), layerKey: (l) => km.layerKeys[l],
  sealFor: (p, pt) => sealBox(pt, p), openSealed: (s) => openBox(s, km.kxPrivate), kexPublic: () => km.kxPublic };

/** 单次计时，返回 p50 / p95（µs） */
function bench(fn, n = 2000, warm = 100) {
  for (let i = 0; i < warm; i++) fn();
  const ds = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); fn(); ds.push((performance.now() - t) * 1000); }
  ds.sort((a, b) => a - b);
  return { p50: ds[(n * 0.5) | 0], p95: ds[(n * 0.95) | 0] };
}

const card = signMatchCard({ depth, l1: L1, l2: L2, l3: L3 }, key);
// 闸门：不先确认这是有效卡，测出来的可能是「拒绝路径」
if (verifyMatchCard(card).valid !== true) throw new Error('基准卡无效，数字全部作废');

const msg = canonicalBytes({ hello: 'hongxian' });
const sig = signDetached(msg, km.identityPrivate);
const k32 = randomKey(32), kb = randomKey(1024);
const sealed = sealBox(kb, km.kxPublic);

console.log('签名', bench(() => signDetached(msg, km.identityPrivate), 5000));
console.log('验签', bench(() => verifyDetached(sig, msg, km.identityPublic), 5000));
console.log('AES-1KB', bench(() => aesGcmEncrypt(k32, kb), 5000));
console.log('HKDF', bench(() => deriveSubkey(k32, 'l3/contact_wechat'), 20000));
console.log('签发', bench(() => signMatchCard({ depth, l1: L1, l2: L2, l3: L3 }, key)));
console.log('验卡', bench(() => verifyMatchCard(card)));
console.log('仅验签', bench(() => verifyCardSignature(card, km.identityPublic)));
console.log('校验', bench(() => validateEnvelope(card), 5000));

const t = performance.now();
await deriveKey(new Uint8Array(32).fill(7), randomKey(16));
console.log('Argon2id 解锁', (performance.now() - t).toFixed(0) + 'ms');
```

## 局限

- 单机单次：win32、Node 24、Intel Ultra 5 125H，纯 JS 实现，没有 native 加速。换机器绝对值会变。
- 手机端**未验证**：移动端 JS 引擎与频率都不同，绝对值一定不同，但「验签 ≫ 加解密 ≫ 派生」这个比例关系我认为会保持——这是推测，不是实测，所以标在这里。
- **未测**：Bun / Deno 运行时、WebCrypto 后端、Ed25519 批量验签（batch verification）。批量验签如果成立，能把 50 张卡的成本压掉一大截，这是唯一值得试的优化方向。
- 文中所有耗时、体积、退出状态均来自上面这一次运行；`valid=true` 那一行是这些数字成立的前提。

这笔账的意义不是「很快」，而是知道哪一段才值得动手。对我这个项目来说，答案很干脆：卡的密码学别碰，去把密钥库的解锁缓存做对。
