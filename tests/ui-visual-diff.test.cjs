'use strict';
/* 视觉回归脚本的纯函数锁（scripts/ui_visual_accept.cjs：PNG 解码 / 编码 / 逐像素比对 / 分类）。
 * 零依赖实现最容易错在「扫描线滤波还原」与「阈值边界」：这里用逐种滤波类型手工构造的 PNG 和卡在阈值两侧的像素差守住。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { decodePng, encodePng, diffImages, classify, NOISE_MAX_DELTA, mapDiff, defaultChrome, CHROME_MAC } = require('../scripts/ui_visual_accept.cjs');
const path = require('node:path');

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  let crc = 0xFFFFFFFF;
  for (const b of body) { let c = (crc ^ b) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  const cb = Buffer.alloc(4); cb.writeUInt32BE((crc ^ 0xFFFFFFFF) >>> 0);
  return Buffer.concat([len, body, cb]);
}
/* 按给定滤波类型把真实像素编码成扫描线（编码端公式：filter = raw - predictor） */
function pngWithFilter(w, h, rgba, filter) {
  const bpp = 4, stride = w * bpp, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? rgba[y * stride + i - bpp] : 0, b = y ? rgba[(y - 1) * stride + i] : 0, c = (y && i >= bpp) ? rgba[(y - 1) * stride + i - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = a; else if (filter === 2) pred = b; else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      raw[y * (stride + 1) + 1 + i] = (rgba[y * stride + i] - pred) & 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function gradient(w, h) {
  const d = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { d[i * 4] = (i * 7) & 255; d[i * 4 + 1] = (i * 13 + 40) & 255; d[i * 4 + 2] = (i * 3 + 200) & 255; d[i * 4 + 3] = 255; }
  return { width: w, height: h, data: d };
}

/* 确定性「噪声」图：每个通道独立伪随机，保证 Paeth 的每个分支（含 pb > pc 的平局取舍）都有像素走到——
 * 渐变图上 pb 恒不超过 pc，平局分支永远走不到，预测器写错也测不出来（变异验证实证）。 */
function noisy(w, h, seed) {
  const d = Buffer.alloc(w * h * 4);
  let s = seed >>> 0;
  for (let i = 0; i < w * h * 4; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; d[i] = i % 4 === 3 ? 255 : s >>> 24; }
  return { width: w, height: h, data: d };
}

test('decodePng：None / Sub / Up / Average / Paeth 五种扫描线滤波都能还原出原像素', () => {
  for (const img of [gradient(7, 5), noisy(9, 7, 20261201), noisy(13, 3, 42)]) {
    for (let f = 0; f <= 4; f++) assert.deepEqual(decodePng(pngWithFilter(img.width, img.height, img.data, f)), img, 'filter ' + f + ' on ' + img.width + 'x' + img.height);
  }
  /* 平局分支确实被走到：存在像素满足 pb > pc 且 pa 不是最小——否则上面的断言对 Paeth 写错不敏感 */
  const img = noisy(9, 7, 20261201), bpp = 4, stride = 9 * bpp;
  let tie = 0;
  for (let y = 1; y < 7; y++) for (let i = bpp; i < stride; i++) {
    const a = img.data[y * stride + i - bpp], b = img.data[(y - 1) * stride + i], c = img.data[(y - 1) * stride + i - bpp];
    const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
    if (!(pa <= pb && pa <= pc) && pb > pc) tie++;
  }
  assert.ok(tie >= 5, 'Paeth 平局分支样本数 ' + tie + '（独立伪随机像素下期望约六分之一，远大于 0）');
});

test('encodePng → decodePng 往返；非空图像、带合法签名', () => {
  const img = gradient(9, 3), png = encodePng(img);
  assert.equal(png.readUInt32BE(0), 0x89504E47);
  assert.deepEqual(decodePng(png), img);
});

test('decodePng：不是 PNG、或用了不支持的位深 / 隔行时明确报错，不静默返回垃圾', () => {
  assert.throws(() => decodePng(Buffer.from('not a png at all')), /not a PNG/);
  const img = gradient(2, 2), png = encodePng(img);
  const interlaced = Buffer.from(png); interlaced[8 + 8 + 12] = 1;   // IHDR 的 interlace 字节
  assert.throws(() => decodePng(interlaced), /unsupported PNG/);
});

test('diffImages：像素数、最大通道差、≥8 的像素数与包围盒；尺寸不同直接判不匹配', () => {
  const a = gradient(8, 4), b = { width: 8, height: 4, data: Buffer.from(a.data) };
  b.data[0 * 4 + 0] = (b.data[0 * 4 + 0] + NOISE_MAX_DELTA) & 255;        // (0,0)：通道差恰为阈值
  b.data[(2 * 8 + 5) * 4 + 2] = b.data[(2 * 8 + 5) * 4 + 2] ^ 0x80;       // (5,2)：大差
  const d = diffImages(a, b);
  assert.equal(d.px, 2); assert.equal(d.max >= 128, true); assert.equal(d.ge8, 1);
  assert.deepEqual(d.bbox, [0, 0, 6, 3]);
  assert.deepEqual(diffImages(a, a).bbox, null);
  const m = diffImages(a, { width: 1, height: 1, data: Buffer.alloc(4) });
  assert.equal(m.sizeMismatch, true); assert.equal(m.amp, null);
});

test('classify：0 像素 EQUAL；最大通道差不超过阈值 NOISE；再大一级 DIFF；尺寸不同 DIFF', () => {
  const a = gradient(4, 4), b = { width: 4, height: 4, data: Buffer.from(a.data) };
  assert.equal(classify(diffImages(a, a)), 'EQUAL');
  b.data[2] = (b.data[2] + NOISE_MAX_DELTA) & 255;                          // 像素 (0,0) 的蓝通道 + 阈值
  assert.equal(classify(diffImages(a, b)), 'NOISE');
  const c = { width: 4, height: 4, data: Buffer.from(a.data) }; c.data[2] = (c.data[2] + NOISE_MAX_DELTA + 1) & 255;
  assert.equal(classify(diffImages(a, c)), 'DIFF');
  assert.equal(classify({ sizeMismatch: true }), 'DIFF'); assert.equal(classify(null), 'DIFF');
  assert.equal(NOISE_MAX_DELTA, 3, '阈值是写死的契约：改动须同步 docs/ui/DESIGN.md 与本测试');
});

test('mapDiff：两侧键的并集里取值不同的键（含只在一侧出现的键）', () => {
  assert.deepEqual(mapDiff({ a: [1], b: [1, 2] }, { a: [1], b: [1, 3], c: [0] }), ['b', 'c']);
  assert.deepEqual(mapDiff({}, {}), []);
});

test('defaultChrome：CHROME_PATH 原样采用；macOS 应用包 → Windows 的 Program Files → Program Files (x86) → LocalAppData 依次探测；都没有回落 macOS 应用包路径', () => {
  const pf = path.join('C:', 'PF'), pfx86 = path.join('C:', 'PF86'), local = path.join('C:', 'Local');
  const exe = (base) => path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe');
  const none = () => false, all = () => true;
  const winOnly = (extra) => (p) => p !== CHROME_MAC && (extra ? extra(p) : true);   // Windows 机器：没有 macOS 应用包
  const env = { PROGRAMFILES: pf, 'PROGRAMFILES(X86)': pfx86, LOCALAPPDATA: local };
  // 三处都有：系统级 64 位安装优先
  assert.equal(defaultChrome(env, winOnly()), exe(pf));
  // 只有用户级安装（没管理员权限装到 LocalAppData 的形态）
  assert.equal(defaultChrome(env, winOnly((p) => p === exe(local))), exe(local));
  // 只缺 64 位那处
  assert.equal(defaultChrome(env, winOnly((p) => p !== exe(pf))), exe(pfx86));
  // 探测顺序是契约：macOS 应用包排在 Windows 三处之前（两处并存的机器上取 macOS 应用包）
  assert.equal(defaultChrome(env, all), CHROME_MAC);
  // 都没有 / 环境变量缺席（macOS、Linux）：回落 macOS 应用包路径，由 main 报 NO_CHROME
  assert.equal(defaultChrome({ PROGRAMFILES: pf, LOCALAPPDATA: local }, none), CHROME_MAC);
  assert.equal(defaultChrome({}, winOnly()), CHROME_MAC, '非 Windows 没有 PROGRAMFILES 族变量时不乱指');
  // CHROME_PATH 显式指定时不探测、不替换：指错了照旧 NO_CHROME
  assert.equal(defaultChrome({ CHROME_PATH: '/custom/chrome', PROGRAMFILES: pf }, all), '/custom/chrome');
  assert.equal(defaultChrome({ CHROME_PATH: '/missing/chrome', PROGRAMFILES: pf }, (p) => p === exe(pf)), '/missing/chrome');
});
