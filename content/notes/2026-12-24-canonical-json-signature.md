---
title: 签名为什么怕键序：规范化 JSON 实测
date: 2026-12-24
summary: 用 15 个边界判例横评 4 种规范化 JSON 写法，并拿真实匹配卡验签：键序打乱仍通过、顶层 replacer 会把嵌套字段清空、__proto__ 键被静默丢弃，以及 Node 与 Python 对 1.0 的序列化分歧让跨语言验签失败，附可抄实现。
tags: 规范化JSON, 签名验证, Node.js, 跨语言
---

上一篇量的是限速窗口，这一篇盯协议里最短却管得最宽的一个纯函数：`packages/schema/src/canonical.ts`。红线的签名对象、卡指纹、三层明文加密和认证头全部经过 `canonicalize()`——递归按键排序、无空白、数字按 ECMAScript 规则输出，文件头写着「简化 JCS」。问题是，简化之后它还配叫规范化吗？键序被换掉、对象里多一个键，或者另一端用 Python 写 SDK 时，同一个对象序列化出的字节还一样吗？

本文先对 15 个边界判例横评 4 种写法，再把一张真实匹配卡签出来、改序、注入键、加密解密，最后把同一份签名对象交给 Python 3.13 对拍。所有数字都来自 2026-12-24 本次运行。

先看影响面：`canonicalBytes` 与 `canonicalize` 在 `core`、`mcp`、`server` 三个包里共有 16 处调用（core 6、mcp 5、server 5，不含 schema 自身），从卡签名、层明文加密、卡指纹、服务端认证头到客户端请求签名都靠它。它不是内部工具函数，而是模块之间的协议边界，改一处口径会同时动到六条链路。

## 先说结论

| 写法 | 15 判例 | 真实卡改序后验签 | 1,976 B 耗时 | 结论 |
|---|---|---|---|---|
| A 直接 JSON.stringify | 错 2 例（键序） | ✗ | 2.10µs | 只能同序收发，一换序就废 |
| B 仓库 canonicalize | 错 1 例（__proto__） | ✓ | 4.35µs | 够签名用，但会静默删键 |
| C 顶层 replacer 数组 | 错 2 例（嵌套清空） | ✗（仅 99 B） | 1.19µs | 最「快」是因为把数据丢了 |
| D fromEntries 递归 | 0 错 | ✓ | 7.08µs | 慢 1.63 倍，换回不丢键 |

跨语言是另一条线：同一张卡，完成度 `completeness = 0.8` 时 Node 与 Python 都是 1,928 字节、sha 相同、两端验签都通过；把完成度设为 `1`，JS 写出 `"completeness":1`，Python 按浮点写出 `"completeness":1.0`，第一处分歧落在第 265 字节，Python 端验签返回 `false`。

怎么读这张表：四种写法在普通卡片、普通键名上都能跑通，差别只在三件事上——是否怕键序、是否静默删键、是否把嵌套字段清空。B 是仓库现用方案，在真实卡与 12 个常规判例上没有问题，风险集中在异常键名与跨语言；C 没有资格进入候选，它把性能测成了「少干活」。

## 实验现场

HEAD `c73eea1`，Windows x64，Node v24.14.0，Python 3.13.14。脚本放在系统临时目录，从 `packages/schema`、`packages/crypto`、`packages/core` 的 `dist` 导入真实函数，不联网、不写仓库。`canonical.ts` 上次改动是 `708ad1c`（2026-10-19），现在没有专门测过 `__proto__` 与跨语言。

四种写法，后文都用同一组函数：

```js
const A = (v) => JSON.stringify(v);
const B = (v) => canonicalize(v);              // 仓库现用：sortDeep
const C = (v) => JSON.stringify(v, Object.keys(v ?? {}).sort());
const D = (v) => {
  const walk = (x) => {
    if (Array.isArray(x)) return x.map(walk);
    if (x !== null && typeof x === 'object') {
      return Object.fromEntries(
        Object.keys(x).sort().map((k) => [k, walk(x[k])]),
      );
    }
    return x;
  };
  return JSON.stringify(walk(v));
};
```

期望值按协议注释与 RFC 8785 的口径：键按 UTF-16 码元升序，字符串保留非 ASCII 原字符，数字走 ECMAScript `Number::toString`，无多余空白。

## 一、15 个判例：只有 3 个能把写法拉开

15 个判例里，12 个四种写法输出完全一致：中文原样、emoji 与 U+FFFF 的键序、浮点 `1.0` 写成 `1`、`1e21` 写成 `1e+21`、`-0` 写成 `0`、大整数按 double 舍入、对象内 `undefined` 删键、数组内 `undefined` 变 `null`、`NaN` 变 `null`、孤立代理项转义、U+2028 原样输出、U+0007 转义。真正拉开差距的只有三例：

| 判例 | 期望 | A | B | C | D |
|---|---|---|---|---|---|
| 顶层键序 `{b,a}` | `{"a":2,"b":1}` | ✗ 原序 | ✓ | ✓ | ✓ |
| 嵌套键序 | 内层 y 在 z 前 | ✗ 原序 | ✓ | ✗ 变 `{}` | ✓ |
| `__proto__` 键 | 保留该键 | ✓ | ✗ 丢键 | ✗ 畸形串 | ✓ |

B 丢 `__proto__` 的原因在 `sortDeep` 里：新建 `const out = {}` 后执行 `out[key] = sortDeep(...)`。当 `key` 是 `"__proto__"` 时，这行触发原型 setter，而不是创建自有属性，随后 `JSON.stringify(out)` 自然看不到它。C 更意外：`JSON.stringify(obj, ["a","b"])` 是逐层白名单，不是「只排序顶层」；嵌套对象里的 `y`、`z` 不在名单里，整个变成 `{}`。而 `__proto__` 那例输出成 `{"__proto__":{"__proto__":{"__proto__":null}},"a":1}`——读起来像玩笑，但这就是本次跑出的原样输出。

仓库现有测试只覆盖了正面：`packages/schema/test/card.test.ts` 有两条（递归排序、数组保序与 `undefined` 剔除），`packages/core/test/envelope.test.ts` 有一条（重排顶层键后 `canonicalize` 相等）。没有一条喂过 `__proto__`、非有限数或跨语言输出，所以 B 的那 1 例错到今天没有红灯，单端只写 JS 时也不会遇到第四节的数字分歧。

还有一类不在 15 个 JSON 判例里，却值得单独说：**排序后再 stringify 会绕过 `toJSON`**。传 `{ d: new Date(0), a: 1 }` 进去，A 输出 ISO 字符串但键序是 `d` 在前；B 与 D 都输出 `{"a":1,"d":{}}`——`Date` 被当普通对象遍历，没有可枚举键，变成空对象；C 因为只排顶层，反倒凑巧正确。结论是这几种写法都只对「纯 JSON 值」成立，往签名对象里塞类实例、`Date`、`Map`，结果先于签名坏掉。

## 二、真实匹配卡：改序只伤原始字节，C 把 meta 掏空

用 `generateKeyMaterial()` 生成真实密钥，按测试夹具的 L1/L2 调 `signMatchCard` 签一张匹配卡：

```
card.jsonBytes = 2079
signatureObject canonical = 1976 B
topKeys = ["meta","key_l1","payload_L1","payload_L2"]
metaKeys = 11
verifyCardSignature = true, verifyMatchCard.valid = true
cardFingerprint = "d076ba26a1eae397"
```

把签名对象连同 `meta` 逐层反转键序（`Object.defineProperty` 写入，避免 `__proto__` 之外的键序问题），再测：

```
rawShuffled bytes = 1976（与规范字节等长）
rawShuffled === canonical → false
verifyDetached(签名, 原始字节)     → false
verifyDetached(签名, canonicalBytes) → true
verifyCardSignature(反转 meta 的卡) → true
```

长度一模一样，内容不同，验签就失败——键序不是格式偏好，它直接改变被签名的字节。再拿 C 写法序列化同一签名对象：输出只有 99 字节，开头是 `{"key_l1":"…","meta":{},"payload_L1":`，`meta` 被清空，`verifyDetached` 返回 `false`。C 在性能表上最快，是因为它干的事最少。

### 注入一个 `__proto__` 键会怎样

在卡 JSON 文本顶层和 `meta` 里各插一个 `"__proto__"`，文件从 2,079 字节变 2,135 字节：

```
injected.meta 自有 __proto__   = true
canonicalize(signatureObject) 含 "__proto__" = false
签名验证（注入后）              = true
指纹（注入后）                  = d076ba26a1eae397（与原始相同）
verifyMatchCard                 = valid true
warnings = ["未知字段已忽略：__proto__（协议向前兼容）"]
返回卡的 meta 仍有自有 __proto__ = false
```

也就是说：两份字节不同的卡 JSON，签名都过、指纹相同。没人被冒名，因为验签双方都丢掉这个键，`validateEnvelope` 还会警告并剥离它；这不是验签绕过。但同一问题落在**层加密**上就没这么温和：

```
L1 明文（含自有 __proto__）原始 JSON = 395 B
canonicalBytes(L1)                  = 368 B（少 27 B）
解密结果                             = ok，368 B，无 __proto__ 键
canonicalize(含该键) === canonicalize(不含该键) → true
```

`encryptLayer` 在加密前用 `canonicalBytes(plaintext)`，字段在进 AES-GCM 之前就没了，解密出来没有该键，全程零警告。395−368 的 27 字节恰好是 `"__proto__":{"hidden":"x"},` 这一整段的长度——不是值被截断，是键和值一起从字节流里消失。当前 MCP 入口的 zod 校验同样会先剥离未知字段，所以线上是否真会丢取决于是否有路径绕过校验；本次只验证了函数行为与 `signMatchCard` 直接调用时的结果。

:::raw
<svg viewBox="0 0 680 360" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　__proto__ 键的两条路径：验签不受影响，L1 明文静默丢字段</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">真实匹配卡实测，Node v24.14.0，2026-12-24</text>
  <text x="24" y="80" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">路径 1　卡的信封 JSON</text>
  <text x="356" y="80" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">路径 2　L1 层明文</text>
  <rect x="24" y="92" width="300" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="36" y="114" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">注入顶层与 meta 各一个 __proto__ 键</text>
  <text x="36" y="132" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">2,079 B → 2,135 B</text>
  <line x1="174" y1="144" x2="174" y2="160" stroke="#6B7280" stroke-width="1.5"/>
  <polygon points="169,159 174,167 179,159" fill="#6B7280"/>
  <rect x="24" y="168" width="300" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="36" y="190" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">canonicalize 按自有属性读写时当作原型键丢弃</text>
  <text x="36" y="208" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">canonical 结果不含 __proto__</text>
  <line x1="174" y1="220" x2="174" y2="236" stroke="#6B7280" stroke-width="1.5"/>
  <polygon points="169,235 174,243 179,235" fill="#6B7280"/>
  <rect x="24" y="244" width="300" height="74" rx="4" fill="#FDFBF7" stroke="#1F2937" stroke-width="1.5"/>
  <text x="36" y="266" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">验签 true · 指纹仍是 d076ba26a1eae397</text>
  <text x="36" y="286" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">校验层警告「未知字段已忽略」并剥离，结果卡无此键</text>
  <text x="36" y="306" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">没有验签绕过，但两份不同字节得到同一指纹</text>
  <rect x="356" y="92" width="300" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="368" y="114" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">L1 明文带自有 __proto__ 键</text>
  <text x="368" y="132" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">raw JSON 395 B</text>
  <line x1="506" y1="144" x2="506" y2="160" stroke="#6B7280" stroke-width="1.5"/>
  <polygon points="501,159 506,167 511,159" fill="#6B7280"/>
  <rect x="356" y="168" width="300" height="52" rx="4" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="368" y="190" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">canonicalBytes 后 368 B，少 27 B</text>
  <text x="368" y="208" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">→ 进 AES-GCM 前字段已消失</text>
  <line x1="506" y1="220" x2="506" y2="236" stroke="#6B7280" stroke-width="1.5"/>
  <polygon points="501,235 506,243 511,235" fill="#6B7280"/>
  <rect x="356" y="244" width="300" height="74" rx="4" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="368" y="266" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#1F2937">decryptLayer = ok，368 B，无该键</text>
  <text x="368" y="286" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#C8102E">全程无警告、无报错</text>
  <text x="368" y="306" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">加密的是丢过键的规范化字节</text>
  <text x="24" y="340" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">数据来源：signMatchCard 签真实卡后注入 JSON 文本重测；括号内为本次实测值。</text>
</svg>
:::

## 三、耗时：排序不是大头，C 的快是假象

同一份 1,976 字节签名对象，交错 9 轮、每轮每种写法 5,000 次，轮次间反转执行顺序，取中位数。先提一句测法：顺序先跑会吃到编译缓存，首轮会偏慢，反转顺序才能把缓存摊平到每种写法身上。

| 写法 | 中位 | 最小–最大 | 相对 B |
|---|---|---|---|
| A 直接 stringify | 2.10µs | 1.28–2.30µs | 0.48× |
| B 仓库 canonicalize | 4.35µs | 2.94–4.73µs | 1.00× |
| C 顶层 replacer 数组 | 1.19µs | 0.91–1.82µs | 0.27× |
| D fromEntries 递归 | 7.08µs | 4.06–10.30µs | 1.63× |

D 比 B 慢 2.73µs，代价来自每层对象多建一次 `Object.fromEntries` 与一个中间数组。C 的 1.19µs 不能当性能优势读：它输出的字节只有 99 B，且会破坏数据；A 也只比 B 慢 2.25µs 的差距，换来的是键序一变就验签失败。本文只量了规范化本身，本次没有重测验签与加密耗时。

## 四、跨语言：11 组判例只对得上 5 组

把同一组 11 个 JSON 文本分别喂给 Node 的 `canonicalize` 与 Python 的 `json.dumps(v, sort_keys=True, separators=(',',':'), ensure_ascii=False)`，比对规范化字节的 sha256 前 12 位：

| 判例 | Node | Python | 一致 |
|---|---|---|---|
| `{b:1,a:2}` | `{"a":2,"b":1}` | 同左 | ✓ |
| 中文 `上海红线` | 原样 | 原样（ensure_ascii=False） | ✓ |
| `1.0` | `1` | `1.0` | ✗ |
| `0.000001` | `0.000001` | `1e-06` | ✗ |
| `1e-7` | `1e-7` | `1e-07` | ✗ |
| `-0.0` | `0` | `-0.0` | ✗ |
| `1e21` | `1e+21` | `1e+21` | ✓ |
| emoji 与 U+FFFF 键序 | 😀 在前（UTF-16） | U+FFFF 在前（码点） | ✗ |
| `__proto__` 键 | 丢掉 | 保留 | ✗ |
| 数组内嵌对象键序 | `{"c":2,"d":1}` | 同左 | ✓ |

11 组里 5 组一致、6 组不一致。若用 Python 默认的 `ensure_ascii=True`，中文会被转成 `\uXXXX`，一致数掉到 4 组。分歧集中在两处：数字格式（Python 用 `repr` 浮点，指数补零、保留 `.0`）与字符串键排序（Python 按 Unicode 码点，JCS 与 JS 按 UTF-16 码元；BMP 内两者一致，代理对字符与 U+E000–U+FFFF 区间会翻序）。

把这条差异落到真实卡上：`completeness = 0.8` 时两端规范化字节都是 1,928 B（sha `f8b63708774a`），验签都 true；把 `completeness` 设成 `1` 后：

```
Node   bytes=1926  sha12=10990f7d5a0d  fragment: "completeness":1
Python bytes=1928  sha12=d666d09c4e55  fragment: "completeness":1.0
firstDiff = 265（从 0 数）
verifyDetached(Node bytes)   = true
verifyDetached(Python bytes) = false
```

插一句诚实的边界：最初直接 `json.loads` 读卡时，`1` 被读成 int，两端反而一致；只有当完成度按协议语义建模为 0–1 的 `float`（例如 Pydantic 的 `float` 字段），`1` 才会被写成 `1.0`。这不是谁写错了，而是「简化 JCS」没有把数字格式写进跨语言契约时的必然结果。如果两端都换用实现完整的 JCS 库（按 UTF-16 码元排序、按 ECMAScript 数字算法格式化），这一节的分歧应消失；本次没有安装第三方 JCS 库去验证，因此只把它记作备选路线，不写进结论。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　同一张卡，completeness=1 时两端验签分岔</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">Node 24.14.0 与 Python 3.13.14 对拍真实匹配卡的签名对象，2026-12-24</text>
  <rect x="24" y="72" width="304" height="114" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="38" y="96" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">Node（仓库 canonicalize）</text>
  <text x="38" y="122" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">"completeness":1</text>
  <text x="38" y="146" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">1926 B · sha 10990f7d5a0d</text>
  <text x="38" y="168" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">verifyDetached → true</text>
  <rect x="352" y="72" width="304" height="114" rx="4" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="366" y="96" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">Python（float 建模）</text>
  <text x="366" y="122" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#C8102E">"completeness":1.0</text>
  <text x="366" y="146" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">1928 B · sha d666d09c4e55</text>
  <text x="366" y="168" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#C8102E">verifyDetached → false</text>
  <text x="24" y="214" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">首处分歧在第 265 字节；多出的 2 字节就是 .0，之后整串字节全部错位。</text>
  <text x="24" y="242" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">对照 completeness=0.8：两端都是 1928 B，sha f8b63708774a，验签均为 true。</text>
  <text x="24" y="270" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">纯 json.loads 把 1 读成 int 时会碰巧一致；按协议把字段建模为 float 才复现。</text>
</svg>
:::

## 五、可以直接抄走的实现与回归

把仓库的 `sortDeep` 换成 `Object.fromEntries` 版本，其余不动：它对本次 11 个跨语言判例中的 10 个、以及真实卡的 1,926 字节签名对象输出与原实现完全一致，唯一差别是保留 `__proto__`，旧卡旧签名不受影响。

```js
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(rec).sort().map((k) => [k, sortDeep(rec[k])]),
    );
  }
  return value;
}
```

再加两条本次验证有效的回归断言，第一条防丢键，第二条用来对拍 Python：

```js
assert.equal(
  canonicalize(JSON.parse('{"__proto__":{"role":"admin"},"a":1}')),
  '{"__proto__":{"role":"admin"},"a":1}',
);
// Node 输出写文件后，Python 端同口径序列化，比较 sha256 必须相等
```

跨语言的根治不在单个函数里：要么协议明确写出「数字按 ECMAScript、键按 UTF-16、禁止 nan/infinity」，让 Python/Go SDK 自己实现同一套格式化；要么直接换字段类型，把 `completeness` 从浮点改成整数百分比或字符串。前者是规范问题，后者是 schema 问题，两样都比继续在注释里写「简化 JCS」可靠。本次没测 Go/Rust 实现，也没验证线上是否有绕过 zod 直接进 `signMatchCard` 的路径，这两点留给真正写 SDK 或跑服务端的人确认。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　同一张卡的签名对象，四种写法实测结果</text>
  <text x="24" y="52" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">signatureObject 规范化为 1,976 B；墨条为可验签，红条为验签失败；2026-12-24 实测</text>
  <text x="24" y="94" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">A 键序反转后原样</text>
  <rect x="160" y="82" width="320" height="22" rx="3" fill="#C8102E"/>
  <text x="488" y="98" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">1,976 B</text>
  <text x="560" y="98" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#C8102E">✗ 验签失败</text>
  <text x="24" y="136" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">B 仓库 canonicalize</text>
  <rect x="160" y="124" width="320" height="22" rx="3" fill="#1F2937"/>
  <text x="488" y="140" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">1,976 B</text>
  <text x="560" y="140" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">✓ 验签通过</text>
  <text x="24" y="178" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">C 顶层 replacer 数组</text>
  <rect x="160" y="166" width="16" height="22" rx="3" fill="#C8102E"/>
  <text x="184" y="182" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">99 B（meta 变空）</text>
  <text x="560" y="182" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#C8102E">✗ 验签失败</text>
  <text x="24" y="220" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">D fromEntries 递归</text>
  <rect x="160" y="208" width="320" height="22" rx="3" fill="#1F2937"/>
  <text x="488" y="224" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">1,976 B</text>
  <text x="560" y="224" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">✓ 验签通过</text>
  <text x="24" y="262" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">C 的条最短，因为 meta 被清空；它的 1.19µs 是输出变小换来的，不是排序更快。</text>
  <text x="24" y="282" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">条形长度按规范化字节数等比绘制，满条 1,976 B 对应 320 px。</text>
</svg>
:::
