---
title: 判断一个包发没发出去，四种办法里三种会骗人
date: 2026-12-06
summary: 发布后 5 分钟内，npm view、registry 接口和 CI 日志给出的答案可能都是旧的。实测两类资源的缓存头，找出唯一不会骗人的判据，附一份可直接抄的等待脚本。
tags: npm, CI, 发布, 实测
---

我上周发一个包，CI 状态是绿的，四个包都打了出处证明，日志里每一步都是 `success`。然后我去装，装到的是上一版。

这不是第一次。上一次更离谱：CI 报成功，我去查版本号，显示只有两个包更新了，另外两个还是旧的。我以为流水线静默漏发了，差点回滚重来——实际上四个包全都发好了，只是我查的地方还没刷新。

同一个问题踩两次，说明不是运气问题。**我把能用的判据全试了一遍，发现其中三种在读同一份会被缓存的数据。**

## 先说结论

| 判据 | 读的是什么 | 发布后 5 分钟内可信吗 | 结论 |
|---|---|---|---|
| `npm view` | packument 的 dist-tags | ❌ 可能返回旧版本 | 不要用来判断发布结果 |
| `curl packument` | 同一份 packument | ❌ 同上 | 换汤不换药 |
| CI 退出码 | 上传动作本身 | 🟡 只证明「上传请求成功」 | 不等于 registry 已可见 |
| `curl -I tarball` | 单版本 tarball 字节 | ✅ 200 就是真的存在 | **首选判据** |
| `npx 执行` | 真实下载与运行 | ✅ 能跑才算真的发好 | **终极判据** |

只看一张表不够，得知道为什么会这样。原因全在两个 HTTP 响应头里。

## 实测：两类资源的缓存策略差了三个数量级

我对着自己的包发了两个请求，把响应头抓下来。

**第一类：packument（包的元数据 JSON）**

```
$ curl -sI https://registry.npmjs.org/@hongxian%2Fmcp
HTTP/1.1 200 OK
CF-Cache-Status: REVALIDATED
Cache-Control: public, max-age=300
ETag: "7e3086def6cb374736b0cc87e4741db7"
Last-Modified: Sun, 25 Oct 2026 14:55:37 GMT
```

**第二类：tarball（某个具体版本的压缩包）**

```
$ curl -sI https://registry.npmjs.org/@hongxian/mcp/-/mcp-0.1.2.tgz
HTTP/1.1 200 OK
CF-Cache-Status: HIT
Cache-Control: public, must-revalidate, max-age=31557600
ETag: "6376f633e451fad53708b99ad7add3a4"
Last-Modified: Sun, 25 Oct 2026 14:55:37 GMT
```

两个数字摆在一起：

- packument：`max-age=300` —— **五分钟**
- tarball：`max-age=31557600` —— **一年**（31557600 秒 = 365.25 天）

这不是 registry 偷懒，是合理设计。packument 描述的是「这个包现在有哪些版本」，这个信息一直在变，只能短缓存；而 `mcp-0.1.2.tgz` 这个 URL 指向的内容永远不会变——版本号一旦发出去就不能改内容，所以可以缓存一年。

:::raw
<svg viewBox="0 0 680 210" role="img" aria-label="两类资源的缓存有效期对比：packument 三百秒，tarball 一年，相差约十万倍" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="20" y="26" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">缓存有效期（条形长度按对数缩放，不代表真实比例）</text>

  <text x="20" y="60" font-family="ui-monospace,Consolas,monospace" font-size="12.5" fill="#1F2937">packument</text>
  <rect x="20" y="68" width="130" height="26" fill="#C8102E"/>
  <text x="160" y="86" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#C8102E">300 秒 = 5 分钟</text>

  <text x="20" y="122" font-family="ui-monospace,Consolas,monospace" font-size="12.5" fill="#1F2937">tarball</text>
  <rect x="20" y="130" width="620" height="26" fill="#1F2937" opacity="0.16"/>
  <text x="360" y="148" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">31557600 秒 ≈ 1 年</text>

  <line x1="150" y1="62" x2="150" y2="160" stroke="#C8102E" stroke-width="1" stroke-dasharray="2 3"/>
  <text x="20" y="180" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">相差约 105192 倍。发布后那 5 分钟里，读 packument 的人拿不到新版本，而 tarball 早已就绪。</text>
  <text x="20" y="198" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">这不是 registry 的疏漏，是「元数据会变 / 单版本内容不变」的两种正确表达。</text>
</svg>
:::

所以现象可以精确解释：**发布完成的那一刻，tarball 已经在，packument 还可能在缓存里躺着旧版本，最多躺 300 秒。**

我当天看到的「四个包只更新了两个」也是同一件事——`schema`、`crypto` 的 packument 先过期刷新了，`core`、`mcp` 还在旧缓存里。四个 tarball 全是 200。

## 逐个判据实测

:::raw
<svg viewBox="0 0 680 340" role="img" aria-label="四种判据分别读取哪一层数据：npm view 与 curl packument 读同一份元数据；tarball 与真实执行读对象存储" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="20" y="24" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">四种判据，实际读的是三处不同的东西</text>

  <rect x="20" y="44" width="200" height="58" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="70" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">npm view</text>
  <text x="34" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">先问本地 _cacache，再问 CDN</text>

  <rect x="20" y="116" width="200" height="58" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="142" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">curl packument</text>
  <text x="34" y="162" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">直接问 CDN，读的还是同一份</text>

  <rect x="20" y="188" width="200" height="58" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="214" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">curl -I tarball</text>
  <text x="34" y="234" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">问对象存储里的那个文件</text>

  <rect x="20" y="260" width="200" height="58" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="34" y="286" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">npx 真实执行</text>
  <text x="34" y="306" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">下载 + 安装 + 跑起来</text>

  <line x1="220" y1="73" x2="326" y2="73" stroke="#C8102E" stroke-width="1.5"/>
  <line x1="220" y1="145" x2="326" y2="145" stroke="#C8102E" stroke-width="1.5"/>
  <line x1="220" y1="217" x2="326" y2="217" stroke="#1F2937" stroke-width="1.5" opacity="0.45"/>
  <line x1="220" y1="289" x2="326" y2="289" stroke="#1F2937" stroke-width="1.5" opacity="0.45"/>
  <circle cx="220" cy="73" r="2.5" fill="#C8102E"/>
  <circle cx="220" cy="145" r="2.5" fill="#C8102E"/>
  <circle cx="220" cy="217" r="2.5" fill="#1F2937" opacity="0.45"/>
  <circle cx="220" cy="289" r="2.5" fill="#1F2937" opacity="0.45"/>

  <rect x="330" y="44" width="160" height="110" fill="#FBEAEC" stroke="#C8102E" stroke-width="1"/>
  <text x="346" y="70" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" fill="#A60F26" font-weight="600">packument</text>
  <text x="346" y="92" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#A60F26">max-age=300</text>
  <text x="346" y="112" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#A60F26">可能还是旧的</text>
  <text x="346" y="134" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#A60F26" font-weight="600">→ 判据不可信</text>

  <rect x="330" y="166" width="160" height="155" fill="#F6F2EA" stroke="#E7E1D6"/>
  <text x="346" y="192" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" fill="#1F2937" font-weight="600">tarball 字节</text>
  <text x="346" y="214" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#374151">内容不可变</text>
  <text x="346" y="234" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#374151">200 = 真的存在</text>
  <text x="346" y="262" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">仍只证明「字节在」，</text>
  <text x="346" y="280" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">不证明「跑得起来」</text>
  <text x="346" y="306" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">→ 需要第三步</text>

  <line x1="490" y1="99" x2="516" y2="99" stroke="#C8102E" stroke-width="1.5" stroke-dasharray="3 3"/>
  <text x="522" y="96" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#C8102E">同一份数据</text>
  <text x="522" y="112" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#C8102E">换个入口而已</text>
</svg>
:::

### 判据一：`npm view` —— 最常用，也最容易骗人

```
$ npm view @hongxian/mcp version
0.1.1        ← 发布完成后 30 秒
```

它有两层缓存要穿：本地 `~/.npm/_cacache`，然后是 CDN 的 packument。`--prefer-online` 能绕开第一层，**绕不开第二层**——因为第二层是服务端告诉客户端「五分钟内别来问」。

这个判据的问题不在于它不准，而在于**它给出的答案看起来完全正常**。你不会怀疑一个打印出 `0.1.1` 的命令，你会怀疑自己是不是发错了。

### 判据二：直接 curl packument —— 换汤不换药

```
$ curl -s https://registry.npmjs.org/@hongxian%2Fmcp | jq '."dist-tags".latest'
"0.1.1"
```

很多人以为跳过 npm 客户端就跳过了缓存。没有。`max-age=300` 是 CDN 的响应头，跟用什么客户端无关。加个随机参数 `?t=<时间戳>` 能拿到新鲜的，但这只是绕过缓存做一次回源查询，不能作为自动化判断的常规手段（而且部分 CDN 对 query 的处理策略不同，不可依赖）。

### 判据三：tarball 存在性 —— 第一个可信的判据

```
$ curl -s -o /dev/null -w '%{http_code}' \
    https://registry.npmjs.org/@hongxian/mcp/-/mcp-0.1.2.tgz
200
```

这个请求问的是「那个具体版本的压缩包在不在」。URL 里带版本号，内容不可变，缓存一年反而帮了忙——**它一旦是 200，就说明字节真的上传完成了。**

反过来更有用：如果返回 404，那基本可以确定没发出去（除非还在传输中，通常几秒内）。

要注意它只回答一个问题：**字节在不在**。它不回答「包能不能装」「依赖全不全」「内容对不对」。

### 判据四：真实执行 —— 唯一能回答「发好了没有」

```
$ npx -y @hongxian/mcp@0.1.2 --version
0.1.2
```

这一步同时验证了三件事：能下载、依赖能解析安装、程序能启动并正确自报版本。缺一个都会失败。

这也是唯一能抓住那类「发出去了但有毛病」的情况——比如我之前那个包，版本号字段在代码里写死了上一版，`npm view` 报 0.1.1 是对的，tarball 200 也是对的，但**用户装完看到的是 0.1.0**。只有真的跑一次才看得见。

## 可以抄走的等待脚本

流水线里最实用的不是「判断」，是「等到它变成真的为止」。这段脚本用 tarball 判据轮询，成功后再做一次真实执行：

```bash
#!/usr/bin/env bash
# wait-for-publish.sh <pkg> <version> [timeout_seconds]
set -euo pipefail

pkg="$1"; ver="$2"; timeout="${3:-180}"
# 作用域包要转义 @ 与 /，普通包直接拼
url="https://registry.npmjs.org/${pkg/\//%2F}/-/${pkg##*/}-${ver}.tgz"
start=$(date +%s)

while :; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || echo 000)
  if [ "$code" = "200" ]; then
    echo "tarball 已就绪（$(($(date +%s) - start))s）"
    break
  fi
  if [ $(($(date +%s) - start)) -ge "$timeout" ]; then
    echo "超时：${url} 仍返回 ${code}" >&2
    exit 1
  fi
  sleep 5
done

# 真正跑一次，确认能装能启动
npx -y "${pkg}@${ver}" --version
```

用法：

```bash
bash wait-for-publish.sh @hongxian/mcp 0.1.2 180
```

:::tip 两个细节
`--max-time 10` 必须有。没有超时的 curl 在流水线里一旦遇到网络抖动，会把整个 job 拖到超时上限，报出来的错还跟发布无关。

轮询间隔 5 秒就够。packument 是 300 秒窗口，tarball 通常几秒内就可见，不用更密。
:::

## 一个更大的问题

把这件事抽象一下，它其实是 Agent 工程里最典型的一种失败：

**「工具返回成功」和「目标状态达成」是两件事。**

CI 里 `npm publish` 退出码 0，只说明「上传请求被接受了」；`npm view` 打印出一个版本号，只说明「某份缓存里存着这个值」。而流水线真正想要的——**用户现在去装，能装到新版本**——这两个都不保证。

我在别的地方也踩过同一个坑：一个浏览器端的操作，代码写的是 `.then(done, done)`，成功和失败挂在同一个回调上。结果用户看到的「已复制」是在失败时也会出现的。修法不是加日志，是把成功和失败分开处理。

所以判断依据要满足两个条件才可靠：

1. **读的是最终状态**，不是中间动作的回执；
2. **这个状态不可缓存、不可伪造**，比如一个带版本号的具体文件是否存在。

按这两条筛，packument 类判据全部出局，tarball 和真实执行留下。这不是 npm 特有的结论，对容器镜像、CDN 资源、部署流水线都成立。

## 小结

- 发布后 5 分钟内，任何读 packument 的判据都可能给出旧答案，`max-age=300` 写在响应头里，与客户端无关。
- tarball 的 `max-age=31557600` 不是 bug，是「内容不可变」的正确表达，正好让「存在性检查」变得可靠。
- 判据要读最终状态。`npm view` 读的是索引，`curl -I tarball` 读的是对象。
- 能跑一次就跑一次。`npx ... --version` 二十秒的成本，换掉一次「以为发了其实没发」。

最后一句：**如果你的发布流水线末尾没有等待逻辑，那它报的「成功」只是一个中间状态。**
