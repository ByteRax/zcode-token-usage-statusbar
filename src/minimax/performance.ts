import type { Disposable, McpResult, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Text, Progress, Switch, Code, Input, Svg } from '@minimax/mcode-plugin-extension/ui';
import type { Probe, ResourcePoint, Prices, ExtraVolume } from './state';
import type { Snapshot, SysConfig } from './metrics';
import { addSample, resourceView, systemReading, capacity, localTime, sameDay, releaseProbe, rememberProbe, systemConfig, mainVolume, extraVolumes } from './metrics';
import { mktCalcSMA, mktCalcEMA, mktCalcRSI, mktCalcMACD, mktCalcBOLL } from './shared';

const record = (x: unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const amount = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : null;
const percent = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100 ? x : null;
function readExtraVolumes(raw: unknown): ExtraVolume[] {
  if (!Array.isArray(raw)) return [];
  const volumes: ExtraVolume[] = [];
  for (const entry of raw) {
    if (volumes.length >= 6) break;
    if (!record(entry)) continue;
    if (!Object.keys(entry).every(key => key==='used_percent' || key==='free_bytes' || key==='total_bytes')) continue;
    const capacity = amount(entry.total_bytes), free = amount(entry.free_bytes);
    if (capacity === null || capacity <= 0 || free === null || free > capacity) continue;
    let used: number | null = null;
    if (entry.used_percent !== undefined && entry.used_percent !== null) {
      used = percent(entry.used_percent);
      if (used === null) continue;
    }
    volumes.push({ used, free, capacity });
  }
  return volumes;
}
export function readResources(raw: unknown, observed: number, id?: string): ResourcePoint | undefined {
  if (!record(raw) || raw.local === false || (raw.disk_scope != null && raw.disk_scope !== 'system') ||
      (raw.plugin_scope != null && raw.plugin_scope !== 'mcp')) return;
  const at = raw.sampled_at_ms === undefined ? observed : amount(raw.sampled_at_ms);
  if (at === null || at > observed + 1000 || at < observed-30000) return;
  const total = amount(raw.memory_total_bytes) || null, used = amount(raw.memory_used_bytes);
  const volume = amount(raw.disk_total_bytes) || null, free = amount(raw.disk_free_bytes);
  const projectCapacity = amount(raw.project_disk_total_bytes) || null;
  const projectFree = amount(raw.project_disk_free_bytes);
  const extraVolumes = readExtraVolumes(raw.extra_disk_volumes);
  const batteryPercent = typeof raw.battery_percent === 'number' && Number.isSafeInteger(raw.battery_percent) &&
    raw.battery_percent >= 0 && raw.battery_percent <= 100 ? raw.battery_percent : null;
  const flag = (value: unknown): number | null => value === 0 || value === 1 ? value : null;
  const value: ResourcePoint = { at, cpu:percent(raw.cpu_percent), memory:percent(raw.memory_percent), disk:percent(raw.disk_percent),
    total, used:used !== null && total && used<=total ? used : null,
    capacity:volume, free:free !== null && volume && free<=volume ? free : null,
    projectDisk:percent(raw.project_disk_percent), projectCapacity,
    projectFree:projectFree !== null && projectCapacity && projectFree<=projectCapacity ? projectFree : null,
    extraVolumes,
    pluginCpu:percent(raw.plugin_cpu_percent), pluginMemory:amount(raw.plugin_memory_bytes), sampleMs:amount(raw.sample_ms),
    gpu:percent(raw.gpu_percent), uptimeSeconds:amount(raw.uptime_seconds), processCount:amount(raw.process_count),
    batteryPercent, batteryPlugged:flag(raw.battery_plugged), batteryCharging:flag(raw.battery_charging),
    pluginReadBytes:amount(raw.plugin_io_read_bytes), pluginWriteBytes:amount(raw.plugin_io_write_bytes),
    diskReadBps:amount(raw.disk_read_bytes_per_sec), diskWriteBps:amount(raw.disk_write_bytes_per_sec),
    networkRxBps:amount(raw.network_rx_bytes_per_sec), networkTxBps:amount(raw.network_tx_bytes_per_sec) };
  const extraValues = [value.gpu, value.uptimeSeconds, value.processCount, value.batteryPercent, value.batteryPlugged,
    value.batteryCharging, value.pluginReadBytes, value.pluginWriteBytes,
    value.diskReadBps, value.diskWriteBps, value.networkRxBps, value.networkTxBps];
  if (!extraVolumes.length && extraValues.every(item => item === null) &&
      [value.cpu,value.memory,value.disk,value.pluginCpu,value.pluginMemory,value.projectDisk,value.projectFree,value.projectCapacity].every(item=>item===null)) return;
  if (id && /^[0-9a-f]{8}$/.test(id)) value.id=id;
  return value;
}

export { addSample } from './metrics';

type Options = {
  sessionId: string; now: () => number; read: () => Probe;
  active: () => boolean; write: (change: (value: Probe) => Probe) => Promise<void>;
  call: (signal: AbortSignal) => Promise<McpResult>; invalidate: () => void;
  after: (delay: number, fn: () => void) => Disposable;
};

export async function startProbe(o: Options, target: 0 | 1 | 6) {
  const {sessionId}=o;
  if (!sessionId || !o.active()) return;
  if (!target) {
    releaseProbe(sessionId);
    await o.write(old => old.sessionId===sessionId ? {...old,active:false,serial:old.serial+1,error:'cancelled'} : old);
    return;
  }
  if (o.read().active && o.read().sessionId===sessionId) return;
  releaseProbe(sessionId);
  const serial=o.read().serial+1;
  let ended=false, pending: Disposable | undefined, timer: Disposable | undefined, controller: AbortController | undefined;
  const stop = () => { ended=true; pending?.dispose(); timer?.dispose(); controller?.abort(); };
  rememberProbe(sessionId,stop);
  const valid = () => !ended && o.active() && o.read().sessionId===sessionId && o.read().serial===serial;
  await o.write(old=> o.active() && !ended ? {sessionId,serial,active:true,target,done:0,error:'',
    samples:old.sessionId===sessionId ? old.samples : []} : old);
  const sample = async () => {
    if (!valid()) { stop(); return; }
    const started=o.now(); let timedOut=false;
    const signal=(controller=new AbortController()).signal;
    let point: ResourcePoint | undefined;
    try {
      const abort = new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
      timer=o.after(3000,()=>{timedOut=true;controller?.abort();});
      const result=await Promise.race([o.call(signal),abort]);
      const block=result.content?.[0];
      if (!result.isError && result.content?.length===1 && block?.type==='text' && typeof block.text==='string' && block.text.length<=8192) {
        const value: unknown=JSON.parse(block.text);
        if (record(value) && value.version===1 && value.scope==='resources' && value.session_id===sessionId && value.ok===true && record(value.data)) {
          const at=amount(value.observed_at_ms);
          if (at!==null && at>=started-1000 && at<=o.now()+1000) {
            const marker=value.data.metric_hover_id;
            point=readResources(value.data.resources,at,typeof marker==='string' ? marker : undefined);
            if (point) point.elapsed=Math.max(0,o.now()-started);
          }
        }
      }
    } catch { point=undefined; } finally {timer?.dispose();controller=undefined;}
    if (!valid()) {stop();return;}
    const observed=point;
    await o.write(old=> {
      if (ended || old.sessionId!==sessionId || old.serial!==serial || !o.active()) return old;
      if (!observed) return {...old,active:false,error:timedOut ? 'timeout' : 'unavailable'};
      const next=addSample(old,sessionId,observed);
      const done=old.done+1;
      return {...next,done,active:done<target,error:''};
    });
    if (!valid()) {stop();return;}
    o.invalidate();
    if (o.read().active) pending=o.after(2000,sample);
    else {
      releaseProbe(sessionId);
      if (point) o.after(Math.max(100,point.at+20001-o.now()),()=>{ if(o.active() || o.read().sessionId===sessionId)o.invalidate(); });
    }
  };
  if (valid()) await sample(); else stop();
}

function text(value:string) { return Text({size:'sm',tone:'secondary',tabular:true,children:value}); }
function title(value:string) { return Text({size:'sm',weight:'semibold',children:value}); }
function display(n:number|null|undefined, suffix='') { return n==null || !Number.isFinite(n) ? '—' : `${Number(n.toFixed(4))}${suffix}`; }
function formatUptime(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds), days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600), minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${total}s`;
}
function formatBytes(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return `${value} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let amount = value, index = -1;
  do { amount /= 1024; index++; } while (amount >= 1024 && index < units.length - 1);
  return `${Number(amount.toFixed(1))} ${units[index]}`;
}
function formatRate(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) || value < 0 ? '—' : `${formatBytes(value)}/s`;
}
const pointFields=['cpu','memory','disk','pluginCpu','pluginMemory'] as const;
const reportFields=[...pointFields,'projectDisk','gpu','uptimeSeconds','processCount','batteryPercent','batteryPlugged',
  'batteryCharging','pluginReadBytes','pluginWriteBytes','diskReadBps','diskWriteBps','networkRxBps','networkTxBps'] as const;
const reportUnits: Record<typeof reportFields[number], string> = { cpu: 'percent', memory: 'percent', disk: 'percent',
  pluginCpu: 'percent', pluginMemory: 'bytes', projectDisk: 'percent', gpu: 'percent', uptimeSeconds: 'seconds',
  processCount: 'count', batteryPercent: 'percent', batteryPlugged: 'count', batteryCharging: 'count',
  pluginReadBytes: 'bytes', pluginWriteBytes: 'bytes', diskReadBps: 'bytes_per_sec', diskWriteBps: 'bytes_per_sec',
  networkRxBps: 'bytes_per_sec', networkTxBps: 'bytes_per_sec' };
const reportExtra=(item: ExtraVolume) => ({used_percent:item.used, free_bytes:item.free, total_bytes:item.capacity});
export function resourceReport(rows:ResourcePoint[], now:number) {
  const recent=rows.filter(p=>p.at<=now+1000 && now-p.at<=900000 && sameDay(now,p.at)).slice(-60);
  return {scope:'local-system-and-plugin-mcp', volume:'system', coverage:'plugin-mcp-only', count:recent.length,
    metrics:reportFields.map(field=>{
      const values=recent.flatMap(p=>{const n=p[field];return typeof n==='number' && Number.isFinite(n) ? [n] : [];});
      return {field,unit:reportUnits[field],samples:values.length,
        mean:values.length ? Number((values.reduce((a,b)=>a+b,0)/values.length).toFixed(3)):null,
        peak:values.length ? Math.max(...values):null};
    }), samples:recent.map(p=>({age_ms:Math.max(0,now-p.at),cpu_percent:p.cpu,memory_percent:p.memory,disk_used_percent:p.disk,
      plugin_cpu_percent:p.pluginCpu,plugin_working_set_bytes:p.pluginMemory,
      memory_used_bytes:p.used,memory_total_bytes:p.total,disk_free_bytes:p.free,disk_total_bytes:p.capacity,
      project_disk_percent:p.projectDisk,project_disk_free_bytes:p.projectFree,
      project_disk_total_bytes:p.projectCapacity,extra_disk_volumes:extraVolumes(p).map(reportExtra),
      cpu_window_ms:p.sampleMs,resource_read_ms:p.elapsed??null,gpu_percent:p.gpu??null,
      uptime_seconds:p.uptimeSeconds??null,process_count:p.processCount??null,
      battery_percent:p.batteryPercent??null,battery_plugged:p.batteryPlugged??null,
      battery_charging:p.batteryCharging??null,plugin_io_read_bytes:p.pluginReadBytes??null,
      plugin_io_write_bytes:p.pluginWriteBytes??null,disk_read_bytes_per_sec:p.diskReadBps??null,
      disk_write_bytes_per_sec:p.diskWriteBps??null,network_rx_bytes_per_sec:p.networkRxBps??null,
      network_tx_bytes_per_sec:p.networkTxBps??null}))};
}
export function resourcePanel(snapshot: Snapshot, action: (target:0|1|6)=>Promise<void>, save:(change:(cfg:SysConfig)=>SysConfig)=>Promise<void>) {
  const {prefs,sessionId,now}=snapshot, cfg=systemConfig(prefs.sysmon), zh=prefs.lang==='zh';
  const label=(a:string,b:string)=>zh?a:b;
  const {item,samples,levels,stale}=resourceView(snapshot);
  const saveConfig=(change:(current:SysConfig)=>SysConfig)=>save(old=>systemConfig(change(systemConfig(old))));
  const probe=snapshot.probe?.sessionId===sessionId ? snapshot.probe : undefined;
  const active=!!probe?.active;
  const report=resourceReport(samples,now);
  // A report is valid JSON even if copied one page at a time. Keep Code nodes bounded.
  const pages = Math.max(1, Math.ceil(report.samples.length / 12));
  const reports = Array.from({length:pages}, (_,index) => Code({
    key: index ? `resource-report-${index+1}` : 'resource-report', wrap:true,
    source: JSON.stringify(pages === 1 ? report : { ...report, page:index+1, pages,
      samples:report.samples.slice(index*12,index*12+12) }, null, 1),
  }));
  const control=(name:string,caption:string,target:0|1|6)=>Button({key:name,label:caption,size:'sm',disabled:!sessionId || (target ? active : !active),onPress:()=>action(target)});
  const switchFor=(key:'cpu'|'memory'|'disk'|'alerts'|'projectVol'|'systemVol',caption:string)=> Switch({key:`sys-${key}`,label:caption,checked:cfg[key],onChange:v=>saveConfig(old=>({...old,[key]:v}))});
  const settings=(key:'cpuWarn'|'memWarn'|'diskFreeWarn',crit:'cpuCrit'|'memCrit'|'diskFreeCrit',caption:string)=>
    Input({key:`sys-${key}`,label:caption,submitLabel:label('应用','Apply'),value:`${cfg[key]}/${cfg[crit]}`,onSubmit:async value=>{
      const pair=/^\s*(\d{1,3})\s*[/,，]\s*(\d{1,3})\s*$/.exec(value);
      const a=Number(pair?.[1]),b=Number(pair?.[2]);
      if (pair && a<=100 && b<=100 && (key==='diskFreeWarn'?a>b:a<b)) await saveConfig(old=>({...old,[key]:a,[crit]:b}));
    }});
  const levelsOf=(id:'cpu'|'mem'|'disk')=>levels[id]==='critical' ? label('危险','Critical') : levels[id]==='warning' ? label('预警','Warning') : '';
  const field=(id:'cpu'|'mem'|'disk',name:string,pct:number|null,detail:string)=>Box({key:`resource-${id==='mem'?'memory':id}`,direction:'column',gap:'1',children:[
    Text({size:'sm',weight:'medium',tone:stale?'tertiary':levels[id]==='critical'?'danger':levels[id]==='warning'?'warning':'primary',children:`${name} ${display(pct,'%')}`}),
    detail && text(detail),pct!==null && Progress({label:name,value:pct,max:100,valueText:`${display(pct,'%')} ${levelsOf(id)}`.trim(),tone:stale?'secondary':levels[id]==='critical'?'danger':levels[id]==='warning'?'warning':'accent'})]});
  const volumeField=(key:string,name:string,pct:number|null,detail:string,isMain:boolean)=>Box({key,direction:'column',gap:'1',children:[
    Text({size:'sm',weight:'medium',tone:stale?'tertiary':isMain&&levels.disk==='critical'?'danger':isMain&&levels.disk==='warning'?'warning':'primary',children:`${name} ${display(pct,'%')}`}),
    detail && text(detail),isMain && text(label('当前主卷','Main volume')),
    pct!==null && Progress({label:name,value:pct,max:100,valueText:`${display(pct,'%')} ${isMain?levelsOf('disk'):''}`.trim(),
      tone:stale?'secondary':isMain&&levels.disk==='critical'?'danger':isMain&&levels.disk==='warning'?'warning':'accent'})]});
  const unavailable = label('未取得可用的本机采样。拒绝、超时或格式异常后停止，点击刷新重试。','Local sample unavailable. A denial, timeout or invalid response stops sampling. Refresh to retry.');
  const valid=item ? pointFields.filter(k=>item[k]!=null).length : 0;
  const projectPresent=!!item && [item.projectDisk,item.projectFree,item.projectCapacity].some(value=>typeof value==='number' && Number.isFinite(value));
  const volume=item ? mainVolume(cfg,item) : undefined;
  const extras=item ? extraVolumes(item) : [];
  const systemField=item ? volumeField('resource-disk',label('系统卷已用','System volume used'),item.disk,
    `${label('可用','Free')} ${capacity(item.free)} / ${label('总量','Total')} ${capacity(item.capacity)}`,volume?.role==='system') : undefined;
  const projectField=item && projectPresent ? volumeField('resource-project',label('项目卷已用','Project volume used'),item.projectDisk,
    `${label('可用','Free')} ${capacity(item.projectFree)} / ${label('总量','Total')} ${capacity(item.projectCapacity)}`,volume?.role==='project') : undefined;
  const extraFields=extras.map((extra,index)=>volumeField(`resource-extra-${index}`,
    `${label('其他卷','Volume')} ${index+1}`,extra.used,
    `${label('可用','Free')} ${capacity(extra.free)} / ${label('总量','Total')} ${capacity(extra.capacity)}`,
    volume?.role==='extra' && index===0));
  const battery=item && (item.batteryPercent!=null || item.batteryPlugged!=null || item.batteryCharging!=null)
    ? `${label('电池','Battery')} ${item.batteryPercent==null?'—':`${item.batteryPercent}%`} · ${item.batteryCharging===1?label('充电中','Charging')
      :item.batteryPlugged===1?label('接通电源','Plugged in'):item.batteryPlugged===0?label('使用电池','On battery'):label('电源未知','Power unknown')}` : null;
  const newSystemFields=item ? [
    item.uptimeSeconds!=null && Text({key:'resource-uptime',size:'sm',tone:'secondary',tabular:true,
      children:`${label('运行时间','Uptime')} ${formatUptime(item.uptimeSeconds)}`}),
    item.processCount!=null && Text({key:'resource-process-count',size:'sm',tone:'secondary',tabular:true,
      children:`${label('系统进程数','System processes')} ${item.processCount}`}),
    battery && Text({key:'resource-battery',size:'sm',tone:'secondary',tabular:true,children:battery})].filter(Boolean) : [];
  return Box({key:'resource-center',direction:'column',gap:'2',children:[
    title(label('资源与性能中心 · 本机','Resources & performance · Local')),
    text(label('每次体检最多 6 次，间隔 2 秒。离开本页后停止。只读取系统和本插件 MCP 进程。','Up to six samples, two seconds apart. Leaving this page stops the check. Local system and this MCP process only.')),
    Box({direction:'row',gap:'1',wrap:true,children:[control('resource-refresh',label('刷新资源','Refresh resources'),1),control('resource-start',label('开始短时体检','Start short check'),6),control('resource-cancel',label('取消','Cancel'),0)]}),
    probe?.target ? text(`${probe.error==='cancelled'?label('已取消','Cancelled'):active?label('采样中','Sampling'):probe.error?label('停止','Stopped'):label('已完成','Completed')} · ${probe.done}/${probe.target}`):undefined,
    probe?.error && probe.error!=='cancelled' && text(unavailable),
    item ? [text(`${stale?label('已过期','Stale'):label('最近采样','Latest sample')} ${localTime(item.at)} · ${label('实测覆盖','Measured coverage')} ${valid}/5 · ${label('CPU 窗口','CPU window')} ${display(item.sampleMs,' ms')}`),
      field('cpu','CPU',item.cpu,''),field('mem',label('内存','RAM'),item.memory,`${capacity(item.used)} / ${capacity(item.total)}`),
      ...(systemField ? [systemField] : []),
      ...(projectField ? [projectField] : []),
      ...extraFields,
      Text({key:'resource-gpu',size:'sm',tone:'secondary',tabular:true,children:`GPU ${display(item.gpu,'%')}`}),
      ...newSystemFields,
      Text({key:'resource-disk-io',size:'sm',tone:'secondary',tabular:true,
        children:`${label('磁盘 I/O','Disk I/O')} ${label('读','read')} ${formatRate(item.diskReadBps)} · ${label('写','write')} ${formatRate(item.diskWriteBps)}`}),
      Text({key:'resource-network',size:'sm',tone:'secondary',tabular:true,
        children:`${label('网络','Network')} ${label('接收','receive')} ${formatRate(item.networkRxBps)} · ${label('发送','send')} ${formatRate(item.networkTxBps)}`}),
      title(label('本插件 · MCP 进程','Plugin · MCP process')),
      text(`CPU ${display(item.pluginCpu,'%')} · ${label('工作集','Working set')} ${display(item.pluginMemory===null?null:item.pluginMemory/2**20,' MiB')}`),
      Text({key:'resource-plugin-io',size:'sm',tone:'secondary',tabular:true,
        children:`I/O ${label('读','read')} ${formatBytes(item.pluginReadBytes)} · ${label('写','write')} ${formatBytes(item.pluginWriteBytes)}`}),
      Text({key:'resource-plugin-io-note',size:'sm',tone:'secondary',
        children:label('进程启动以来累计 I/O 计数；Windows 含管道等非磁盘 I/O。','Cumulative I/O counters since process start; Windows includes pipes and other non-disk I/O.')}),
      text(label('本机已包含该进程。工作集不代表整个宿主，宿主进程树和渲染帧耗时不可用。','The system includes the MCP process. Host process tree and render frame timing are unavailable.')),
      title(label('近 15 分钟 · 最多 60 条','Last 15 minutes · Up to 60 samples')),
      ...report.samples.slice(-6).reverse().map(row=>text(`${localTime(now-row.age_ms)} · CPU ${display(row.cpu_percent,'%')} · RAM ${display(row.memory_percent,'%')} · MCP ${display(row.plugin_cpu_percent,'%')} · ${label('查询','Query')} ${display(row.resource_read_ms,' ms')}`)),
      title(label('脱敏报告 · 可复制','Redacted report · Copy')),
      ...reports] : text(label('请刷新资源，或等待一次已授权的本地统计。','Refresh resources or wait for an authorized dashboard sample.')),
    title(label('系统格 · 显示与预警','System item · Display & alerts')),
    text(item?systemReading(prefs,item)||'—':'—'),
    Box({direction:'row',wrap:true,gap:'1',children:(['auto','full','compact','minimal'] as const).map((format,i)=>Button({key:`sys-format-${format}`,size:'sm',label:`${cfg.format===format?'◉':'○'} ${(zh?['自动','完整','紧凑','极简']:['Auto','Full','Compact','Minimal'])[i]}`,onPress:()=>save(old=>({...old,format}))}))}),
    switchFor('cpu','CPU'),switchFor('memory',label('内存','RAM')),switchFor('disk',label('磁盘','Disk')),
    switchFor('projectVol',label('当前项目卷','Project volume')),switchFor('systemVol',label('系统卷','System volume')),
    switchFor('alerts',label('颜色提示','Color alerts')),
    text(label('预警/危险，0 至 100 的整数。CPU 和内存按使用率递增，磁盘按可用率递减。磁盘主卷优先取当前项目卷，其次系统卷，最后其他本地卷；两卷开关可独立关闭。无效值保留原设置。预警须连续两次，危险立即生效。20 秒后灰显。','Warning/critical, integers from 0 to 100. CPU and RAM use increasing usage. Disk uses decreasing free space and prefers the project volume, then system volume, then another local volume; both switches can be turned off independently. Invalid values keep previous settings. Warnings need two samples. Critical is immediate. Stale after 20 seconds.')),
    settings('cpuWarn','cpuCrit',label('CPU 已用 %','CPU used %')),settings('memWarn','memCrit',label('内存已用 %','RAM used %')),settings('diskFreeWarn','diskFreeCrit',label('磁盘可用 %','Disk free %')),
    Button({key:'sys-defaults',size:'sm',label:label('恢复默认阈值','Reset thresholds'),onPress:()=>saveConfig(old=>({...old,cpuWarn:80,cpuCrit:90,memWarn:80,memCrit:90,diskFreeWarn:15,diskFreeCrit:10}))}),
  ]});
}

export function parsePrices(source:string) {
  if (!source.trim() || source.length>10000) return;
  const tokens=source.trim().split(/\s*[,，]\s*|\s+/);
  if (tokens.length<2 || tokens.length>500 || !tokens.every(x=>/^(?:0|[1-9]\d{0,11})(?:\.\d{1,10})?$/.test(x) && Number(x)>0)) return;
  return tokens.map(Number);
}
export function marketPanel(data: Prices,zh:boolean,onSubmit:(value:string)=>Promise<void>,clear:()=>Promise<void>) {
  const prices=data.values, n=prices.length, latest=prices[n-1];
  const titleText=zh?'离线行情 · 历史收盘价':'Offline market · Historical closes';
  const rows:RenderTree[]=[];
  if (n>=2) {
    const last=(values:(number|null)[])=>display(values[n-1]);
    const macd=mktCalcMACD(prices,12,26,9),boll=mktCalcBOLL(prices,20,2);
    const low=Math.min(...prices),high=Math.max(...prices);
    const curve=prices.map((value,i)=>`${i?'L':'M'}${(5+300*i/(n-1)).toFixed(1)},${high===low?46:(86-80*(value-low)/(high-low)).toFixed(1)}`).join('');
    rows.push(title(`${zh?'末值':'Last'} ${latest} · ${n} ${zh?'期':'periods'} · ${display(100*(latest/prices[0]-1),'%')}`),
      Box({direction:'row',scrollX:true,children:Svg({key:'market-chart',width:310,height:92,alt:titleText,source:`<svg xmlns="http://www.w3.org/2000/svg" width="310" height="92"><path d="${curve}" stroke="#269de2" fill="none" stroke-width="2"/></svg>`})}),
      text(`${zh?'最低 / 最高':'Low / high'} ${low} / ${high}`), text(`SMA(5) ${last(mktCalcSMA(prices,5))} · EMA(10) ${last(mktCalcEMA(prices,10))} · RSI(14) ${last(mktCalcRSI(prices,14))}`),
      text(`MACD(12,26,9) · DIF ${last(macd.dif)} · DEA ${last(macd.dea)} · HIST ${last(macd.hist)}`),
      text(`BOLL(20,2) ${last(boll.lower)} / ${last(boll.mid)} / ${last(boll.upper)}`),
      Button({key:'market-clear',label:zh?'清除数据':'Clear prices',size:'sm',onPress:clear}));
  }
  return Box({key:'market-offline',direction:'column',gap:'2',children:[title(titleText),
    text(zh?'粘贴同一标的、同一间隔的 2–500 个正收盘价，按时间从早到晚，用逗号、换行或空格分隔。数值仅保留在会话内存，样本不足显示 —。不联网，无实时行情。':'Paste 2–500 positive closing prices at regular intervals for one instrument, oldest first. Separate with spaces, newlines or commas. Session memory only. Short series show —. No network or live feed.'),
    Input({key:'market-input',label:zh?'收盘价':'Closing prices',rows:4,submitLabel:zh?'本地计算':'Calculate locally',onSubmit}),
    data.error && text(zh?'输入无效，原序列已保留。':'Invalid input. Previous series preserved.'),...rows]});
}
