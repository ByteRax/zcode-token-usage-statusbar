"""Browser-only prototype checks; no real resource collection or Electron assertions."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os, json
ROOT=Path(__file__).resolve().parents[1]
checks=[]; errs=[]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox','--disable-dev-shm-usage'])
 page=b.new_page(viewport={'width':1480,'height':1000},accept_downloads=True)
 page.on('pageerror',lambda e:errs.append(str(e)))
 # Managed Chromium blocks navigation; set_content renders the exact offline document.
 page.set_default_timeout(4500)
 page.set_content((ROOT/'demo/index.html').read_text(encoding='utf-8'),wait_until='load');page.wait_for_function('!!window.demo');page.evaluate('demo.reset()')
 def ck(name,condition):
  assert condition,name
  checks.append(name)
 def state():return page.evaluate('demo.state()')
 def vis(s):return page.locator(s).is_visible()
 def click(s):page.locator(s).first.click()
 ck('default skin C and four default metrics',state()['cfg']['skin']=='C' and sum(state()['cfg']['metrics'].values())==4)
 click('[data-action=scopeMenu]');click('[data-scope=electron]');ck('scope menu Electron',state()['cfg']['active']=='electron' and '3.2%' in page.locator('.monitor').inner_text())
 click('[data-action=scopeMenu]');click('[data-scope=plugin]');ck('plugin shared metrics use unavailable', '—' in page.locator('.monitor').inner_text())
 page.evaluate('demo.settings("display")');click('[data-skin=A]');ck('skin A switch',state()['cfg']['skin']=='A');click('[data-skin=B]');ck('skin B switch',state()['cfg']['skin']=='B');click('[data-skin=C]');ck('skin C switch',state()['cfg']['skin']=='C')
 page.locator('select[data-setting=format]').select_option('minimal');ck('display mode independent',state()['cfg']['skin']=='C' and state()['cfg']['format']=='minimal')
 page.locator('select[data-setting=format]').select_option('auto');click('#modal [data-action=allMetrics]');ck('enable all 11',sum(state()['cfg']['metrics'].values())==11)
 page.locator('#moveSelect').select_option('network');click('[data-action=moveUp]');ck('keyboard move',state()['cfg']['order'].index('network')==2)
 page.locator('[data-drag=cpu]').drag_to(page.locator('[data-drag=memory]'));ck('drag sort order',state()['cfg']['order'][0]=='memory')
 page.evaluate('demo.close();demo.config({active:"system"})');ck('settings close',not vis('#modal'))
 click('[data-action=more]');ck('overflow menu visible',vis('#menu') and len(state()['folded'])>0);click('#menu [data-action=openOverview]');ck('overflow opens overview',vis('#popup') and state()['tab']=='overview')
 for t in ['system','electron','plugin','performance','diagnostics','overview']:
  click(f'[data-tab={t}]');ck('tooltip tab '+t,state()['tab']==t)
 click('[data-period="15"]');ck('15m trend',page.locator('[data-period="15"]').evaluate('(e)=>e.classList.contains("active")'))
 page.locator('#trendMetric').select_option('network');ck('network trend unit', 'MB/s' in page.locator('.trend').inner_text())
 click('[data-tab=electron]');page.locator('#sortProc').select_option('memory');ck('process sorting',page.locator('.detail-table tbody tr').first.inner_text().startswith('Renderer'))
 click('[data-tab=diagnostics]');page.locator('#diagFilter').select_option('browser');click('[data-event="5"]');ck('browser attribution', '不能证明 guest' in page.locator('.event-detail').inner_text())
 page.keyboard.press('Escape');ck('escape closes popup',not vis('#popup'))
 page.evaluate('demo.settings("optimize")');click('[data-mode=balanced]');ck('balanced no experimental patches',all(not state()['cfg']['patch'][x] for x in ['pace','cv','quiet','backfill']));click('[data-mode=custom]');ck('custom mode',state()['cfg']['mode']=='custom');page.locator('[data-setting="patch.throttle"]').check();ck('explicit patch setting',state()['cfg']['patch']['throttle'])
 page.evaluate('demo.scenario("conflict")');ck('conflict disables patch controls',page.locator('[data-setting="patch.throttle"]').is_disabled());page.evaluate('demo.scenario("normal")');click('[data-action=restore]');ck('restore returns observe mode',state()['cfg']['mode']=='observe' and not any(state()['cfg']['patch'].values()))
 click('[data-settings-tab=resources]');old=state()['cfg']['cpuWarn'];page.locator('[data-setting=cpuWarn]').fill('95');page.locator('[data-setting=cpuWarn]').press('Tab');ck('invalid thresholds preserve value',state()['cfg']['cpuWarn']==old)
 click('[data-settings-tab=maintenance]');click('#settingsBody [data-action=report]');ck('report preview sample disclaimer','演示报告' in page.locator('.report').inner_text());with_download=page.expect_download()
 with with_download as dl:click('[data-action=downloadReport]')
 ck('download report',dl.value.suggested_filename=='resource-performance-demo-report.txt')
 page.evaluate('demo.close();demo.all();demo.scenario("loading");demo.openTab("overview")');ck('loading no fabricated resource values','等待首次有效样本' in page.locator('.popup-body').inner_text() and '23%' not in page.locator('.popup-body').inner_text());page.evaluate('demo.scenario("stale")');ck('stale state visible','数据过期' in page.locator('.popup-head').inner_text())
 page.evaluate('demo.close();demo.scenario("normal");demo.theme("light")');ck('light theme',page.locator('html').get_attribute('data-theme')=='light')
 for w in [1480,1280,1024,800,650,390,360]:
  page.set_viewport_size({'width':w,'height':800});page.wait_for_timeout(140)
  ck(f'header monitor no overlap {w}',page.evaluate('''()=>{const m=document.querySelector('.monitor'),n=document.querySelector('#native'),t=document.querySelector('.title-area');return !m||(m.getBoundingClientRect().right<=n.getBoundingClientRect().left+1&&m.getBoundingClientRect().left>=t.getBoundingClientRect().right-1)}'''))
 ck('extreme width icon-only',state()['density']=='icon')
 page.evaluate('demo.config({enabled:false})');ck('disable removes entry',page.locator('.monitor').count()==0)
 page.evaluate('demo.config({enabled:true});demo.scenario("remote")');ck('remote hides local entry',page.locator('.monitor').count()==0)
 page.evaluate('demo.scenario("normal");demo.config({location:"legacy"})');ck('legacy entry exclusive',page.locator('#legacySlot .monitor').count()==1 and page.locator('#monitorSlot .monitor').count()==0)
 ck('no uncaught browser errors',not errs)
 b.close()
print(json.dumps({'passed':len(checks),'checks':checks,'browserErrors':errs},ensure_ascii=False,indent=2))
