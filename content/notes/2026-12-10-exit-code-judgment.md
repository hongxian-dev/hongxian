---
title: 退出码被管道吞掉：8 种判法的实测
date: 2026-12-10
summary: 同一条会失败的命令，8 种写法各判 100 次，4 种一次都没抓到，屏幕上却还印着「构建失败」。文中有仓库里真实复现的 7 条命令与输出、管道单次成本，以及可抄走的 judge.sh，只用退出码判定。
tags: Shell, 测试可靠性, 实测, 工程习惯
---

仓库的记忆文件里躺着两条教训。一条是 `npm run verify | tail`：npm 失败退出 1，管道末端 `tail` 退出 0，脚本于是认为全绿——真发生过。另一条是 `git push`：退出码 0、零输出、远端 HEAD 一动不动，判定「推送成功」。

两次都不是代码错，是**判定**错。前两篇写的分别是「npm 包到底发出去没有」和「一次密码学操作有多贵」；这篇是同一个毛病的第三面：**一条命令跑完，你凭什么说它过了。**

## 先说结论

样本是一个必然会失败的「测试运行器」替身：打印 40 行 `ok`，再往 stderr 打一行 `FAIL`，`exit 1`。8 种写法各跑 100 次，看有几次能拿到非 0。

| 写法 | 抓到失败次数 | 判定到的退出码 | 结论 |
|---|---|---|---|
| 直接跑，下一句取 `$?` | 100/100 | 1 | 可用，最朴素 |
| 输出重定向到日志，下一句取 `$?` | 100/100 | 1 | 可用，本文推荐 |
| `set -o pipefail` 后再接 `tail` | 100/100 | 1 | 可用，一行开关 |
| 管道后取 `${PIPESTATUS[0]}` | 100/100 | 1 | 可用，但极脆 |
| 管道接 `tail -n 3` | 0/100 | 0 | 不可用 |
| 管道接 `tee 日志` | 0/100 | 0 | 不可用 |
| `if !` 取反，管道接 `tail` | 0/100 | 0 | 不可用，负号无效 |
| 管道接 `tail` 再 `&& echo 通过` | 0/100 | 0 | 最危险：主动造假绿 |

对照组（换成 `exit 0` 的样本）8 种写法全部判 0，所以这四行不是「永远报失败」，是**永远报通过**。

## 退出码不是数据流

管道搬的是 stdout 的字节。退出码不在其中。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　退出码在哪一步被换掉</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">命令失败 → 管道 → 判定读到的却是末端进程的返回值</text>
  <rect x="40" y="76" width="160" height="86" rx="4" fill="#FDFBF7" stroke="#C8102E" stroke-width="1.5"/>
  <text x="120" y="100" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">你的命令</text>
  <text x="120" y="122" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#A60F26">exit 1</text>
  <text x="120" y="143" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">40 行 ok 已进管道</text>
  <line x1="200" y1="119" x2="246" y2="119" stroke="#6B7280" stroke-width="1.4"/>
  <path d="M240 114 L248 119 L240 124 Z" fill="#6B7280"/>
  <text x="223" y="108" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">stdout</text>
  <rect x="250" y="76" width="140" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="320" y="100" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#1F2937">| tail -n 3</text>
  <text x="320" y="124" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#F08200">exit 0</text>
  <text x="320" y="145" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">管道末端进程</text>
  <line x1="390" y1="119" x2="436" y2="119" stroke="#6B7280" stroke-width="1.4"/>
  <path d="M430 114 L438 119 L430 124 Z" fill="#6B7280"/>
  <rect x="440" y="76" width="160" height="86" rx="4" fill="#FFF" stroke="#F08200" stroke-width="1.5"/>
  <text x="520" y="99" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#1F2937">$? 读到的值</text>
  <text x="520" y="130" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="26" font-weight="700" fill="#F08200">0</text>
  <text x="520" y="150" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">脚本据此判「通过」</text>
  <path d="M120 162 L120 210 L432 210" fill="none" stroke="#6B7280" stroke-width="1.2" stroke-dasharray="4 4"/>
  <path d="M426 205 L434 210 L426 215 Z" fill="#6B7280"/>
  <text x="250" y="202" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">stderr</text>
  <rect x="440" y="186" width="180" height="52" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="530" y="208" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#1F2937">终端屏幕</text>
  <text x="530" y="226" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">错误信息照常出现</text>
  <text x="24" y="272" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">人眼看见「构建失败」和脚本拿到失败，走的是两条不同的路。</text>
</svg>
:::

`$?` 是**上一个前台管道末端进程**的返回值。`cmd | tail` 的末端是 `tail`，`tail` 读到了 3 行输入、正常退出，返回 0。所以这条链在任何情况下都返回 0，除了一种：`tail` 自己崩溃。

同一个机制还有个更隐蔽的副作用：stderr 根本不进管道。你把 stdout 接给 `tail`，`tail` 拿到的是 40 行 `ok`，那行 `FAIL` 直接落到终端上——于是屏幕上既有完整的错误，退出码又是 0。这个组合最骗人。

## 实验怎么搭的

三个文件，跑在 Git Bash 5.3.15（Windows，cygwin 构建）上。

样本刻意不做「只有一个 `exit 1`」的空壳——那种样本容易被误判成「我这样写也能过啊」。它打印 40 行正常输出后再失败，跟真实的测试运行器一个形状：

```bash
for i in $(seq 1 40); do printf 'ok %d - case_should_pass\n' "$i"; done
printf 'FAIL 1 test failed\n' >&2
exit 1
```

判定器是 8 个分支，每个分支只做一件事：把「被判定到的退出码」打印出来。主循环对失败样本和通过样本各跑 100 次，统计判对次数，同时记录耗时：

```text
$ ./judge-bench.sh 100
mode,n_fail_hit,n_fail_total,n_pass_hit,n_pass_total,ms_per_iter
direct,100,100,100,100,120
tail,0,100,100,100,127
tee,0,100,100,100,114
redir,100,100,100,100,114
pipefail,100,100,100,100,113
pstatus,100,100,100,100,116
ifneg,0,100,100,100,163
andchain,0,100,100,100,126
```

1600 次判定，整轮 3 分 20 秒。

## 逐项实测

### 直接跑，下一句取退出码

```bash
$ ./fail-child.sh >/dev/null 2>&1; echo $?
1
```

基线。`$?` 紧邻命令，中间没有任何进程替换，拿到 1。

### `> 日志 2>&1`，下一句取退出码

```bash
$ ./fail-child.sh > workdir/run.log 2>&1; echo $?
1
```

同样的 100/100。这是本文推荐的写法：输出没丢，退出码没错，还不依赖任何 shell 特性。

### `| tail -n 3`

```bash
$ ./fail-child.sh 2>&1 | tail -n 3 >/dev/null; echo $?
0
```

100 次全 0。这是绝大多数人写的版本——想看最后几行，顺手加个 `tail`。

### `| tee 日志`

```bash
$ ./fail-child.sh 2>&1 | tee workdir/run.log >/dev/null; echo $?
0
```

100 次全 0。`tee` 是另一个进程，另一个 0。想「既留日志又看屏幕」于是用 `tee`，代价和 `tail` 一模一样。

### `cmd | tail && echo 通过`

```bash
$ ./fail-child.sh 2>&1 | tail -n 3 >/dev/null && echo "→ 判定：全部通过"
→ 判定：全部通过
```

100 次全 0。这一条最坏：它不只判错，还**主动打印一句结论**。错误信息在屏幕上、结论说通过，两条信息同时成立，人只会信那条更明确的。

### `if ! cmd | tail`

```bash
$ if ! ./fail-child.sh 2>&1 | tail -n 3 >/dev/null; then echo 失败; else echo 通过; fi
通过
```

100 次全 0。`!` 取反的是**整个管道末端的返回值**，也就是 `tail` 的 0，取反成「假」，走 else。负号救不了，位置没变。

### `${PIPESTATUS[0]}`

```bash
$ ./fail-child.sh 2>&1 | tail -n 3 >/dev/null; echo ${PIPESTATUS[0]}
1
```

100 次全 1，确实能拿到第一个命令的退出码。但它有两处脆：

```bash
$ bash -c 'false | cat; echo 紧取=${PIPESTATUS[0]}; x=1; echo 隔取=${PIPESTATUS[0]}'
紧取=1
隔取=0
```

`PIPESTATUS` 是数组，任何后续命令都会把它重写。取值必须紧贴在管道后面一行，中间插一句 `echo`、一个 `if`、一行赋值，拿到的就是那个命令自己的状态。写进脚本里，往后加一行日志都可能把它打掉。

### `set -o pipefail`

```bash
$ ( set -o pipefail; ./fail-child.sh 2>&1 | tail -n 3 >/dev/null; echo $? )
1
```

100 次全 1。一行开关，语义是「管道中任一环节非 0，整条管道即非 0」。

它是我第二推荐的写法，但有个坑：`pipefail` 是**当前 shell 的选项**，只对本次生效，所以要么写在脚本头（`set -euo pipefail`，全局生效，同时也会让脚本在任何非 0 处提前退出），要么用子 shell 包一层（如上面括号里）。写在 CI 的 `run:` 段里通常没问题；写进 `sh -c "…"` 的一行命令里，就得注意它作用在你粘进去的那个 shell 上。

## `$?` 自己还有三个坑

拿到退出码之后，还有三处会把它弄丢。三个都是本次现场跑出来的。

第一个：`local` 加命令替换。

```bash
$ bash -c 'f(){ local o=$(./fail-child.sh 2>&1); echo 内=$?; }; f; echo 外=$?'
内=0
外=0
```

`local` 自己是一条命令，它返回的 0 把赋值失败盖掉了。顶层不带 `local` 就正常：

```bash
$ bash -c 'out=$(./fail-child.sh 2>&1); echo "顶层取到: $?"'
顶层取到: 1
```

写封装函数时栽在这里很常见，症状和「测试真的过了」一模一样，看不出区别。

第二个：`set -e` 管不到管道。

```bash
$ bash -c 'set -e; ./fail-child.sh 2>&1 | cat >/dev/null; echo "set -e 没有拦下，仍执行到这里"'
set -e 没有拦下，仍执行到这里
```

脚本继续往下执行，整段退出 0。`set -e` 看的是管道末端 `cat` 的返回值。补上 `pipefail` 才拦得住：

```bash
$ bash -c 'set -eo pipefail; ./fail-child.sh 2>&1 | cat >/dev/null; echo 不该出现'; echo $?
1
```

`不该出现` 没打印，整段退出 1。

第三个是好事：函数会原样透传最后一条命令的状态。

```bash
$ bash -c 'f(){ ./fail-child.sh >/dev/null 2>&1; }; f; echo "函数返回: $?"'
函数返回: 1
```

所以把判定包成函数并不额外丢码——前提是函数体最后一行就是那条命令。末尾多一句 `echo`，透传出去的立刻变成 `echo` 的 0。

顺带说一句对照组存在的理由。只跑失败样本，会得到「`tail` 那行 0/100」；但 0/100 也可能是「这个写法永远报失败」——那同样不能用。补一组 `exit 0` 的样本，8 种写法全部判 0，才能确认那四条橙色的真实含义是**永远报通过**，而不是永远报失败。判据的可信度，得两个方向都测。

## 把 8 行结果画在一起

:::raw
<svg viewBox="0 0 680 400" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="28" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　8 种写法各 100 次，抓到失败几次</text>
  <text x="24" y="48" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">样本真实退出码恒为 1；对照组（退出 0）8 种写法全部判 0</text>
  <rect x="470" y="16" width="12" height="12" fill="#C8102E"/>
  <text x="488" y="26" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">能抓到</text>
  <rect x="560" y="16" width="12" height="12" fill="#F08200"/>
  <text x="578" y="26" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">抓不到</text>
  <line x1="150" y1="70" x2="150" y2="366" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="150" y1="366" x2="554" y2="366" stroke="#E7E1D6" stroke-width="1"/>
  <line x1="350" y1="72" x2="350" y2="366" stroke="#E7E1D6" stroke-width="1" stroke-dasharray="3 4"/>
  <text x="150" y="384" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#9CA3AF">0</text>
  <text x="350" y="384" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#9CA3AF">50</text>
  <text x="550" y="384" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#9CA3AF">100</text>
  <text x="138" y="87" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">直接跑</text>
  <rect x="150" y="74" width="400" height="18" fill="#C8102E"/>
  <text x="558" y="88" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#374151">100</text>
  <text x="138" y="125" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">&gt; 日志 2&gt;&amp;1</text>
  <rect x="150" y="112" width="400" height="18" fill="#C8102E"/>
  <text x="558" y="126" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#374151">100</text>
  <text x="138" y="163" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">pipefail</text>
  <rect x="150" y="150" width="400" height="18" fill="#C8102E"/>
  <text x="558" y="164" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#374151">100</text>
  <text x="138" y="201" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">PIPESTATUS</text>
  <rect x="150" y="188" width="400" height="18" fill="#C8102E"/>
  <text x="558" y="202" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#374151">100</text>
  <text x="138" y="239" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">| tail</text>
  <rect x="150" y="226" width="2" height="18" fill="#F08200"/>
  <text x="162" y="240" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#F08200">0</text>
  <text x="138" y="277" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">| tee</text>
  <rect x="150" y="264" width="2" height="18" fill="#F08200"/>
  <text x="162" y="278" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#F08200">0</text>
  <text x="138" y="315" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">if ! cmd | tail</text>
  <rect x="150" y="302" width="2" height="18" fill="#F08200"/>
  <text x="162" y="316" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#F08200">0</text>
  <text x="138" y="353" text-anchor="end" font-family="ui-monospace,Consolas,monospace" font-size="11.5" fill="#374151">&amp;&amp; echo 通过</text>
  <rect x="150" y="340" width="2" height="18" fill="#F08200"/>
  <text x="162" y="354" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#F08200">0</text>
</svg>
:::

四条红的是「能报错」，四条橙的是「永远报通过」——注意配色逻辑：**红在这里表示结果可信，不是危险。**

耗时那列（`ms_per_iter` 113–163）别当性能结论看。它的主体是子进程创建成本，两次运行之间的抖动比写法差异大；`ifneg` 那行的 163 我没拆原因，不猜。

## 仓库里真实复现一遍

上面是替身样本。换成项目里真实的构建脚本——`scripts/build-notes.mjs` 缺 frontmatter 字段时会 `exit 1`——故意放一个缺 `summary` 的笔记进去：

```bash
$ node scripts/build-notes.mjs --check; echo "exit=$?"
构建失败：
  - zz-bench-broken.md: 缺 summary
exit=1
```

接管道，只接 stdout：

```bash
$ node scripts/build-notes.mjs --check | tail -n 3; echo "exit=$?"
exit=0
```

屏幕上照样有那两行红字（它们走 stderr，没进管道），退出码变成了 0。

接上 `2>&1`，把错误一起塞进管道——就是文章开头那种「屏幕上写着失败、结论说通过」：

```bash
$ node scripts/build-notes.mjs --check 2>&1 | tail -n 3; echo "exit=$?"
构建失败：
  - zz-bench-broken.md: 缺 summary
exit=0
```

包一层 npm 也一样，`tail` 前面多了一个 npm 进程，不多一个 0 的可能：

```bash
$ npm run notes:check 2>&1 | tail -n 3; echo "exit=$?"

构建失败：
  - zz-bench-broken.md: 缺 summary
exit=0
```

再挂 `&& echo`：

```bash
$ (npm run notes:check 2>&1 | tail -n 2) && echo "→ 判定：全部通过"
构建失败：
  - zz-bench-broken.md: 缺 summary
→ 判定：全部通过
```

两行错误紧跟着一句「全部通过」。这就是假绿长什么样。

换回正确写法，两种都对：

```bash
$ set -o pipefail
$ node scripts/build-notes.mjs --check 2>&1 | tail -n 2; echo "exit=$?"
构建失败：
  - zz-bench-broken.md: 缺 summary
exit=1

$ node scripts/build-notes.mjs --check > notes-check.log 2>&1; echo "exit=$?"
exit=1
```

实验完删掉样本，构建回到 2 篇、退出 0（那时本篇还没入库）。

## 管道不是免费的

顺手测了一件事：不加管道的判定是不是更省。200 次循环：

```text
内置 true 200 次: 67ms
外部 /usr/bin/true 200 次: 6035ms
echo hi | /usr/bin/true 200 次: 10053ms
echo hi | tail -n 1 200 次: 10751ms
```

折算单次：内置命令 0.34ms，起一个外部进程 30.2ms，再加一段管道 50.3ms。在这台 Windows 的 Git Bash 上，**每加一个 `| tail` 大约 54ms**。

所以「用管道看最后几行」不只是判定失效，还在一轮 200 次的循环里多花 10.7 秒。这个数字是 cygwin 的进程创建成本，Linux 上没测，不推广——但即使只有 5ms，判断依据也不该是性能，而是它对不对。

## 真实规模：455 行，没有一行是判据

同一台机上把完整校验跑一遍：

```bash
$ npm run verify > verify-full.log 2>&1; echo "exit=$?"
exit=0
```

耗时 46.78 秒，输出 455 行、24358 字节。里面有 32 个测试文件 384 个测试（12.41 秒）、MCP E2E 125/125、服务端 E2E 21/21、宿主冒烟 21/21，以及网页校验的一串 `✓`——带勾的行 295 行，明写「通过」字样的 6 行。

第二次用 `judge.sh` 包着跑同一命令：退出码 0，耗时 25 秒，输出 451 行。

同一个命令、同一台机，两次耗时差近一倍。**耗时不能当判据**：它随磁盘缓存和构建产物状态浮动，跟「代码对不对」没有稳定关系。455 行输出也不能当判据——人眼只能看最后 5 行，中间那 450 行没人会逐行读。剩下唯一稳定的信号就是退出码。

## 可以抄走的判定脚本

:::raw
<svg viewBox="0 0 680 360" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="28" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　judge.sh 的判定链</text>
  <text x="24" y="48" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">全程不经过管道：输出落文件，退出码在下一句取值，最后原样外传</text>
  <rect x="140" y="68" width="400" height="46" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="340" y="88" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">第一步：整条命令的输出写进日志</text>
  <text x="340" y="105" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">"$@" &gt;"$LOG" 2&gt;&amp;1</text>
  <line x1="340" y1="114" x2="340" y2="136" stroke="#6B7280" stroke-width="1.4"/>
  <path d="M335 130 L340 138 L345 130 Z" fill="#6B7280"/>
  <rect x="140" y="138" width="400" height="46" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="340" y="158" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">第二步：紧接下一句取退出码</text>
  <text x="340" y="175" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" fill="#6B7280">RC=$?</text>
  <line x1="340" y1="184" x2="340" y2="206" stroke="#6B7280" stroke-width="1.4"/>
  <path d="M335 200 L340 208 L345 200 Z" fill="#6B7280"/>
  <rect x="220" y="208" width="240" height="44" rx="4" fill="#FFF" stroke="#C8102E" stroke-width="1.5"/>
  <text x="340" y="235" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#A60F26">RC 是否等于 0</text>
  <path d="M340 252 L340 272 L205 272 L205 288" fill="none" stroke="#6B7280" stroke-width="1.4"/>
  <path d="M200 282 L205 290 L210 282 Z" fill="#6B7280"/>
  <path d="M340 272 L495 272 L495 288" fill="none" stroke="#F08200" stroke-width="1.4"/>
  <path d="M490 282 L495 290 L500 282 Z" fill="#F08200"/>
  <text x="255" y="265" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">是</text>
  <text x="425" y="265" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#F08200">否</text>
  <rect x="60" y="290" width="290" height="58" rx="4" fill="#FDFBF7" stroke="#E7E1D6" stroke-width="1.5"/>
  <text x="205" y="311" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">判定通过 → exit 0</text>
  <text x="205" y="331" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">日志尾部照样打印，供人核对</text>
  <rect x="370" y="290" width="250" height="58" rx="4" fill="#FDFBF7" stroke="#F08200" stroke-width="1.5"/>
  <text x="495" y="311" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#1F2937">判定失败 → exit 1</text>
  <text x="495" y="331" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">打印末 N 行 + 日志路径</text>
</svg>
:::

```bash
#!/usr/bin/env bash
# judge.sh —— 只用「真实退出码」判定通过与否
# 用法: ./judge.sh --tail 20 --log /tmp/v.log -- npm run verify
set -u
TAILN=8
LOG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tail) TAILN="$2"; shift 2 ;;
    --log)  LOG="$2";   shift 2 ;;
    --)     shift; break ;;
    *)      break ;;
  esac
done
[ -n "$LOG" ] || LOG="$(mktemp -t judge-XXXXXX.log)"

SECONDS=0
"$@" >"$LOG" 2>&1
RC=$?
ELAPSED=$SECONDS

printf '退出码 %s ｜ 耗时 %ss ｜ 输出 %s 行 ｜ 日志 %s\n' \
  "$RC" "$ELAPSED" "$(wc -l <"$LOG")" "$LOG"
tail -n "$TAILN" "$LOG"
[ "$RC" -eq 0 ] && echo '判定：通过' || echo "判定：失败（退出码 $RC）" >&2
exit "$RC"
```

对失败样本和通过样本各跑一次：

```text
$ ./judge.sh --tail 3 -- ./fail-child.sh; echo 上层退出码=$?
退出码 1 ｜ 耗时 0s ｜ 输出 41 行 ｜ 日志 /tmp/judge-YWfw7F.log
ok 39 - case_should_pass
ok 40 - case_should_pass
FAIL 1 test failed
判定：失败（退出码 1）
上层退出码=1
```

```text
$ ./judge.sh --tail 4 --log verify-via-judge.log -- npm run verify; echo 上层退出码=$?
退出码 0 ｜ 耗时 25s ｜ 输出 451 行 ｜ 日志 verify-via-judge.log
✓ 首页 raw < 110KB（单文件 + 一张赞赏码） — 103.0KB
✓ 首页 gzip < 40KB（实际传输体积） — 30.7KB

全部通过
判定：通过
上层退出码=0
```

三条使用口径：

1. **不要把 `judge.sh` 再接到管道后面。** `./judge.sh ... | tail` 会重新把退出码换掉，前面所有工作白做。要看尾部，用 `--tail`。
2. **`exit "$RC"` 必须有。** 判定正确但退出码归零，上一层照样被骗。这个脚本里它是倒数第二行，删掉就等于把 `&& echo` 那句又写了一遍。
3. **失败时先看日志路径，再看尾部。** 尾部 8 行只够定位「哪一关挂了」，真正的原因往往在中间。

## 边界与未验证

- 本文所有数字来自 Git Bash 5.3.15 / Windows / 2026-12-10 的同一台机。Linux 与 macOS 未测，进程创建成本那 50ms 不能跨平台外推。
- `${PIPESTATUS[0]}` 是 bash 的数组；dash / busybox sh 上有没有**我没能验证**——这台机的 `/bin/sh` 就是 bash 的副本，换不了 shell。保险起见，跨环境就用 `pipefail` 或重定向。
- zsh 下 `pipefail` 与 `PIPESTATUS` 的行为未测。
- 脚本里的 `mktemp -t` 在 macOS 上模板参数形式不同，未测。
- 文章开头两条「判定错」的记录来自本仓库 `.workbuddy/memory/`，是当时的过程记录，不是本次重跑。本次重跑的东西全部在上面。

一句话收尾：**判据只能有一个，而且必须是退出码。** 屏幕上那行红字是给人看的，不是给机器看的——两者混用，就是「构建失败 / 全部通过」这种句子诞生的地方。
