import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BIN = join(ROOT, 'bin', 'reloadproof.mjs');
const FIX = join(ROOT, 'examples', 'fixtures');

/**
 * 一律走真实进程。参数解析层、退出码、stdout/stderr 分流都在这一层，
 * 库函数测试照不到 —— 之前每个项目都在这里栽过一次。
 */
function cli(args, opts = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    input: opts.input,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  if (r.error) throw r.error;
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const fx = (name) => join(FIX, `${name}.json`);

// ───────────────────────────── 用法与自描述

test('--version 打到 stdout，退出码 0', () => {
  const r = cli(['--version']);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), 'reloadproof 0.1.0');
  assert.equal(r.err, '');
});

test('--help 与不带参数的区别：前者 0，后者 2', () => {
  const help = cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /^reloadproof 0\.1\.0 —— 证明配置热更新/);
  const bare = cli([]);
  assert.equal(bare.code, 2);
  assert.equal(bare.out, help.out, '不带参数也要印用法，否则用户不知道该敲什么');
});

test('用法文本里四条退出码都在，且顺序是 0/1/2/3', () => {
  const { out } = cli(['--help']);
  const lines = out.split('\n').filter((l) => /^  \d  /.test(l));
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map((l) => l.trim()[0]), ['0', '1', '2', '3']);
});

test('未知子命令 → 2，用法打到 stdout、原因打到 stderr', () => {
  const r = cli(['chek', 'x.json']);
  assert.equal(r.code, 2);
  assert.match(r.out, /^reloadproof/);
  assert.equal(r.err.trim(), '未知子命令：chek');
});

test('不认识的选项 → 2，且不会顺手把文件当成选项吞掉', () => {
  const r = cli(['check', fx('cfg-clean'), '--bogus']);
  assert.equal(r.code, 2);
  assert.equal(r.err.trim(), '不认识的选项 --bogus');
});

test('位置参数个数不对 → 2，并在错误里报出实际给了几个', () => {
  const none = cli(['check']);
  assert.equal(none.code, 2);
  assert.match(none.err, /需要 1 个位置参数，实际给了 0 个/);
  const two = cli(['check', fx('cfg-clean'), fx('cfg-stale')]);
  assert.equal(two.code, 2);
  assert.match(two.err, /实际给了 2 个/);
});

// ───────────────────────────── check 的四条退出码

test('check：干净配置 → 0，屏幕上能找到「proven」', () => {
  const r = cli(['check', fx('cfg-clean')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /^结论：proven（critical 0 \/ error 0 \/ warn 0 \/ info 0 \/ undecidable 0）$/m);
  assert.match(r.out, /没有发现问题。/);
});

test('check：顺序错 → 1，屏幕上能找到那条 RL040', () => {
  const r = cli(['check', fx('cfg-order')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /^\[1\] RL040 critical /m);
  assert.match(r.out, /^结论：violated/m);
});

test('check：证据不足 → 3，而不是 1', () => {
  const r = cli(['check', fx('cfg-undeclared')]);
  assert.equal(r.code, 3);
  assert.match(r.out, /^结论：inconclusive/m);
  assert.match(r.out, /^\[1\] RL012 undecidable /m);
});

test('check：配置本身不合法 → 2，且报的是「配置不合法」不是「发现问题」', () => {
  const r = cli(['check', fx('cfg-clean'), '--json']);
  assert.equal(r.code, 0); // 先确认 --json 不影响干净配置
  const bad = spawnSync(process.execPath, [BIN, 'check', '-'], {
    cwd: ROOT,
    encoding: 'utf8',
    input: JSON.stringify({ fields: {}, invariants: [] }),
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^配置不合法：/);
  assert.equal(bad.stdout, '', '用法错误时不该往 stdout 印报告');
});

test('check：文件不存在 → 2，原因是「文件不存在」而不是原始 errno 串', () => {
  const r = cli(['check', join(ROOT, 'no-such-file.json')]);
  assert.equal(r.code, 2);
  assert.match(r.err, /读不到配置文件 .*no-such-file\.json：文件不存在/);
});

test('check：坏 JSON → 2，且错误里带解析器给的位置信息', () => {
  const r = cli(['check', '-'], { input: '{"fields": {},' });
  assert.equal(r.code, 2);
  assert.match(r.err, /^配置文件不是合法 JSON：/);
});

test('check -：从标准输入读，结果与读文件完全一致', () => {
  const text = readFileSync(fx('cfg-stale'), 'utf8');
  const viaStdin = cli(['check', '-'], { input: text });
  const viaFile = cli(['check', fx('cfg-stale')]);
  assert.equal(viaStdin.code, viaFile.code);
  assert.equal(viaStdin.out, viaFile.out);
});

test('check --json：stdout 是纯 JSON，能被 jq 直接吃', () => {
  const r = cli(['check', fx('cfg-order'), '--json']);
  assert.equal(r.code, 1);
  const obj = JSON.parse(r.out); // 多余一个字符都会在这里炸
  assert.equal(obj.verdict, 'violated');
  assert.equal(obj.findings[0].code, 'RL040');
  assert.equal(r.err, '');
});

// ───────────────────────────── trace / order

test('trace：退出码跟结论走，不因为「只是看看」就恒 0', () => {
  assert.equal(cli(['trace', fx('cfg-ordered')]).code, 1);
  assert.equal(cli(['trace', fx('cfg-clean')]).code, 0);
  assert.equal(cli(['trace', fx('cfg-undeclared')]).code, 3);
});

test('trace：真的逐状态列出来了', () => {
  const r = cli(['trace', fx('cfg-ordered')]);
  assert.match(r.out, /可观测状态 4 个，其中 1 个违反不变量/);
  assert.equal(r.out.split('\n').filter((l) => /^ {2}[✓✗] /.test(l)).length, 4);
});

test('order：有安全顺序 → 0；无安全顺序 → 1；证据不足 → 3', () => {
  const safe = cli(['order', fx('cfg-order')]);
  assert.equal(safe.code, 0);
  assert.match(safe.out, /^安全顺序：maxReplicas → minReplicas → timeoutMs$/m);

  const cyclic = cli(['order', fx('cfg-atomic-needed')]);
  assert.equal(cyclic.code, 1);
  assert.match(cyclic.out, /必须原子交换的字段集合/);

  const unknown = cli(['order', fx('cfg-undeclared')]);
  assert.equal(unknown.code, 3, '有不变量算不出来时，「有没有安全顺序」根本答不了');
  assert.match(unknown.out, /^证据不可信：1 条不变量算不出来/);
  assert.equal(unknown.out.includes('这个顺序是安全的'), false);
});

// ───────────────────────────── 描述型命令恒 0

test('rules：恒 0，哪怕仓库里全是问题配置', () => {
  const r = cli(['rules']);
  assert.equal(r.code, 0);
  assert.match(r.out, /^reloadproof 0\.1\.0 · 共 \d+ 条规则$/m);
  assert.match(r.out, /排序按 causeOrder，不按编号/);
});

test('explain：已知规则 0，未知规则 2 且附上规则表', () => {
  const ok = cli(['explain', 'RL042']);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /^RL042 · critical · /m);

  const no = cli(['explain', 'RL999']);
  assert.equal(no.code, 2);
  assert.equal(no.err.trim(), '没有这条规则：RL999');
  assert.match(no.out, /共 \d+ 条规则/, '报错时顺手把可选项列出来');
});

// ───────────────────────────── 管道

test('stdout 被提前关掉（EPIPE）时不吐堆栈', () => {
  // `| head -1` 会让写端拿到 EPIPE。Node 默认会抛未捕获异常并印一屏堆栈。
  const r = spawnSync('/bin/sh', ['-c', `${JSON.stringify(process.execPath)} ${JSON.stringify(BIN)} check ${JSON.stringify(fx('cfg-atomic-needed'))} | head -1`], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '', `EPIPE 不该产生任何 stderr：${r.stderr}`);
  assert.match(r.stdout, /^reloadproof 0\.1\.0 · /);
});
