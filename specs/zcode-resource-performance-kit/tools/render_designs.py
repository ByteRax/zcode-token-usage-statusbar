"""Reproduce the PNG design set from the offline HTML prototype (Chromium, not Electron)."""
from pathlib import Path
import json, os
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'designs'; OUT.mkdir(exist_ok=True)
index=[]; errors=[]
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox','--disable-dev-shm-usage'])
 page=browser.new_page(viewport={'width':1480,'height':1000},device_scale_factor=1.5)
 page.on('pageerror',lambda e:errors.append(str(e)))
 page.set_content((ROOT/'demo/index.html').read_text(encoding='utf-8'),wait_until='load');page.wait_for_function('!!window.demo');page.evaluate('demo.reset();demo.capture()')
 def reset(w=1480,h=1000):
  page.set_viewport_size({'width':w,'height':h});page.evaluate('demo.reset();demo.capture()');page.wait_for_timeout(120)
 def capture(name,title,selector=None):
  page.wait_for_timeout(100)
  target=page.locator(selector) if selector else page
  target.screenshot(path=str(OUT/(name+'.png')),animations='disabled')
  index.append({'file':name+'.png','title':title,'viewport':page.viewport_size,'target':selector or 'window'})
 def js(s):page.evaluate(s)
 reset();capture('01-C-default','C · 默认系统范围')
 js("demo.config({skin:'A'})");capture('02-A-dual','A · 双层融合')
 js("demo.config({skin:'B'})");capture('03-B-inline','B · 单行双数值')
 js("demo.config({skin:'C',active:'electron'})");capture('04-C-electron','C · Electron 范围')
 js("demo.config({active:'plugin'})");capture('05-C-plugin','C · 插件范围')
 js("demo.config({active:'system'});demo.openMenu('scope')");capture('06-scope-menu','范围切换菜单')
 reset();js('demo.all()');capture('07-all-metrics','全部 11 项 · 自动折叠')
 js("demo.openMenu('more')");capture('08-overflow','更多指标 +N 菜单')
 reset(1024,800);js('demo.all()');capture('09-1024','1024px 窄屏 · 自动折叠')
 reset(800,740);js('demo.all()');capture('10-800','800px 窄屏')
 reset(360,720);js('demo.all()');capture('11-icon-only','360px 极窄 · 图标入口')
 reset(1480,1000);js("demo.all();demo.scenario('critical')");capture('12-critical','严重负载与帧卡顿')
 reset();js("demo.scenario('loading');demo.openTab('overview')");capture('13-loading','首次采集中',' #popup'.strip())
 reset();js("demo.all();demo.scenario('stale');demo.openTab('overview')");capture('14-stale','数据过期',' #popup'.strip())
 reset();js("demo.all();demo.scenario('unsupported');demo.openTab('overview')");capture('15-unavailable','平台受限 / 共享资源不可用','#popup')
 reset();js('demo.all();demo.openTab("overview")');capture('16-overview-context','总览 · 宿主完整上下文')
 capture('17-overview','总览 · 11 项资源对照','#popup')
 for i,t,n in [(18,'system','系统'),(19,'electron','Electron'),(20,'plugin','插件'),(21,'performance','性能'),(22,'diagnostics','诊断')]:
  js(f'demo.openTab("{t}")');
  if t=='diagnostics':js('demo.event(0)')
  capture(f'{i}-{t}',n+' Tooltip','#popup')
 js("demo.filter('browser');demo.event(5)");capture('23-browser-attribution','浏览器 guest 归因边界','#popup')
 reset();js("demo.theme('light');demo.all();demo.openTab('overview')");capture('24-light','浅色主题 · 顶栏与总览')
 reset(390,800);js('demo.all();demo.openTab("overview")');capture('25-narrow-tooltip','极窄 Tooltip · 指标分组')
 reset();js("demo.settings('display')");capture('26-settings-display','设置 · 显示与皮肤','.dialog');js('demo.scrollSettings(1300)');capture('27-settings-order','设置 · 11项指标拖拽 / 优先级','.dialog')
 for i,t,n in [(28,'resources','采集与阈值'),(29,'observe','性能观测'),(30,'optimize','性能优化'),(32,'maintenance','维护诊断')]:
  js(f'demo.settings("{t}")');capture(f'{i}-{t}',f'设置 · {n}', '.dialog')
  if t=='optimize':js('demo.scrollSettings(900)');capture('31-experimental','设置 · 四项实验性优化及恢复','.dialog')
 js("demo.scenario('conflict');demo.settings('optimize')");capture('33-conflict','独立 lagfix 冲突暂停','.dialog')
 reset();js('demo.report()');capture('34-report','本地诊断报告','.dialog')
 js("demo.report('benchmark')");capture('35-benchmark','A/B 验收模板','.dialog')
 js("demo.report('importExample')");capture('36-migrate','旧 lagfix 配置迁移预览','.dialog')
 js("demo.report('probe')");capture('37-probe','Windows 外部响应探针入口','.dialog')
 reset(650,760);js("demo.settings('display')");capture('38-narrow-settings','窄屏设置适配','.dialog')
 reset();js("demo.theme('light');demo.settings('display')");capture('39-light-settings','浅色设置','.dialog')
 reset();js("demo.scenario('remote')");capture('40-remote','远端会话 · 本机指标不冒充远端')
 reset();js("demo.config({enabled:false})");capture('41-disabled','关闭资源监控 · 原状态栏保留')
 reset();js("demo.config({location:'legacy'})");capture('42-legacy','旧状态栏兼容位置')
 browser.close()
(OUT/'index.json').write_text(json.dumps(index,ensure_ascii=False,indent=2),encoding='utf-8')
print(f'{len(index)} screenshots; browser errors: {errors}')
if errors: raise SystemExit(1)
