'use strict';
// 限速规则 → rclone 带宽字符串（"上传:下载"，单位 KiB/s）
const toMin = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
const pair = (up, down) => (!up && !down ? 'off' : `${up ? up + 'k' : 'off'}:${down ? down + 'k' : 'off'}`);

function inWindow(bw, now = new Date()) {
  const cur = now.getHours() * 60 + now.getMinutes();
  const s = toMin(bw.start || '09:00'), e = toMin(bw.end || '18:00');
  const crossesMidnight = s > e;
  const inTime = crossesMidnight ? (cur >= s || cur < e) : (cur >= s && cur < e);
  // 跨零点的时段，零点之后算作前一天的时段
  let day = now.getDay();
  if (crossesMidnight && cur < e) day = (day + 6) % 7;
  return inTime && (bw.days || []).includes(day);
}

function effectiveRate(conn, now = new Date()) {
  const bw = conn.bw || {};
  if (bw.mode === 'always') return pair(bw.up, bw.down);
  if (bw.mode === 'schedule') return inWindow(bw, now) ? pair(bw.up, bw.down) : 'off';
  return 'off';
}

module.exports = { effectiveRate, inWindow };
