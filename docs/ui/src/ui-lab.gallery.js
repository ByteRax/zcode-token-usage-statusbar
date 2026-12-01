/* UI Lab 画廊渲染（在画廊 iframe 里、生产分片之后执行）：把 ZU_TOKENS / ZU_ICONS / 原语 / 格式化纯函数的当前值原样列出。
 * 不含任何界面实现——色块、字号、图标都取自生产注册表；本文件由 scripts/ui_lab_build.py 内联进 docs/ui/ui-lab.html。 */
window.ZU_LAB_GALLERY = function () {
  var root = document.getElementById('root');
  var k, h = '';
  root.className = ZU_UI_ROOTS[0].replace(/^\./, '');   /* 生产 Token 样式表只定义在插件自有根上：用真实注入函数、真实根类（清单里带选择符点号） */
  zuUiEnsureStyle(document);
  function safe(fn) { try { return String(fn()); } catch (e) { return '×' + (e && e.name); } }
  h += '<h3>颜色 Token（' + Object.keys(ZU_TOKENS.color).length + ' 项；声明只透传宿主变量，回退色只在读不到宿主变量时出现）</h3><table>' +
    '<tr><th>Token</th><th>宿主变量</th><th>参考回退</th><th>当前取值</th></tr>';
  for (k in ZU_TOKENS.color) {
    v = ZU_TOKENS.color[k];
    h += '<tr><td>--zu-ui-' + k + '</td><td>' + (v.host || '（无）') + '</td><td>' + v.fallback + '</td><td><span class="sw" style="background:var(--zu-ui-' + k + ')"></span></td></tr>';
  }
  h += '</table><h3>字号 / 间距 / 圆角 / 阴影 / 时长</h3><table><tr><th>Token</th><th>声明</th><th>预览</th></tr>';
  for (k in ZU_TOKENS.fs) h += '<tr><td>--zu-ui-' + k + '</td><td>' + ZU_TOKENS.fs[k] + '</td><td style="font-size:var(--zu-ui-' + k + ')">速度 123.4 t/s Speed</td></tr>';
  for (k in ZU_TOKENS.sp) h += '<tr><td>--zu-ui-' + k + '</td><td>' + ZU_TOKENS.sp[k] + '</td><td><span class="bar" style="width:var(--zu-ui-' + k + ')"></span></td></tr>';
  for (k in ZU_TOKENS.r) h += '<tr><td>--zu-ui-' + k + '</td><td>' + ZU_TOKENS.r[k] + '</td><td><span class="box" style="border-radius:var(--zu-ui-' + k + ')"></span></td></tr>';
  for (k in ZU_TOKENS.sh) h += '<tr><td>--zu-ui-' + k + '</td><td>' + ZU_TOKENS.sh[k] + '</td><td><span class="box" style="box-shadow:var(--zu-ui-' + k + ')"></span></td></tr>';
  for (k in ZU_TOKENS.dur) h += '<tr><td>--zu-ui-' + k + '</td><td>' + ZU_TOKENS.dur[k] + '</td><td></td></tr>';
  h += '</table><h3>层级：zuZ(level) 的精确取值</h3><table><tr><th>级</th><th>zuZ</th><th>声明</th></tr>';
  for (k in ZU_TOKENS.z) h += '<tr><td>' + k + '</td><td>' + zuZ(k) + '</td><td>' + ZU_TOKENS.z[k] + '</td></tr>';
  h += '</table><h3>图标注册表 ZU_ICONS（' + Object.keys(ZU_ICONS).length + ' 个，经 zuIcon 渲染；未登记名回退 dot）</h3><div class="ico-grid">';
  for (k in ZU_ICONS) h += '<div class="ico-cell">' + zuIcon(k, 16, 'lab-ico') + '<span>' + k + '</span></div>';
  h += '<div class="ico-cell">' + zuIcon('not-registered', 16, 'lab-ico') + '<span>（未登记）</span></div></div>';
  h += '<h3>尺寸阶梯 12 / 14 / 16 / 20</h3><div>' + [12, 14, 16, 20].map(function (s) { return zuIcon('settings', s, 'lab-ico'); }).join('') + '</div>';
  h += '<h3>行式 tooltip 原语 zuRtRow + zuRtCss（dense 变体）</h3><style>' + zuRtCss('.lab-rt', true) + '</style><div class="lab-rt">' +
    zuRtRow('本轮', '12,345') + zuRtRow('今日', '123.4万') + zuRtRow('长值', '1,234,567,890 tokens') + '</div>';
  h += '<h3>额度分段原语 zuQuotaSegHtml(label, pct, bandCls)</h3><div>' + zuQuotaSegHtml('5h', 62, 'zu-band-ok') + zuQuotaSegHtml('周', 31, 'zu-band-warn') +
    zuQuotaSegHtml('月', 7, 'zu-band-low') + '</div><p class="tiny">分段配色类由浮层样式表提供，这里只有结构。</p>';
  h += '<h3>格式化纯函数（含长值与异常输入）</h3><table><tr><th>输入</th><th>zuNumScale</th><th>zuNumScaleRounded(zh)</th><th>zuNumTrim2</th><th>zuPctOf(n, 1e9)</th></tr>';
  [0, 0.5, 999, 1000, 12345, 1234567, 12345678, 123456789, 1.5e9, 98765432100, -5, NaN].forEach(function (n) {
    h += '<tr><td>' + String(n) + '</td><td>' + safe(function () { return zuNumScale(n); }) + '</td><td>' + safe(function () { return zuNumScaleRounded(n, true); }) + '</td><td>' +
      safe(function () { return zuNumTrim2(n); }) + '</td><td>' + safe(function () { return zuPctOf(n, 1e9); }) + '</td></tr>';
  });
  h += '</table><h3>转义 zuEsc</h3><div>' + zuEsc('<img src=x onerror=alert(1)> & "q"') + '</div>';
  h += '<h3>金额 zuMoney(usd, rate, opts)</h3><table><tr><th>usd</th><th>rate</th><th>输出</th></tr>';
  [[0, 7.1], [0.004, 7.1], [12.3456, 7.1], [null, 7.1], [3.5, null]].forEach(function (p) {
    h += '<tr><td>' + String(p[0]) + '</td><td>' + String(p[1]) + '</td><td>' + safe(function () { return zuMoney(p[0], p[1]); }) + '</td></tr>';
  });
  h += '</table><h3>时间戳守卫 zuStampValid(ms)</h3><table><tr><th>ms</th><th>结果</th></tr>';
  [0, 1796092800000, -1, NaN, 1e17].forEach(function (ms) { h += '<tr><td>' + String(ms) + '</td><td>' + safe(function () { return zuStampValid(ms); }) + '</td></tr>'; });
  root.innerHTML = h + '</table>';
};
