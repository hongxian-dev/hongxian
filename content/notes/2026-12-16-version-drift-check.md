---
title: 版本号散落 9 个文件：4 种检查法实测
date: 2026-12-16
summary: 版本号散在 9 个 JSON 文件共 26 处：五个包、根清单、包间依赖、锁文件与连接器。沙箱里跑一次 bump，脚本只改 12 处，留下 14 处漂移。用 7 个场景横评 4 种检查法，附零依赖对齐脚本。
tags: 版本管理, monorepo, 发布流程, 实测
---

前五篇分别量过 npm 发布判据、匹配卡签发开销、退出码判定、MCP 启动耗时和安装体积。这一篇换到发版日才会疼的地方：版本号本身。月老的版本号不是一处，而是同时写在五个包、根清单、包间依赖、锁文件、连接器市场素材里；任何一处没跟上，用户就会撞上「市场写 0.1.3、实际跑 0.1.2」这类错位。这次不写观点，直接在仓库副本里造 6 种单点漂移和 1 个全量同步基线，用 4 种现成检查法逐个跑，看谁真能抓到。

## 先说结论

在 0.1.2 仓库上以 0.1.3 为发布目标，7 个场景的判定结果如下（通过＝放行，报错＝拦截）：

| 场景 | A README 命令 | B grep 旧号 | C 对齐脚本 | D tag 校验 |
|---|---|---|---|---|
| S0 全量同步 0.1.3（基线） | 通过 | 报错 | 通过 | 通过 |
| S1 meta 改 0.1.3，mcp.json 漏了 | 通过 | 报错 | 报错 | 通过 |
| S2 mcp.json 改 0.1.3，meta 漏了 | 通过 | 报错 | 报错 | 通过 |
| S3 忘了更新 package-lock | 通过 | 报错 | 报错 | 通过 |
| S4 只把 mcp 包改成 0.1.3 | 通过 | 报错 | 报错 | 报错 |
| S5 包间依赖写成 ^0.1.3 | 通过 | 报错 | 报错 | 通过 |
| S6 文档里仍是旧号 | 通过 | 报错 | 通过 | 通过 |

A 在 7 个场景里全部放行，因为它只检查两个 JSON 文件能否解析、字符串在不在，从不比较两边是否相等；B 连已全量同步的基线都报警（已发布笔记里仍有 8 个文件写着 0.1.2），7 个场景结果完全一样，等于零区分度；D 只抓到 1 个（S4）；C 抓到了全部 5 个机器可读锚点的漂移，基线通过，只有文档旧号按设计放行。

## 版本号到底散在哪

在干净仓库里跑新写的对齐脚本，输出只有一行：

```
$ node scripts/check-version.mjs
✓ 版本一致：0.1.2（26 处锚点全部对齐）
```

26 处锚点分布在 9 个 JSON 文件，按位置分六类：

- 五个包的 `package.json` 版本：schema、crypto、core、mcp、server，共 5 处；
- 根 `package.json` 版本：1 处；
- 包间依赖的精确版本：core 依赖 crypto 与 schema，mcp 依赖 core、crypto、schema，server 依赖 schema，共 6 处；
- `package-lock.json`：根版本 1 处、5 个 workspace 条目、6 条包间依赖，共 12 处；
- `connector/connector-meta.json` 的 `version`：1 处；
- `connector/mcp.json` 的 `args` 里锁定的 `@hongxian/mcp@0.1.2`：1 处。

这些位置不是随便挑的：包间依赖故意写成精确版本（不带 `^`），因为发布顺序有先后，带范围会让先装的包解析到不存在的版本；连接器那两处则决定市场展示的版本和用户机器上实际拉起的版本。麻烦在于仓库自带的升级脚本只管前两类加第三条。

有人会问锁文件为什么也算锚点：它不给人看，但 `bump-version` 脚本末尾打印的下一步第一条就是 `npm install --package-lock-only`，说明作者知道改完包版本后 lock 会落后；只是这一步要人手动跑，忘了就留下 12 处旧值。连接器两处连提示都没有，因为升级脚本维护的清单里根本没有 connector 目录。

## 现场实测：bump 一次，还剩 14 处旧号

环境：Windows 10.0.26300，Node v24.14.0，npm 11.9.0，仓库 HEAD `3c5d5b2`，2026-12-16 当天串行执行。每个场景都从同一份干净的仓库副本开始（排除 `node_modules`、`.git` 与技术文档目录），各自复制到独立目录后再执行变异动作，然后依次运行 4 个探测函数；探测函数只返回 0 或 1，0 表示判定一致，1 表示发现不一致，7 个场景共用同一套函数，不掺人工判断。场景里的升级操作跑的是真实的升级脚本：

```
$ node scripts/bump-version.mjs patch
0.1.2 → 0.1.3

✓ @hongxian/schema
    version 0.1.2 → 0.1.3
✓ @hongxian/crypto
    version 0.1.2 → 0.1.3
✓ @hongxian/core
    version 0.1.2 → 0.1.3
    dependencies.@hongxian/crypto 0.1.2 → 0.1.3
    dependencies.@hongxian/schema 0.1.2 → 0.1.3
……
✓ root package.json
    version 0.1.2 → 0.1.3
```

（上面省略了 mcp 与 server 两段的中间行；脚本实际改写了 5 个包、根清单和 6 条包间依赖，共 12 处锚点。）

紧接着跑对齐脚本，它报出 14 处漂移：

```
$ node scripts/check-version.mjs
✗ 版本漂移 14 处（基准 0.1.3）：
  - package-lock.json: lock=0.1.2 root=0.1.2 != 0.1.3
  - lock packages/schema: 0.1.2 != 0.1.3
  - lock packages/core deps.@hongxian/schema: "0.1.2" != "0.1.3"
  - connector/connector-meta.json: 0.1.2 != 0.1.3
  - connector/mcp.json: @hongxian/mcp@0.1.2 != @0.1.3
exit=1
```

（中间省略的 9 行是锁文件里其余 workspace 条目与依赖，同样停在 0.1.2。）锁文件 12 处、连接器 2 处。此时全仓库搜旧号 `0\.1\.2` 命中 14 个文件：3 个是没跟上的 JSON（锁文件、两份连接器清单），其余 11 个是 README、spec、连接器说明、三篇已发布笔记的源稿与构建产物、首页与归档页。这里的 14 个文件与 14 处漂移只是数字碰巧相同，口径并不一样：前者按文件计，后者按锚点计，光 `package-lock.json` 一个文件里就占了 12 处。

更值得警惕的是「看起来全绿」。同一时刻在副本里验证（演练输出的末行原文较长，按逗号折成两行）：

```
$ node packages/mcp/dist/index.js --version
0.1.3
$ node scripts/publish-all.mjs --dry-run
演练通过（未上传）：@hongxian/schema@0.1.3, @hongxian/crypto@0.1.3,
@hongxian/core@0.1.3, @hongxian/mcp@0.1.3
exit=0
```

命令行报 0.1.3（运行时读 `package.json`），发布演练四个包全绿，可连接器的两份清单还停在 0.1.2。如果只改了 `connector-meta.json` 而漏了 `mcp.json`（场景 S1），市场页面展示 0.1.3，`npx` 拉起的却是 0.1.2——这正是连接器说明里写过的 0.1.1 踩坑复发。

锁文件倒是有一条现成修法：在副本里执行 `npm install --package-lock-only`，`package-lock.json` 改了 13 行，漂移数从 14 降到 2，剩下的全是连接器。

这次也没有改动 `bump-version.mjs` 让它自动去改连接器两份清单。理由是那两处属于要随连接器市场提审一起变的发布素材，由闸门脚本报错、人确认后再改，比升级脚本悄悄代改更稳；真要自动化，也应单独写连接器升级步骤，而不是塞进包版本脚本里。

## 逐个实测四种检查法

### A：connector/README.md 里的验证命令

原样照抄那四条命令，在 S1（meta 已是 0.1.3、mcp.json 仍是 0.1.2）上跑：

```
$ grep -o 'mcp@[0-9.]*' connector/mcp.json
mcp@0.1.2
$ grep -o '"version": "[0-9.]*"' connector/connector-meta.json
"version": "0.1.3"
exit=0
```

两条命令都找到匹配，退出码 0。它证明的只是「两个 JSON 能解析、目标字段存在」，却把 0.1.2 和 0.1.3 并排放着也算通过。四个条件用 `&&` 串联，没有任何一处比较两边的值，所以 7 个场景 7 次放行。

这两条 grep 原本是给人肉眼对照用的：两行版本号打印出来，人看一眼就知道是否一致；但放进 `&&` 链当自动检查，退出码只反映「找没找到」，永远发现不了不一致。

### B：bump 之后全局 grep 旧版本号

思路是「旧号不见了就干净」。问题在文档：哪怕把 9 个 JSON 文件全改到 0.1.3，仓库里仍有 8 个文件含 `0\.1\.2`——首页列表、归档页、三篇已发布技术笔记的构建产物与源稿。它们在讲历史，改掉反而失真。于是基线 S0 也报警，S1 到 S6 同样报警，7 个场景输出一模一样，没法当闸门。

### C：对齐脚本 check-version.mjs

六个检查段对应上面六类锚点，基准取 `packages/schema` 的版本，全部读 JSON 比较，不猜字符串。7 个场景里，基线通过；S1 到 S5 全部报错并指出具体文件和期望值；S6 通过——它不扫文档，这是刻意划的边界，因为历史文档里的旧版本号不能被机器统一改写。把图 2 的矩阵按行读更直观：A 一行七个「通过」，B 一行一个「误报」加六个「报错」，两行在七列里毫无变化；D 只在 S4 那一格变红；只有 C 的判定随场景变化——基线与文档场景放行，S1 至 S5 全红。完整脚本如下，零依赖，放进 `scripts/check-version.mjs` 即可：

```js
#!/usr/bin/env node
/**
 * 版本一致性检查：版本号散落在 9 个 JSON 文件，任何一处漂移都有人踩坑。
 * 零依赖，仓库根目录运行：node scripts/check-version.mjs [--json]
 */
import { readFileSync } from 'node:fs';
import { PACKAGES, NOT_YET } from './packages.mjs';

const json = process.argv.includes('--json');
const all = [...PACKAGES, ...NOT_YET];
const names = new Set(all.map((p) => p.name));
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const bad = [];
const ok = [];
const fail = (at, msg) => bad.push(`${at}: ${msg}`);
const pass = (at) => ok.push(at);
const diff = (got, exp) => `${got} != ${exp}`;

// 1) 五个包必须同版本，以 packages/schema 为基准
const pkgs = all.map(({ name, dir }) => ({
  name, dir, pkg: readJson(`${dir}/package.json`),
}));
const exp = pkgs[0].pkg.version;
for (const { name, pkg } of pkgs) {
  if (pkg.version !== exp) fail(name, diff(pkg.version, exp));
  else pass(name);
}

// 2) 根 package.json 跟随
const rootPkg = readJson('package.json');
if (rootPkg.version !== exp) {
  fail('根 package.json', diff(rootPkg.version, exp));
}
else pass('根 package.json');

// 3) 包间依赖必须是精确的 exp（带 ^ / ~ 也算漂移）
const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies'];
for (const { name, pkg } of pkgs) {
  for (const field of FIELDS) {
    for (const [dep, ver] of Object.entries(pkg[field] ?? {})) {
      if (!names.has(dep)) continue;
      if (ver !== exp) {
        fail(`${name} ${dep}`, diff(`"${ver}"`, `"${exp}"`));
      }
      else pass(`${name} ${dep}`);
    }
  }
}

// 4) lockfile：根版本 + 5 个 workspace 条目 + 包间依赖
const lock = readJson('package-lock.json');
const lkRoot = lock.packages['']?.version;
if (lock.version !== exp || lkRoot !== exp) {
  const at = 'package-lock.json';
  fail(at, `lock=${lock.version} root=${lkRoot} != ${exp}`);
} else pass('package-lock.json');
for (const { dir } of all) {
  const e = lock.packages[dir];
  if (!e) { fail(`lock ${dir}`, '缺少条目'); continue; }
  if (e.version !== exp) fail(`lock ${dir}`, diff(e.version, exp));
  else pass(`lock ${dir}`);
  for (const [dep, ver] of Object.entries(e.dependencies ?? {})) {
    if (!names.has(dep)) continue;
    const at = `lock ${dir} deps.${dep}`;
    if (ver !== exp) fail(at, diff(`"${ver}"`, `"${exp}"`));
    else pass(at);
  }
}

// 5) 连接器市场展示版本
const meta = readJson('connector/connector-meta.json');
if (meta.version !== exp) {
  fail('connector/connector-meta.json', diff(meta.version, exp));
}
else pass('connector/connector-meta.json');

// 6) 连接器启动参数里锁定的包版本
const mcp = readJson('connector/mcp.json');
const servers = Object.values(mcp.mcpServers ?? {});
const args = servers.flatMap((s) => s.args ?? []);
const pinned = args
  .map((a) => /^@hongxian\/mcp@(.+)$/.exec(a)?.[1])
  .filter(Boolean);
if (pinned.length !== 1) {
  fail('connector/mcp.json', `args 里没有唯一的 @hongxian/mcp@<版本>`);
} else if (pinned[0] !== exp) {
  const at = 'connector/mcp.json';
  fail(at, diff(`@hongxian/mcp@${pinned[0]}`, `@${exp}`));
} else pass('connector/mcp.json');

if (json) {
  const out = { expected: exp, ok: ok.length, bad };
  console.log(JSON.stringify(out, null, 2));
} else if (bad.length === 0) {
  console.log(`✓ 版本一致：${exp}（${ok.length} 处锚点全部对齐）`);
} else {
  console.error(`✗ 版本漂移 ${bad.length} 处（基准 ${exp}）：`);
  for (const b of bad) console.error(`  - ${b}`);
}
process.exit(bad.length ? 1 : 0);
```

### D：release.yml 的 tag 校验

工作流里那一步只拿 tag 去掉 `v` 后与 `packages/schema/package.json` 的版本比较。S4 里 schema 仍是 0.1.2、tag 目标是 0.1.3，它报错；可 S1、S2、S3、S5 里 schema 都是 0.1.3，tag 校验顺利通过，锁文件和连接器的漂移被完整放过。6 个漂移场景只抓到 1 个。

## 接入与边界

仓库根 `package.json` 已加一条 `"check:version": "node scripts/check-version.mjs"`，跑 `npm run check:version` 与直接执行脚本结果一致；`--json` 输出 `expected`、`ok`、`bad` 三个字段，退出码保持 0 或 1，方便接 CI 或提审前检查。

升级脚本自己在末尾打印了 7 步收尾：先 `npm install --package-lock-only`，再 `npm run build && npm run verify`、`npm run pack:check`、`npm run release:dry`，然后提交、打 tag 推送，由 tag 触发发布工作流。它提到了 lockfile，却没提 connector 目录；把 `npm run check:version` 插在刷新 lock 之后、打包之前，就能在 `release:dry` 之前把漏掉的两处拦下来。另外要注意退出码：第三篇实测过管道会把失败退出码换成末尾命令的 0，所以别写成 `npm run check:version | tail`，直接看退出码或让 CI 取 `$?`。

三条边界先说清，免得误用：

1. 新加发布包时必须同时改 `scripts/packages.mjs`，脚本的清单来自 `PACKAGES` 与 `NOT_YET`，清单外的目录不检查。
2. 文档不在扫描范围。README、spec、连接器说明里的版本说明要人工决定是否更新；已发布笔记保持原样。
3. 它只做静态一致性，不验证 npm 上是否真的存在对应版本，也不替代 `pack:check` 与 `verify`。

还有一个没测的点如实说明：这次没有验证锁文件落后时 `npm ci` 会不会直接报错，只验证了 `npm install --package-lock-only` 能把漂移从 14 处降到 2 处。读者若要把它当硬闸，建议让 CI 同时跑 `npm ci` 与本脚本，二者各自负责一类问题。

这次最意外的发现不是脚本本身，而是两个「看起来没问题」的信号：`--version` 和 `publish-all --dry-run` 在连接器与锁文件还停在旧版本时都能给出绿色结果。版本号一致性必须单独当一道闸来查，不能指望发布链路顺手兜住。

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 1　26 处版本锚点里，bump 脚本只覆盖 12 处</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">基准 0.1.2 → 0.1.3 的沙箱实测；bump 之后仍有 14 处锚点停在旧值</text>
  <rect x="24" y="68" width="200" height="112" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="38" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">包清单 · 12 处</text>
  <text x="38" y="110" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">5 个包 version</text>
  <text x="38" y="128" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">根 package.json version</text>
  <text x="38" y="146" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">6 条包间精确依赖</text>
  <text x="38" y="168" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#A60F26">✓ bump 全部改写</text>
  <rect x="240" y="68" width="200" height="112" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="254" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">锁文件 · 12 处</text>
  <text x="254" y="110" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">根 version 1 处</text>
  <text x="254" y="128" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">5 个 workspace 条目</text>
  <text x="254" y="146" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">6 条包间依赖</text>
  <text x="254" y="168" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#F08200">✗ bump 不改，需刷新 lock</text>
  <rect x="456" y="68" width="200" height="112" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="470" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12.5" font-weight="700" fill="#1F2937">连接器 · 2 处</text>
  <text x="470" y="110" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">connector-meta version</text>
  <text x="470" y="128" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">mcp.json 启动参数</text>
  <text x="470" y="146" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">@hongxian/mcp@版本</text>
  <text x="470" y="168" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#F08200">✗ bump 不改，需手改</text>
  <text x="24" y="206" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" fill="#6B7280">bump 执行后的 26 处锚点分布：</text>
  <rect x="24" y="216" width="302" height="28" rx="3" fill="#1F2937"/>
  <text x="38" y="234" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#FDFBF7">已对齐 12 处 · 0.1.3</text>
  <rect x="330" y="216" width="326" height="28" rx="3" fill="#C8102E"/>
  <text x="344" y="234" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#FDFBF7">漂移 14 处 · 仍停在 0.1.2（锁 12 + 连接器 2）</text>
  <text x="24" y="274" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">node scripts/check-version.mjs → ✗ 版本漂移 14 处，exit 1</text>
</svg>
:::

:::raw
<svg viewBox="0 0 680 326" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 2　4 种检查法 × 7 个场景的判定结果</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">通过＝放行，报错＝拦截；S1 至 S6 均为单点漂移，只有 S0 是已全量同步的基线</text>
  <text x="200" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S0</text>
  <text x="264" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S1</text>
  <text x="328" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S2</text>
  <text x="392" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S3</text>
  <text x="456" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S4</text>
  <text x="520" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S5</text>
  <text x="584" y="76" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6B7280">S6</text>
  <text x="24" y="108" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">A　README 验证命令</text>
  <rect x="168" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="200" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="232" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="264" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="296" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="328" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="360" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="392" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="424" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="456" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="488" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="520" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="552" y="88" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="584" y="106" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <text x="24" y="144" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">B　全局 grep 旧号</text>
  <rect x="168" y="124" width="64" height="28" rx="3" fill="#F08200"/>
  <text x="200" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">误报</text>
  <rect x="232" y="124" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="264" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="296" y="124" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="328" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="360" y="124" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="392" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="424" y="124" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="456" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="488" y="124" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="520" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="552" y="124" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="584" y="142" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <text x="24" y="180" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">C　check-version.mjs</text>
  <rect x="168" y="160" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="200" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="232" y="160" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="264" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="296" y="160" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="328" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="360" y="160" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="392" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="424" y="160" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="456" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="488" y="160" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="520" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="552" y="160" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="584" y="178" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <text x="24" y="216" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#1F2937">D　tag 比 schema</text>
  <rect x="168" y="196" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="200" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="232" y="196" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="264" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="296" y="196" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="328" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="360" y="196" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="392" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="424" y="196" width="64" height="28" rx="3" fill="#C8102E"/>
  <text x="456" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" font-weight="700" fill="#FDFBF7">报错</text>
  <rect x="488" y="196" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="520" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="552" y="196" width="64" height="28" rx="3" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="584" y="214" text-anchor="middle" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11" fill="#6B7280">通过</text>
  <rect x="24" y="242" width="10" height="10" rx="2" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="40" y="251" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">通过</text>
  <rect x="90" y="242" width="10" height="10" rx="2" fill="#C8102E"/>
  <text x="106" y="251" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">报错</text>
  <rect x="156" y="242" width="10" height="10" rx="2" fill="#F08200"/>
  <text x="172" y="251" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">误报（基线不该报警）</text>
  <text x="24" y="276" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">S0 基线（全量同步 0.1.3）　S1 只改 connector-meta　S2 只改 mcp.json　S3 忘更新 lockfile</text>
  <text x="24" y="296" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#6B7280">S4 只把 mcp 包改成 0.1.3　S5 包间依赖写成 ^0.1.3　S6 文档仍是旧号</text>
</svg>
:::

:::raw
<svg viewBox="0 0 680 300" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;margin:20px 0;border:1px solid #E7E1D6;border-radius:4px;background:#fff">
  <text x="24" y="30" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="14" font-weight="700" fill="#1F2937">图 3　check-version.mjs 的 6 道判定与 26 处锚点</text>
  <text x="24" y="50" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" fill="#6B7280">任一道不一致即 exit 1，输出具体文件与期望值；文档不在检查范围</text>
  <rect x="24" y="68" width="200" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="38" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">① 五个包同版本 · 5 处</text>
  <text x="38" y="109" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">schema / crypto / core /</text>
  <text x="38" y="124" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">mcp / server</text>
  <text x="38" y="142" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#1F2937">基准取 packages/schema</text>
  <rect x="240" y="68" width="200" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="254" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">② 根 package.json · 1 处</text>
  <text x="254" y="109" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">rootPkg.version</text>
  <text x="254" y="142" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#1F2937">必须跟随包版本</text>
  <rect x="456" y="68" width="200" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="470" y="90" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">③ 包间精确依赖 · 6 处</text>
  <text x="470" y="109" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">core 2 · mcp 3 · server 1</text>
  <text x="470" y="142" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#1F2937">带 ^ 或 ~ 也算漂移</text>
  <rect x="24" y="166" width="200" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="38" y="188" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">④ 锁文件 · 12 处</text>
  <text x="38" y="207" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">root 1 + entries 5</text>
  <text x="38" y="222" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">+ deps 6 = 12</text>
  <text x="38" y="240" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#1F2937">与 package.json 对齐</text>
  <rect x="240" y="166" width="200" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="254" y="188" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">⑤ 连接器市场 · 1 处</text>
  <text x="254" y="207" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">connector-meta.json</text>
  <text x="254" y="240" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#1F2937">市场展示的 version</text>
  <rect x="456" y="166" width="200" height="86" rx="4" fill="#FDFBF7" stroke="#E7E1D6"/>
  <text x="470" y="188" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="12" font-weight="700" fill="#C8102E">⑥ 连接器启动参数 · 1 处</text>
  <text x="470" y="207" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#6B7280">@hongxian/mcp@版本</text>
  <text x="470" y="240" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.5" fill="#1F2937">实际拉起的包版本</text>
  <text x="340" y="280" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#6B7280">npm run check:version → ✓ exit 0 ／ ✗ 漂移清单 exit 1</text>
</svg>
:::
