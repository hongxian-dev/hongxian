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
