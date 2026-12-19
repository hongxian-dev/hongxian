---
title: 存储路径逃逸守卫 5 种写法实测
date: 2026-12-19
summary: 存储层 path.resolve 之后加哪道检查才挡得住目录穿越？用 11 个真实落地用例和 5 种守卫写法：不检查、字符串前缀、补分隔符前缀、relative 判定（仓库现用）与加 realpath，逐项给出原样判定与 7 轮交错耗时，附 junction 逃逸路径与可直接抄走的守卫函数。
tags: 路径安全, 输入校验, Node.js, 实测
---

前七篇量过 npm 发布判据、匹配卡签发与验签、退出码、MCP 冷启动、安装体积、版本号漂移与消息信封校验。这一篇往下一层，看落盘前的路径守卫：`packages/server/src/store.ts` 里 `ServerStore.resolve()` 那几行——先 `resolve(this.root, rel)` 归一，再用 `relative(this.root, full)` 看结果是否还在数据目录内，越界就抛「非法路径」。路径穿越是最老的输入校验题之一，但「老」不等于写对：常见的 `startsWith(root)` 写法在兄弟目录上就会翻车；而就算用 `relative` 判明白了文本，目录里一个链接仍能把读写带到外面。这次搭了一个真实目录实验场，用 11 个用例、5 种守卫、7 轮交错计时，把拦截结果与代价放进同一张表。和前几篇的结论一样：正确性上的差别远大于微秒级差价，但这次「正确」还分两层。

## 先说结论

| 守卫 | 11 例判定 | 拦真实逃逸 | 中位耗时 | 结论 |
|---|---|---|---|---|
| A `resolve` 不检查 | 11 例全放行 | 0 / 6 | 0.89µs | 不设防 |
| B `startsWith(root)` | 放行 7、拒 4 | 4 / 6 | 1.06µs | 前缀可碰撞 |
| B2 `startsWith(root+sep)` | 与 C 完全相同 | 5 / 6 | 1.19µs | 文本层够用 |
| C `relative`（仓库现用） | 放行 4、拒 7 | 5 / 6 | 3.69µs | 默认正确解 |
| D C 加 `realpath` | 放行 3、拒 8 | 6 / 6 | 241.46µs | 防链接，约 65 倍 |

11 例里有 6 例是「真的逃出数据目录」：脚本用 `realpathSync` 取目标真实路径，再相对 `realpath(root)` 判定，跑出 root 才算。图 1 只画这 6 例。文本层三种写法（B、B2、C）的差别集中在两处：B 被「前缀兄弟目录」骗过，B2 与 C 在 11 例上判定完全一致，但 C 明确拒掉了空串与 `.`（`relative` 得空串，仓库代码用 `!inside` 拒掉）；B2 靠补分隔符也顺带拒了。D 是唯一拦住 junction 的一档，代价是每次多一次 `realpathSync`，中位耗时从 3.69µs 升到 241.46µs。

:::raw
<svg viewBox="0 0 680 262" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　6 个真实逃逸用例，5 种守卫各拦住几个</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">2026-12-19 实测，win32 x64 / Node v24.14.0，逃逸与否按 realpath 判定</text>
  <text x="24" y="86" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">A 不检查</text>
  <rect x="178" y="72" width="276" height="20" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="462" y="86" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#6B7280">0 / 6</text>
  <text x="24" y="116" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">B 前缀</text>
  <rect x="178" y="102" width="184" height="20" rx="3" fill="#C8102E"/>
  <text x="370" y="116" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">4 / 6</text>
  <text x="24" y="146" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">B2 前缀+分隔</text>
  <rect x="178" y="132" width="230" height="20" rx="3" fill="#C8102E"/>
  <text x="416" y="146" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">5 / 6</text>
  <text x="24" y="176" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">C relative</text>
  <rect x="178" y="162" width="230" height="20" rx="3" fill="#C8102E"/>
  <text x="416" y="176" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">5 / 6</text>
  <text x="24" y="206" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">D +realpath</text>
  <rect x="178" y="192" width="276" height="20" rx="3" fill="#A60F26"/>
  <text x="462" y="206" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#A60F26">6 / 6</text>
  <text x="24" y="238" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">B 漏「前缀兄弟目录」；B2 与 C 漏「junction 指向外部」；D 全拦。</text>
</svg>
:::

## 实验现场

实验脚本 `.workbuddy/tmp/bench-path-guard.mjs`（临时文件未入库）在仓库的 `.workbuddy/tmp/path-guard-lab` 下建出一棵小目录树：`store/identities/ok.json` 是合法目标；store 同级放着 `outside.txt` 与 `store-evil/leak.txt`；另有 `outside-dir/leak.txt`，以及一条从 `store/escape` 指向 `outside-dir` 的目录 junction（Windows 上建目录联接不需要管理员权限）。文件内容都以 `SECRET-` 开头，读得出来就说明守卫真的失守了，不是只算对了一个布尔值。

五个守卫的写法：

- A：`resolve(root, rel)` 后不检查，当「完全不设防」的基线。
- B：`full.startsWith(root)`，手写守卫里最常见的前缀判断。
- B2：`full.startsWith(root + sep)`，把路径分隔符补上的修正版。
- C：`relative(root, full)` 后检查非空、不是 `..`、不以 `../` 开头、不是绝对路径，与 `store.ts` 现用逻辑同构。
- D：先过 C，再把目标路径 `realpathSync` 一遍——目标不存在时先向上找到最近的存在祖先再拼回剩余段——要求真实路径也落在 `realpath(root)` 内。

D 里那个「向上找祖先」不是花活：存储写路径指向的文件通常还不存在，`realpathSync` 对不存在路径直接抛 ENOENT；若只对已存在目标做 realpath，「写入新建文件」这一半就漏检了。向上爬到最近的存在目录、再用剩余段拼回，才能对新建路径也给出真实落点。

每条用例记录两列事实：守卫返回放行还是拒绝；文件系统里实际有没有越界、能不能读出内容。表里「守卫怎么判」与「实际发生了什么」并排放，避免拿一个自说自话的判定解释另一个判定。

## 11 个用例的原样判定

紧凑输出（脚本的 `brief` 参数）原样贴在下面，行内的「逃逸」列来自实际路径判定：

```
$ node .workbuddy/tmp/bench-path-guard.mjs brief
平台: win32 x64 | Node v24.14.0
合法文件 | 逃逸:否 | A:放行 B:放行 B2:放行 C:放行 D:放行
经典穿越 | 逃逸:是 | A:放行 B:拒(文本) B2:拒(文本) C:拒(文本) D:拒(文本)
两级穿越 | 逃逸:是 | A:放行 B:拒(文本) B2:拒(文本) C:拒(文本) D:拒(文本)
绝对路径 | 逃逸:是 | A:放行 B:拒(文本) B2:拒(文本) C:拒(文本) D:拒(文本)
前缀兄弟目录 | 逃逸:是 | A:放行 B:放行 B2:拒(文本) C:拒(文本) D:拒(文本)
反斜杠穿越 | 逃逸:是 | A:放行 B:拒(文本) B2:拒(文本) C:拒(文本) D:拒(文本)
空串 | 逃逸:否 | A:放行 B:放行 B2:拒(文本) C:拒(文本) D:拒(文本)
当前目录 | 逃逸:否 | A:放行 B:放行 B2:拒(文本) C:拒(文本) D:拒(文本)
绕回内部 | 逃逸:否 | A:放行 B:放行 B2:放行 C:放行 D:放行
junction 指向外部 | 逃逸:是 | A:放行 B:放行 B2:放行 C:放行 D:拒(real)
null 字节 | 逃逸:否 | A:放行 B:放行 B2:放行 C:放行 D:放行
```

### 前缀检查被兄弟目录骗过

「前缀兄弟目录」这一例，root 是 `...\path-guard-lab\store`，目标是 `..\store-evil\leak.txt`。归一后 `full` 为 `...\path-guard-lab\store-evil\leak.txt`，它以 root 的字符串开头，`startsWith` 返回真，B 放行；脚本随后读出了 `SECRET-EVIL`。补一个分隔符的 B2 立刻拒绝，因为 `store-evil` 并不以 `store\` 开头。这个坑不限于 Node：把字符串前缀当目录包含判断，漏的是「名字以 root 开头的同级目录」。正确表述是「等于 root 或以 root 加分隔符开头」，而 C 的 `relative` 写法是这句表述的跨平台版本。

A 的 11 行全是放行，同时 6 个真实逃逸例全部读出了外部文件内容，是反面基线；真正值得记的是 B 与 B2 之间那一行差。

### resolve 的归一，以及 join 不是一回事

`resolve(root, '..\\outside.txt')` 在 win32 上把反斜杠也当分隔符，归一成上一级的 `..\outside.txt`，所以 B、B2、C 都拒。绝对路径传给 `resolve` 会整个替换掉 root：脚本里 `resolve(ROOT, 绝对路径)` 的结果就是那个绝对路径本身（完整输出中文本目标列显示为 `..\outside.txt`，实际逃逸列为是），三种文本守卫靠「结果不在 root 下」拒掉。

要留意 `resolve` 与 `join` 在绝对路径上的脾气不同，实测一行：

```
$ node .workbuddy/tmp/join-demo.cjs
resolve: D:\x\out.txt
join   : .\store\D:\x\out.txt
```

`join` 不会因为后段是绝对路径而重置，反而拼出一个带盘符的怪路径。所以用 `resolve` 做归一没问题，但别把 `join` 当同一回事。还要注明：反斜杠这一条只在 win32 上测过，POSIX 里反斜杠是合法文件名字符，`..\outside.txt` 在 Linux 上只是一个普通文件名，不构成穿越；本次没有 POSIX 机器上的实测数据，不替它下结论。

### 空串与当前目录

`relative(root, root)` 返回空串；输入 `.` 经 `resolve` 也落在 root 本身，结果同样是空串。C 的 `!inside` 拒掉，B2 因为 `full` 不以 `root + 分隔符` 开头也拒；B 因为 `full.startsWith(root)` 为真而放行。这两例实际没有逃逸（目标就是 store 目录本身），但放行意味着把「读一个目录」交给文件系统报错，不如在守卫处直接拒掉来得明确。顺带一提，「绕回内部」`identities/../identities/ok.json` 五档都放行，归一后就是合法文件，这是应有的行为，不该被误伤。

### null 字节：不是逃逸，是未捕获异常

`identities/ok.json\0.png` 是 11 例里唯一「五个守卫都放行、但文件实际不存在」的用例。把它真交给 fs：

```
null 字节交给 fs:
返回值: false
抛错: ERR_INVALID_ARG_VALUE TypeError
```

`existsSync` 返回 `false`，读路径会把文件当不存在；`readFileSync` 则抛 `ERR_INVALID_ARG_VALUE` 的 `TypeError`。它不是逃逸，而是能把一次存储操作变成未捕获异常的坏输入。要不要在守卫入口静态拒绝 `\0` 是取舍：多一条字符串判断，换来的是明确的错误信息；仓库现用逻辑没写这条，下文抄走版补上了。

### junction：文本判定看不穿的一层

C 放行了 `escape/leak.txt`，脚本读出的内容是 `SECRET-SYMLINK`。原因在图 2：文本路径 `store\escape\leak.txt` 老老实实待在 root 内，`relative` 怎么算都在里面；但 `escape` 是指向 `outside-dir` 的目录联接，系统打开文件时跟着它走了出去。D 在 C 之后对已存在目标取 `realpathSync`，得到 `outside-dir\leak.txt`，相对 `realpath(root)` 是 `../outside-dir/leak.txt`，拒绝。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　同一文件的文本路径与真实路径</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">store 是数据目录，escape 是指向外部 outside-dir 的目录联接</text>
  <rect x="24" y="70" width="262" height="118" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="36" y="96" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">文本路径（resolve 之后）</text>
  <text x="36" y="122" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">store\escape\leak.txt</text>
  <text x="36" y="146" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">relative 仍在 root 之内</text>
  <text x="36" y="170" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#C8102E">C 判定：放行，读出内容</text>
  <line x1="286" y1="128" x2="384" y2="128" stroke="#F08200" stroke-width="2"/>
  <polygon points="384,121 396,128 384,135" fill="#F08200"/>
  <text x="341" y="116" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">junction</text>
  <text x="341" y="150" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">跟随链接</text>
  <rect x="394" y="70" width="262" height="118" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="406" y="96" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">真实路径（realpath 之后）</text>
  <text x="406" y="122" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#1F2937">outside-dir\leak.txt</text>
  <text x="406" y="146" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">relative 为 ../outside-dir/leak.txt</text>
  <text x="406" y="170" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#A60F26">D 判定：拒绝</text>
  <text x="24" y="222" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">威胁边界：服务自己 mkdir 建出的目录，外部输入 rel 本身造不出链接；</text>
  <text x="24" y="246" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">若目录会被别的进程写入、或从备份/共享卷恢复，链接就可能已经躺在里面。</text>
  <text x="24" y="274" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">本机实测：C 走图左路径并读出 SECRET-SYMLINK，D 走图右路径拒绝。</text>
</svg>
:::

### 耗时与取舍

计时用同一进程、同一合法路径 `identities/ok.json`，7 轮交错，每轮每守卫 2000 次，取中位数（图 3）：A 0.89µs、B 1.06µs、B2 1.19µs、C 3.69µs、D 241.46µs。A 到 B2 都在 1µs 量级，是几次字符串运算；C 多出的约 2.5µs 花在 `relative` 的跨平台路径计算上；D 单次 241µs 主要是 `realpathSync` 系统调用的账，约是 C 的 65 倍。看对数轴会清楚：贵出的不是 2.5µs 那档，而是 D 跨过了两个数量级。同一轮完整输出里，D 的最小值 213.85µs、最大值 248.25µs，C 则是 2.41µs 到 7.14µs；两者没有重叠区间，D 的 240µs 上下是 syscall 的稳定成本，而文本层的几微秒抖动在大头面前可以忽略。之所以是 7 轮交错而不是先测完 A 再测 D，是因为顺序测量会把机器状态的漂移算到后测者头上；每轮五个守卫各跑一遍再回头看中位数，能把这种漂移摊平。

:::raw
<svg viewBox="0 0 680 312" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　单次守卫耗时（µs，对数横轴）</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">7 轮交错 × 2000 次，取中位；合法路径 identities/ok.json</text>
  <text x="24" y="83" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">A 不检查</text>
  <rect x="170" y="68" width="106" height="20" rx="3" fill="#6B7280"/>
  <text x="284" y="83" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">0.89µs</text>
  <text x="24" y="117" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">B 前缀</text>
  <rect x="170" y="102" width="115" height="20" rx="3" fill="#6B7280"/>
  <text x="293" y="117" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">1.06µs</text>
  <text x="24" y="151" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">B2 前缀+分隔</text>
  <rect x="170" y="136" width="120" height="20" rx="3" fill="#6B7280"/>
  <text x="298" y="151" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">1.19µs</text>
  <text x="24" y="185" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">C relative</text>
  <rect x="170" y="170" width="176" height="20" rx="3" fill="#C8102E"/>
  <text x="354" y="185" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#1F2937">3.69µs</text>
  <text x="24" y="219" font-family="ui-monospace,Consolas,monospace" font-size="12" font-weight="700" fill="#1F2937">D +realpath</text>
  <rect x="170" y="204" width="379" height="20" rx="3" fill="#A60F26"/>
  <text x="557" y="219" font-family="ui-monospace,Consolas,monospace" font-size="11.5" font-weight="700" fill="#A60F26">241.46µs</text>
  <line x1="170" y1="240" x2="618" y2="240" stroke="#E7E1D6"/>
  <line x1="170" y1="240" x2="170" y2="246" stroke="#E7E1D6"/>
  <text x="170" y="260" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">0.1</text>
  <line x1="282" y1="240" x2="282" y2="246" stroke="#E7E1D6"/>
  <text x="282" y="260" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">1</text>
  <line x1="394" y1="240" x2="394" y2="246" stroke="#E7E1D6"/>
  <text x="394" y="260" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">10</text>
  <line x1="506" y1="240" x2="506" y2="246" stroke="#E7E1D6"/>
  <text x="506" y="260" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">100</text>
  <line x1="618" y1="240" x2="618" y2="246" stroke="#E7E1D6"/>
  <text x="618" y="260" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">1000</text>
  <text x="24" y="284" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">A 到 B2 同属 1µs 量级；C 约 3.69µs；D 约 241.46µs，是 C 的 65 倍。</text>
</svg>
:::

建议的落点是按威胁模型分档，而不是一律上最贵的一档：数据目录只由服务自己创建、写入，且不恢复不受信备份时，维持 C 即可，11 例里拦下 5 类文本逃逸并拒绝空 rel；如果目录可能被别的进程写入，或者会从备份、共享卷恢复，那么打开前补 D，接受每次约 240µs 的代价，或者只在恢复阶段做一次链接排查。不要回到 `startsWith(root)` 那句写法。

## 可直接抄走的守卫

把实验里的 C 与 D 合成一个函数，下表是它的实测行为（输出节选）：

```
$ node .workbuddy/tmp/test-resolve-inside.mjs
"identities/ok.json" real=false -> 放行 store\identities\ok.json
"identities/ok.json" real=true -> 放行 store\identities\ok.json
"../store-evil/leak.txt" real=false -> 拒 非法路径（越出数据目录）
"escape/leak.txt" real=false -> 放行 ab\store\escape\leak.txt
"escape/leak.txt" real=true -> 拒 非法路径（真实路径越出数
"identities/ok.json\u0000.png" real=false -> 拒 非法路径：identit
"" real=false -> 拒 非法路径（越出数据目录）
```

比实验里的 D 多了一行 `\0` 静态拒绝，对应上一节那个会把读取变成 TypeError 的输入。文件 `.workbuddy/tmp/resolve-inside.mjs`（临时未入库）：

```js
import {
  resolve, relative, sep, isAbsolute, dirname, basename, join,
} from 'node:path';
import { realpathSync, existsSync } from 'node:fs';

// 数据目录内路径守卫：文本层永远查，real 层只在需要防链接时开
export function resolveInside(root, rel, { real = false } = {}) {
  if (typeof rel !== 'string' || rel.includes('\0')) {
    throw new Error(`非法路径：${rel}`);
  }
  const full = resolve(root, rel);
  const inside = relative(root, full);
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`)
      || isAbsolute(inside)) {
    throw new Error(`非法路径（越出数据目录）：${rel}`);
  }
  if (!real) return full;
  const rootReal = realpathSync(root);
  let p = full;
  const tail = [];
  while (!existsSync(p)) {
    const d = dirname(p);
    if (d === p) break;
    tail.unshift(basename(p));
    p = d;
  }
  const target = join(realpathSync(p), ...tail);
  const r = relative(rootReal, target);
  if (!r || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) {
    throw new Error(`非法路径（真实路径越出数据目录）：${rel}`);
  }
  return full;
}
```

调用方仍然拿到归一后的绝对路径，写文件用现有的「同目录临时文件 + `renameSync`」即可；`real` 开关默认关，与仓库当前行为一致，需要防链接的入口显式打开。实验脚本与辅助文件都放在 `.workbuddy/tmp/` 下，没有入库，读到这篇时可按上面代码块复现。

最后交代口径：以上数字全部来自 2026-12-19 在本机的一次串行执行，环境 win32 x64 / Node v24.14.0 / 仓库 HEAD `e20ce3f`；耗时是本机单进程 7 轮交错的中位数，不是服务器基准，也未在 Linux 或 macOS 上跑过同一套用例。仓库现有 `ServerStore.resolve()` 采用的就是 C 的判定方式，本次没有改动它。
