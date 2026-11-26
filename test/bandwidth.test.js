// 限速时段计算的单元测试：node test/bandwidth.test.js
'use strict';
const assert = require('assert');
const { effectiveRate, inWindow } = require('../src/main/bandwidth');

const at = (day, hh, mm = 0) => { const d = new Date(2026, 10, 22 + day, hh, mm); return d; };   // 2026-11-22 是星期日
assert.strictEqual(at(0, 12).getDay(), 0);

// 不限速 / 一直限速
assert.strictEqual(effectiveRate({ bw: { mode: 'off', up: 100, down: 200 } }), 'off');
assert.strictEqual(effectiveRate({ bw: { mode: 'always', up: 100, down: 0 } }), '100k:off');
assert.strictEqual(effectiveRate({ bw: { mode: 'always', up: 0, down: 2048 } }), 'off:2048k');
assert.strictEqual(effectiveRate({ bw: { mode: 'always', up: 0, down: 0 } }), 'off');
assert.strictEqual(effectiveRate({}), 'off');

// 工作日 09:00–18:00
const work = { mode: 'schedule', up: 512, down: 1024, start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] };
assert.strictEqual(effectiveRate({ bw: work }, at(1, 10)), '512k:1024k');   // 周一 10:00
assert.strictEqual(effectiveRate({ bw: work }, at(1, 8, 59)), 'off');
assert.strictEqual(effectiveRate({ bw: work }, at(1, 18)), 'off');           // 结束时间不包含
assert.strictEqual(effectiveRate({ bw: work }, at(6, 10)), 'off');           // 周六

// 跨零点 23:00–07:00，只在周五
const night = { mode: 'schedule', up: 100, down: 100, start: '23:00', end: '07:00', days: [5] };
assert.ok(inWindow(night, at(5, 23, 30)));      // 周五 23:30
assert.ok(inWindow(night, at(6, 6, 59)));       // 周六 06:59 仍属于周五的时段
assert.ok(!inWindow(night, at(6, 7)));
assert.ok(!inWindow(night, at(5, 6)));          // 周五早上属于周四的时段，周四不在生效日

console.log('bandwidth: ALL OK');
