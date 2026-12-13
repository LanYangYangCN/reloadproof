#!/usr/bin/env node
/**
 * README 命令对账。
 *
 * 约定：
 *   ```bash  后面紧跟一个 ```text 块 —— 这个块里的命令会被真跑，
 *            stdout 必须与 text 块**逐字节**相同（末尾换行不算）。
 *            文档里的示例只能是这样长出来的，不能手抄。
 *   ```sh    只是示意（例如安装、需要网络的命令），永不执行。
 *
 * 写法要求：命令一律以 `$ ` 开头，一行一条。要展示退出码就自己 `echo "exit=$?"`，
 * 要展示 stderr 就自己 `2>&1` —— 文档里看不见的输出等于没写。
 *
 * 用法：
 *   node scripts/check-readme-commands.mjs           只检查，不一致就退 1
 *   node scripts/check-readme-commands.mjs --fill    把 text 块改写成实测输出
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const README = join(ROOT, 'README.md');
const FILL = process.argv.includes('--fill');

const BLOCK = /^```(\w*)[ \t]*\n([\s\S]*?)^```[ \t]*$/gm;

function parseBlocks(text) {
  const out = [];
  BLOCK.lastIndex = 0;
  let m;
  while ((m = BLOCK.exec(text)) !== null) {
    out.push({
      lang: m[1],
      body: m[2],
      start: m.index,
      bodyStart: m.index + m[0].indexOf('\n') + 1,
      bodyEnd: m.index + m[0].length - 3, // 去掉收尾的 ```
    });
  }
  return out;
}

/** 把 `$ cmd` 这种抄写形式还原成可执行的脚本。 */
function toScript(body) {
  return body
    .split('\n')
    .map((l) => l.replace(/^\$ /, ''))
    .join('\n')
    .trim();
}

function runScript(script) {
  const r = spawnSync('/bin/sh', ['-c', script], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  if (r.error) throw r.error;
  return { out: r.stdout, err: r.stderr, code: r.status };
}

const blocks = parseBlocks(readFileSync(README, 'utf8'));
const pairs = [];
for (let i = 0; i < blocks.length; i += 1) {
  if (blocks[i].lang !== 'bash') continue;
  const next = blocks[i + 1];
  if (!next || next.lang !== 'text') {
    console.error(`README 第 ${i + 1} 个代码块是 bash，但后面没有紧跟 text 块 —— 无法对账。`);
    process.exit(1);
  }
  pairs.push({ cmd: blocks[i], want: next });
}

if (pairs.length === 0) {
  console.error('README 里一个可对账的命令块都没有 —— 这道门没在检查任何东西。');
  process.exit(1);
}

let failed = 0;
const rewrites = [];

pairs.forEach((p, i) => {
  const script = toScript(p.cmd.body);
  if (script === '') {
    console.error(`第 ${i + 1} 对：命令块是空的。`);
    failed += 1;
    return;
  }
  const r = runScript(script);
  const got = r.out.replace(/\s+$/, '');
  const want = p.want.body.replace(/\s+$/, '');

  if (r.err !== '' && !script.includes('2>&1')) {
    failed += 1;
    console.error(`第 ${i + 1} 对：命令往 stderr 写了东西，但 README 里没接住：`);
    console.error(`  $ ${script.split('\n')[0]}`);
    console.error(`  ${r.err.split('\n')[0]}`);
    return;
  }

  if (FILL) {
    rewrites.push({ ...p.want, next: `${got}\n` });
    return;
  }

  if (got !== want) {
    failed += 1;
    console.error(`第 ${i + 1} 对不一致：$ ${script.split('\n')[0]}`);
    const a = want.split('\n');
    const b = got.split('\n');
    for (let k = 0; k < Math.max(a.length, b.length); k += 1) {
      if (a[k] !== b[k]) {
        console.error(`  第 ${k + 1} 行`);
        console.error(`    文档：${JSON.stringify(a[k] ?? '<缺失>')}`);
        console.error(`    实测：${JSON.stringify(b[k] ?? '<缺失>')}`);
        break;
      }
    }
  }
});

if (FILL) {
  // 从后往前替换，前面的偏移量才不会被后面的长度变化搞乱。
  let text = readFileSync(README, 'utf8');
  for (const r of rewrites.sort((a, b) => b.bodyStart - a.bodyStart)) {
    text = text.slice(0, r.bodyStart) + r.next + text.slice(r.bodyEnd);
  }
  writeFileSync(README, text);
  console.log(`已用实测输出改写 ${rewrites.length} 个 text 块。`);
  process.exit(0);
}

if (failed > 0) {
  console.error(`\n${failed} / ${pairs.length} 对不一致。`);
  process.exit(1);
}
console.log(`README 命令对账通过：${pairs.length} 对命令与输出逐字节一致。`);
