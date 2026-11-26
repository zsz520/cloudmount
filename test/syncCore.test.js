// 文件夹同步纯逻辑的单元测试：node test/syncCore.test.js（或 npm test）
'use strict';
const core = require('../src/main/syncCore');
const assert = require('assert');
const M = (o) => new Map(Object.entries(o));
const f = (s, m, h) => (h ? { s, m, h } : { s, m });
const by = (r) => Object.fromEntries(r.items.map(i => [i.p, i.st + ':' + i.act]));
let r = core.plan({ L: M({ 'a.txt': f(1, 1000), 'same.txt': f(5, 5000), 'diff.txt': f(3, 1000), 'dir': { d: 1 } }), R: M({ 'b.txt': f(2, 2000), 'same.txt': f(5, 5500), 'diff.txt': f(4, 9000) }), B: {} });
assert.deepStrictEqual(by(r), { 'a.txt': 'newL:toR', 'b.txt': 'newR:toL', dir: 'newL:mkR', 'diff.txt': 'conflict:skip', 'same.txt': 'equal:base' });
const B = { 'a.txt': { l: f(1, 1000), r: f(1, 7777) }, 'b.txt': { l: f(2, 2000), r: f(2, 2000) }, 'c.txt': { l: f(1, 1), r: f(1, 1) }, 'd.txt': { l: f(1, 1), r: f(1, 1) }, 'e.txt': { l: f(1, 1), r: f(1, 1) }, 'g.txt': { l: f(1, 1), r: f(1, 1) }, 'old': { d: 1 }, 'x.tmp': { l: f(1, 1), r: f(1, 1) } };
r = core.plan({ L: M({ 'a.txt': f(1, 1000), 'b.txt': f(2, 2000), 'c.txt': f(9, 50000), 'e.txt': f(2, 9999), 'old': { d: 1 } }),
  R: M({ 'a.txt': f(1, 7777), 'b.txt': f(3, 3000), 'c.txt': f(1, 1), 'd.txt': f(1, 1), 'e.txt': f(3, 8888) }), B, filter: core.compileFilters(core.DEFAULT_EXCLUDES) });
assert.deepStrictEqual(by(r), { 'a.txt': 'same:none', 'b.txt': 'modR:toL', 'c.txt': 'modL:toR', 'd.txt': 'goneL:delR', 'e.txt': 'conflict:skip', 'g.txt': 'gone:forget', old: 'goneR:rmL' });
r = core.plan({ L: M({ 'e.txt': f(2, 9999) }), R: M({ 'e.txt': f(3, 8888) }), B, conflict: 'newer' }); assert.strictEqual(r.items.find(i => i.p === 'e.txt').act, 'toR');
r = core.plan({ L: M({ 'e.txt': f(2, 9999) }), R: M({ 'e.txt': f(3, 8888) }), B, conflict: 'keepBoth' }); assert.strictEqual(r.items.find(i => i.p === 'e.txt').act, 'keepBoth');
r = core.plan({ L: M({ 'c.txt': f(9, 50000) }), R: M({}), B: { 'c.txt': B['c.txt'] }, conflict: 'keepBoth' }); assert.strictEqual(by(r)['c.txt'], 'conflict:toR');
r = core.plan({ L: M({ 'a': f(1, 1), 'b': f(2, 2) }), R: M({ 'b': f(3, 3), 'c': f(1, 1) }), B: {}, mode: 'mirror-r' }); assert.deepStrictEqual(by(r), { a: 'newL:toR', b: 'diff:toR', c: 'newR:delR' });
r = core.plan({ L: M({ 'a': f(1, 1) }), R: M({ 'c': f(1, 1) }), B: {}, mode: 'update-r' }); assert.deepStrictEqual(by(r), { a: 'newL:toR', c: 'newR:keep' });
r = core.plan({ L: M({ 'a': f(1, 1) }), R: M({ 'c': f(1, 1) }), B: {}, mode: 'mirror-l' }); assert.deepStrictEqual(by(r), { a: 'newL:delL', c: 'newR:toL' });
r = core.plan({ L: M({ 'A.txt': f(1, 1) }), R: M({ 'a.txt': f(1, 1) }), B: {} }); assert.ok(r.items.every(i => i.st === 'case' && i.act === 'skip'));
r = core.plan({ L: M({ 'a': f(1, 100) }), R: M({ 'a': f(1, 999999) }), B: { a: { l: f(1, 100), r: f(1, 999999) } }, winR: Infinity, crossWin: Infinity }); assert.strictEqual(by(r).a, 'same:none');
const flt = core.compileFilters('*.tmp\nnode_modules/\n/build/\ndocs/**/*.bak\n~$*');
assert.ok(flt('x/y.tmp')); assert.ok(flt('a/node_modules/z.js')); assert.ok(flt('node_modules', true)); assert.ok(!flt('node_modules', false));
assert.ok(flt('build/out.exe')); assert.ok(!flt('src/build/out.exe')); assert.ok(flt('docs/a/b/c.bak')); assert.ok(flt('docs/c.bak'));
assert.ok(flt('~$报告.docx')); assert.ok(flt('.cloudmount/versions/x')); assert.ok(flt('.cloudmount', true)); assert.ok(flt('a/file.1a2b3c4d.partial')); assert.ok(!flt('a/b.txt'));
r = core.plan({ L: M({}), R: M({ 'x.tmp': f(1, 1) }), B: { 'x.tmp': B['x.tmp'] }, filter: flt }); assert.strictEqual(r.items.length, 0);
const many = {}; const Lm = new Map(); for (let i = 0; i < 20; i++) { many['f' + i] = { l: f(1, 1), r: f(1, 1) }; if (i < 5) Lm.set('f' + i, f(1, 1)); }
r = core.plan({ L: Lm, R: M(Object.fromEntries(Object.keys(many).map(k => [k, f(1, 1)]))), B: many });
const g = core.deleteGuard(r.items, 20, 50); assert.ok(g && g.delR === 15); assert.strictEqual(core.deleteGuard(r.items, 20, 80), null);
r = core.plan({ L: M({}), R: M({ a: f(1,1), b: f(1,1), c: f(1,1) }), B: { a: many.f1, b: many.f1, c: many.f1 } }); assert.ok(core.deleteGuard(r.items, 3, 50));
const A = 'a\nb\nc\nd\ne\nf'.split('\n'), Bb = 'a\nB\nc\nx\ny\ne\nf\ng'.split('\n');
const rows = core.toRows(core.diffLines(A, Bb)); console.log(JSON.stringify(rows));
assert.deepStrictEqual(rows.filter(x => x[1] >= 0).map(x => A[x[1]]), A); assert.deepStrictEqual(rows.filter(x => x[2] >= 0).map(x => Bb[x[2]]), Bb);
for (let t = 0; t < 500; t++) {
  const rnd = () => Array.from({ length: Math.floor(Math.random() * 40) }, () => 'abcde'[Math.floor(Math.random() * 5)]);
  const x = rnd(), y = rnd(); const ops = core.diffLines(x, y);
  assert.deepStrictEqual(ops.filter(o => o[1] >= 0).map(o => x[o[1]]), x); assert.deepStrictEqual(ops.filter(o => o[2] >= 0).map(o => y[o[2]]), y);
  for (const o of ops) if (o[0] === '=') assert.strictEqual(x[o[1]], y[o[2]]);
  const dp = Array(y.length + 1).fill(0); for (let i = 1; i <= x.length; i++) { let prev = 0; for (let j = 1; j <= y.length; j++) { const tmp = dp[j]; dp[j] = x[i-1] === y[j-1] ? prev + 1 : Math.max(dp[j], dp[j-1]); prev = tmp; } }
  assert.strictEqual(ops.filter(o => o[0] !== '=').length, x.length + y.length - 2 * dp[y.length]);
}
assert.ok(core.toRows(core.diffLines(['a  b', ' c'], ['a b', 'c'], { ignoreWs: true })).every(r => r[0] === 0));
const big = Array.from({ length: 100000 }, (_, i) => 'line ' + i); const big2 = big.slice(); big2[500] = 'changed'; big2.splice(70000, 0, 'ins1', 'ins2');
let t0 = Date.now(); const bo = core.diffLines(big, big2); console.log('100k lines diff ms', Date.now() - t0, 'edits', bo.filter(o => o[0] !== '=').length);
const rev = Array.from({ length: 5000 }, (_, i) => 'x' + i); t0 = Date.now(); console.log('too many ->', core.diffLines(rev, rev.slice().reverse()), Date.now() - t0, 'ms');
console.log(core.decodeText(Buffer.from('中文 abc')).enc, JSON.stringify(core.decodeText(Buffer.from([0xD6, 0xD0, 0xCE, 0xC4]))), core.decodeText(Buffer.from([1, 0, 2])));
console.log(core.conflictName('a/b/报告.docx', '远程', Date.now()), core.parseStamp(core.stamp(1764076200000)) === 1764076200000);
console.log(core.parseTime('2026-11-25T21:08:00.123456789+08:00'), core.normLocal('d:/work//a/'), core.validateJob(core.sanitizeJob({ name: 'x', localPath: 'D:\\a', target: { type: 'local', localPath: 'D:\\a\\b' } })));
console.log('ALL OK');
