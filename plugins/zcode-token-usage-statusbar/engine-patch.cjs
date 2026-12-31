/* v179 自动压缩阈值引擎补丁（主进程热换模块，由 inject-main.cjs 相对 require；v258 起随
 * loader 热换循环零重启生效）。
 * 原理：桌面客户端把 agent 引擎放在 <resources>/glm/zcode.cjs（独立子进程加载，
 * spawn env 白名单构造，NODE_OPTIONS 注入不可行）。auto-compact 阈值判定在
 * getAutoCompactThreshold（源码 core/src/compact/policy.ts，bundle 内锚点唯一）。
 * 本模块按 ENGINE_TARGETS 的 SHA256 白名单对引擎做两处一次性改写：
 *   1) prologue：在文件头 "use strict"; 之后插入阈值改道 hook——每次决策读
 *      <runtime>/autocompact.json（mtime 缓存），任何异常回退引擎默认 → fail-open；
 *   2) 判定点：默认阈值表达式改道 globalThis hook（hook 缺席/返回空 → 原式兜回）。
 * 仅阈值可按同 build 唯一锚点兜底；独立摘要模型还须登记 summary 且原版 SHA 精确命中。
 * 已装补丁在内存中逆还原后判定版本；restore 同样按当前内容还原，不动客户端其它字节。
 * 阈值数值热生效（hook 每轮决策读文件，无需重启）；补丁本身冷生效（引擎子进程
 * 下次 spawn 起用）。作用范围仅桌面客户端引擎，终端 CLI 不受影响。 */
"use strict";
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const MARK = "__zusageAutoCompactThreshold";
const SUMMARY_MARK = "__zusageCompactSummaryModel";
const SUMMARY_MARK_LIT = "globalThis." + SUMMARY_MARK;
const PROLOGUE_PREFIX = "/* zcode-token-usage-statusbar v179 auto-compact threshold hook */";
/* 摘要补丁取函数体内完整语句作锚点，不依赖 JRc 混淆函数名。仅在实测版本条目登记。 */
const SUMMARY_ANCHORS = [
  /* 1. 原 let 链末尾追加主模型快照 __zsl0、初始输入预算 __zoriginW、回退标志 __zsmFb */
  "$=this.getToolRegistry(),W=fEe(Mpe(this,l));",
  /* 2. 外层尝试循环 try 块的 let 声明链首项（纯表达式求值，不增删任何块括号、不改变循环归属） */
  "for(;;)try{let X=this.latestConversationMessageId",
  /* 3. 提取最终摘要前：恢复主模型 l，后续上下文/system/工具恢复全走原生主模型路径 */
  "let gt=dyi(this,ie,Y),Ve=gt,",
  /* 4. 外层 catch：独立模型失败且非用户取消时置回退标志并 continue 外层循环用主模型重试 */
  "catch(X){if(i===hd.Auto",
];
/* 4.2.1 的工厂要求必填档位。仅缺省时从宿主内存目录取目标模型默认档，不回写配置。 */
const SUMMARY_SELECT_EXPR =
  "function(){try{var c=" + SUMMARY_MARK_LIT + "&&" + SUMMARY_MARK_LIT + "();if(!c)return __zsl0;" +
  "var same=x=>x.providerId===c.providerId&&x.modelId===c.modelId," +
  "v=c.reasoningLevel||this.modelCatalogPort?.listModels().find(same)?.defaultReasoningLevel;" +
  "if(!v||same(__zsl0)&&v===__zsl0.options.reasoningLevel)return __zsl0;" +
  "var s={providerId:c.providerId,modelId:c.modelId,options:{reasoningLevel:v}};" +
  "var m=zk(this,{selection:s});if(m){__zsmUsed=1;return m}}catch(e){}return __zsl0}.call(this)";
const SUMMARY_REPLACEMENTS = [
  "$=this.getToolRegistry(),W=fEe(Mpe(this,l)),__zsl0=l,__zoriginW=W,__zsmFb=0,__zsmUsed=0;",
  "for(;;)try{let __z0=(__zsmUsed=0,l=(__zsmFb?__zsl0:" + SUMMARY_SELECT_EXPR + "),W=(__zsmUsed?fEe(Mpe(this,l)):__zoriginW),j=(o.getContinuationTools?.()??this.getTools(l)),0),X=this.latestConversationMessageId",
  // 摘要提取失败仍可回退；提取成功后，恢复和持久化错误只走宿主原生处理。
  "l=__zsl0;let gt=dyi(this,ie,Y),Ve=(__zsmUsed=0,gt),",
  // 与原生外层重试相同，撤销独立模型超窗重选或裁剪的分段。
  "catch(X){if(__zsmUsed&&!Rg(X,o.abortSignal)){__zsmFb=1;v=_,b=v.preservedEntries,x=k,T=EEe(x);continue}if(i===hd.Auto",
];

/* 旧代仅用于剥除已安装的补丁，按完整一套匹配。 */
const SUMMARY_LEGACY_REPLACEMENTS_V2 = [
  SUMMARY_REPLACEMENTS[0],
  "for(;;)try{let __z0=(__zsmUsed=0,l=(__zsmFb?__zsl0:function(){try{var c=globalThis.__zusageCompactSummaryModel&&globalThis.__zusageCompactSummaryModel(),s=c&&c.providerId&&c.modelId?{providerId:String(c.providerId),modelId:String(c.modelId)}:null,v=c&&(c.reasoningLevel||c.defaultLevel);if(!s)return __zsl0;if(s.providerId===__zsl0.providerId&&s.modelId===__zsl0.modelId&&(!v||v===__zsl0.options.reasoningLevel))return __zsl0;if(v)s.options={reasoningLevel:String(v)};var m=zk(this,{selection:s});if(m){__zsmUsed=1;return m}}catch(e){}return __zsl0}.call(this)),W=(__zsmUsed?fEe(Mpe(this,l)):__zoriginW),j=(o.getContinuationTools?.()??this.getTools(l)),0),X=this.latestConversationMessageId",
  "l=__zsl0;let gt=dyi(this,ie,Y),Ve=gt,",
  "catch(X){if(__zsmUsed&&!Rg(X,o.abortSignal)){__zsmFb=1;continue}if(i===hd.Auto",
];
const SUMMARY_LEGACY_REPLACEMENTS_V1 = [
  "$=this.getToolRegistry(),W=fEe(Mpe(this,l)),__zsl0=l,__zoriginW=W,__zsmFb=0;",
  "for(;;)try{let __z0=(l=(__zsmFb?__zsl0:function(){try{var c=globalThis.__zusageCompactSummaryModel&&globalThis.__zusageCompactSummaryModel(),s=c&&c.providerId&&c.modelId?{providerId:String(c.providerId),modelId:String(c.modelId)}:null,v=c&&(c.reasoningLevel||c.defaultLevel);if(!s)return __zsl0;if(v)s.options={reasoningLevel:String(v)};var m=zk(this,{selection:s});return m||__zsl0}catch(e){return __zsl0}}.call(this)),W=(l===__zsl0?__zoriginW:fEe(Mpe(this,l))),j=(o.getContinuationTools?.()??this.getTools(l)),0),X=this.latestConversationMessageId",
  "l=__zsl0;let gt=dyi(this,ie,Y),Ve=gt,",
  "catch(X){if(l!==__zsl0&&!Rg(X,o.abortSignal)){__zsmFb=1;continue}if(i===hd.Auto",
];
/* 4.2.3 实测锚点（原版 sha b04eb522…，2026-12-29 逐字节核对，四锚各唯一）：
 * SEe/zpe/xvi/LEe 自 4.2.1 轮换，hd/Rg/zk/模型实例形状未变，SELECT_EXPR 原样复用；
 * continuation tools（j）自 4.2.3 起在循环外求值，替换体保持 4.2.1 起「每轮按当前
 * 模型重取」的语义，独立模型不沿用主模型工具集。 */
const SUMMARY_ANCHORS_423 = [
  /* 1. 原 let 链末尾追加主模型快照 __zsl0、初始输入预算 __zoriginW、回退标志 __zsmFb */
  "q=this.getToolRegistry(),W=SEe(zpe(this,l));",
  /* 2. 外层尝试循环 try 块的 let 声明链首项（纯表达式求值，不增删任何块括号、不改变循环归属） */
  "for(;;)try{let Y=this.latestConversationMessageId",
  /* 3. 提取最终摘要前：恢复主模型 l，后续上下文/system/工具恢复全走原生主模型路径 */
  "let at=xvi(this,ie,X),qe=at,",
  /* 4. 外层 catch：独立模型失败且非用户取消时置回退标志并 continue 外层循环用主模型重试 */
  "catch(Y){if(i===hd.Auto",
];
const SUMMARY_REPLACEMENTS_423 = [
  "q=this.getToolRegistry(),W=SEe(zpe(this,l)),__zsl0=l,__zoriginW=W,__zsmFb=0,__zsmUsed=0;",
  "for(;;)try{let __z0=(__zsmUsed=0,l=(__zsmFb?__zsl0:" + SUMMARY_SELECT_EXPR + "),W=(__zsmUsed?SEe(zpe(this,l)):__zoriginW),j=(o.getContinuationTools?.()??this.getTools(l)),0),Y=this.latestConversationMessageId",
  // 摘要提取失败仍可回退；提取成功后，恢复和持久化错误只走宿主原生处理。
  "l=__zsl0;let at=xvi(this,ie,X),qe=(__zsmUsed=0,at),",
  // 与原生外层重试相同，撤销独立模型超窗重选或裁剪的分段。
  "catch(Y){if(__zsmUsed&&!Rg(Y,o.abortSignal)){__zsmFb=1;v=_,b=v.preservedEntries,x=k,T=LEe(x);continue}if(i===hd.Auto",
];
/* 4.2.4 实测锚点（原版 sha 7da17e0b…，2026-12-31 逐字节核对，四锚与阈值锚在原版及阈值打补丁后各唯一）：
 * 四锚与 4.2.3 逐字节相同（SEe/zpe/xvi/LEe/hd 与变量字母均未轮换），但外层 catch 的取消判定谓词由 Rg
 * 轮换为 Pg——原生写法 !Pg(Y,o.abortSignal)，而 Rg 在 4.2.4 只是 YAML 库模块的形参、压缩作用域不可见：
 * 沿用 4.2.3 替换体会在独立模型失败时于 catch 内抛 ReferenceError。替换体仅第 4 条与此不同，
 * 其余三条与 4.2.3 同字节；zk/模型实例/目录形状（providerId/modelId/defaultReasoningLevel）未变，SELECT_EXPR 原样复用。 */
const SUMMARY_ANCHORS_424 = [
  "q=this.getToolRegistry(),W=SEe(zpe(this,l));",
  "for(;;)try{let Y=this.latestConversationMessageId",
  "let at=xvi(this,ie,X),qe=at,",
  "catch(Y){if(i===hd.Auto",
];
const SUMMARY_REPLACEMENTS_424 = [
  SUMMARY_REPLACEMENTS_423[0],
  SUMMARY_REPLACEMENTS_423[1],
  SUMMARY_REPLACEMENTS_423[2],
  // 与原生外层重试相同（含取消判定谓词 Pg），撤销独立模型超窗重选或裁剪的分段。
  "catch(Y){if(__zsmUsed&&!Pg(Y,o.abortSignal)){__zsmFb=1;v=_,b=v.preservedEntries,x=k,T=LEe(x);continue}if(i===hd.Auto",
];
/* 独立压缩模型配置读取 hook：与阈值 hook 分离注入，互不改变对方的 prologue 字符串与历史还原表。
 * 读取同一份 autocompact.json 的 summaryModel 字段，mtime 缓存，异常回 null → 走会话主模型。 */
const SUMMARY_HOOK_START =
  "/* zcode-token-usage-statusbar compact model hook */\n" +
  ";(function(){try{var _mf=require('fs'),_mp=require('path'),_mh=require('os').homedir();";
const SUMMARY_HOOK_END =
  "var sm=_mc.v&&_mc.v.summaryModel;" +
  "if(!sm||typeof sm.providerId!=='string'||!sm.providerId||typeof sm.modelId!=='string'||!sm.modelId)return null;" +
  "var o={providerId:sm.providerId,modelId:sm.modelId};" +
  "if(typeof sm.reasoningLevel==='string'&&sm.reasoningLevel)o.reasoningLevel=sm.reasoningLevel;" +
  "return o;}catch(e2){return null}};}catch(e){}})();\n";
const SUMMARY_HOOK_READ = SUMMARY_HOOK_START +
  "var _md=_mp.join(_mh,'.zcode','zcode-token-usage-statusbar'),_mfile=_mp.join(_md,'autocompact.json')," +
  "_moff=_mp.join(_md,'.plugin-overlay-optout'),_mc={m:null,v:null};" +
  "globalThis." + SUMMARY_MARK + "=function(){try{if(_mf.existsSync(_moff))return null;var st=_mf.statSync(_mfile);";
// 原子替换可能沿用相同 mtime，还需核对文件身份和变更时间。
const SUMMARY_HOOK_PROLOGUE = SUMMARY_HOOK_READ +
  "var key=[st.mtimeMs,st.ctimeMs,st.ino,st.size].join(':');" +
  "if(key!==_mc.m){_mc.v=JSON.parse(_mf.readFileSync(_mfile,'utf8'));_mc.m=key;}" + SUMMARY_HOOK_END;
const SUMMARY_HOOK_PROLOGUE_V2 = SUMMARY_HOOK_READ +
  "if(st.mtimeMs!==_mc.m){_mc.v=JSON.parse(_mf.readFileSync(_mfile,'utf8'));_mc.m=st.mtimeMs;}" + SUMMARY_HOOK_END;
// 已装机旧串只供逆剥，首次读取失败时会错误缓存 mtime。
const SUMMARY_HOOK_PROLOGUE_V1 = SUMMARY_HOOK_START +
  "var _mfile=_mp.join(_mh,'.zcode','zcode-token-usage-statusbar','autocompact.json'),_mc={m:0,v:null};" +
  "globalThis." + SUMMARY_MARK + "=function(){try{var st=_mf.statSync(_mfile);" +
  "if(st.mtimeMs!==_mc.m){_mc.m=st.mtimeMs;try{_mc.v=JSON.parse(_mf.readFileSync(_mfile,'utf8'));}catch(e1){_mc.v=null;}}" + SUMMARY_HOOK_END;
const BACKUP_PREFIX = ".pre-acthreshold-";
const SENTINEL = "engine-patch.json";
/* 锚点/replacement 与已装 bundle 逐字节核对（完整锚点串全文件唯一，逐代实测；
 * bufferTokens 本身可作字段名出现在枚举串里，不作唯一性依据）。
 * `??Math.max(0,t-n)` 兜底必须有：hook 存在但返回空（配置缺失/损坏）时若直接返回
 * undefined，阈值判定会恒 false——那等于永远不压缩而不是回默认。 */
const anchorFor = (fn, dflt) => "n=" + fn + "(e.bufferTokens)??" + dflt + ";return Math.max(0,t-n)";
const replacementFor = (fn, dflt) => "n=" + fn + "(e.bufferTokens)??" + dflt +
  ";return (globalThis." + MARK + "&&globalThis." + MARK + "(t,n))??Math.max(0,t-n)";
/* 最新登记版本的锚点对；旧版本符号轮换见 ENGINE_TARGETS 各条目。 */
const ANCHOR = anchorFor("upe", "_si");
const REPLACEMENT = replacementFor("upe", "_si");

/* 阈值 hook 本体（PROLOGUE_BASE）：插入引擎文件头。优先级 enabled:false > thresholdPercent(30-99，
 * v194 起总窗口口径：引擎判定只认扣除输出预留后的有效窗口 eff，按 eff+21K 近似
 * 还原标称窗口计算并钳在 eff 内——设置 91 即原生按钮 91% 处触发) >
 * thresholdTokens(>=100000，v420 起；历史值 1000 的旧配置仍被消费但被钳到 100000)
 * > bufferTokens(>=0)；任何形式换算出的阈值统一地板
 * 1% effective——阈值被压到 0 会让每轮都触发压缩、rapid-refill 熔断中断用户 turn。
 * statSync 每轮决策一次 + mtime 缓存，改 JSON 下一轮即生效。 */
const PROLOGUE_BASE = PROLOGUE_PREFIX + "\n;(function(){try{var _zf=require(\"fs\"),_zp=require(\"path\"),_zh=require(\"os\").homedir();" +
  "var _ff=_zp.join(_zh,\".zcode\",\"zcode-token-usage-statusbar\",\"autocompact.json\"),_zc={m:0,v:null,bad:false};" +
  "globalThis." + MARK + "=function(eff){try{var st=_zf.statSync(_ff);" +
  "if(st.mtimeMs!==_zc.m){_zc.m=st.mtimeMs;try{_zc.v=JSON.parse(_zf.readFileSync(_ff,\"utf8\"));" +
  "_zc.bad=!_zc.v||typeof _zc.v!==\"object\"||Array.isArray(_zc.v);}catch(e2){_zc.bad=true;}}" +
  "if(_zc.bad||!_zc.v)return;var c=_zc.v,t;" +
  "if(c.enabled===false)return Number.MAX_SAFE_INTEGER;" +
  "if(isFinite(c.thresholdPercent))t=Math.min(eff,Math.floor((eff+21000)*(Math.min(99,Math.max(30,c.thresholdPercent))/100)));" +
  "else if(isFinite(c.thresholdTokens))t=Math.min(eff,Math.max(100000,c.thresholdTokens));" +
  "else if(isFinite(c.bufferTokens))t=eff-Math.min(Math.max(0,c.bufferTokens),Math.max(0,eff-1));" +
  "else return;" +
  "return Math.max(t,Math.floor(eff*0.01));}catch(e){}};}catch(e){}})();\n";

/* 请求抓包 hook（CAPTURE_PROLOGUE）：接在阈值 hook 之后，随同一条 prologue 注入。
 * 默认关闭——运行目录 req-capture.json 的 enabled===true 才记（配置 5 秒内最多重读一次，
 * 改 JSON 即生效；只有在引擎装上这段 hook 之前启动的会话进程抓不到）。
 *
 * 宿主发模型请求有两条路（4.0.0 引擎包 fetchHttpResponse，改宿主版本后要复核）：
 *   ① 没配代理、没配自定义证书：全局 fetch(url, {body: Buffer, headers: Headers, ...})
 *   ② 配了代理或自定义证书：node:http / node:https 的 request({method, headers, ...}, cb)
 *      再 req.end(Buffer)
 * 所以这里包两处：globalThis.fetch 与 node:http(s).request（后者在响应对象上包 end 收请求体）。
 * 只认 POST 且带 x-zcode-trace-id 归因头的请求（宿主只给模型请求加这组头）；只落 system 与
 * 工具 schema（SHA256 去重存 blobs/，上限 300 个）和消息条数/字符数，不落消息正文、请求头
 * 或任何凭据。requests.jsonl 超 512KB 只留最近 300 行。任何一步出错都静默放行原请求。
 * 消费端 zusage._read_req_capture 按 trace 归并到会话（近似，见该函数注释）。
 * requests.jsonl 的滚动是「读-改-写」：多个引擎子进程同时抓包时理论上可能互相覆盖丢一两行（追加本身是
 * 原子的，行很小），已知并接受——记录只用于展示，丢行不影响任何判定。
 * 模板里不写任何反斜杠转义（换行用 String.fromCharCode(10)）：\n 会被模板提前解开成真换行。 */
const CAPTURE_PROLOGUE = `
/* zcode-token-usage-statusbar request capture hook */
;(function(){try{
var _cf=require("fs"),_cp=require("path"),_ch=require("os").homedir(),_cc=require("crypto"),_NL=String.fromCharCode(10);
var _cd=_cp.join(_ch,".zcode","zcode-token-usage-statusbar"),_cj=_cp.join(_cd,"req-capture.json");
var _cx=_cp.join(_cd,"req-capture"),_cl=_cp.join(_cx,"requests.jsonl"),_cb=_cp.join(_cx,"blobs");
var _cs={m:-1,on:false,t:0};
function _cen(){var n=Date.now();if(n-_cs.t<5000)return _cs.on;_cs.t=n;
try{var st=_cf.statSync(_cj);if(st.mtimeMs!==_cs.m){_cs.m=st.mtimeMs;try{var v=JSON.parse(_cf.readFileSync(_cj,"utf8"));_cs.on=!!(v&&v.enabled===true);}catch(e){_cs.on=false;}}}catch(e){_cs.on=false;}
return _cs.on;}
function _zb(h,txt){try{_cf.mkdirSync(_cb,{recursive:true,mode:0o700});var f=_cp.join(_cb,h+".json");if(_cf.existsSync(f))return;_cf.writeFileSync(f,txt,{mode:0o600});
var fs=_cf.readdirSync(_cb);if(fs.length>300){var es=fs.map(function(x){var p=_cp.join(_cb,x);return {p:p,t:_cf.statSync(p).mtimeMs};}).sort(function(a,b){return a.t-b.t;});
for(var i=0;i<es.length-300;i++){try{_cf.unlinkSync(es[i].p);}catch(e2){}}}}catch(e){}}
function _zp(txt,tr,qs,st){try{if(txt.length>26214400)return;var j=JSON.parse(txt);if(!j||typeof j!=="object")return;
var sy=j.system==null?"":JSON.stringify(j.system),tl=j.tools==null?"":JSON.stringify(j.tools);if(!sy&&!tl)return;
var ms=Array.isArray(j.messages)?j.messages:[],mc=null;if(ms.length<20000){mc=0;for(var k=0;k<ms.length;k++){mc+=JSON.stringify(ms[k]).length;}}
var sh=sy?_cc.createHash("sha256").update(sy).digest("hex"):"",th=tl?_cc.createHash("sha256").update(tl).digest("hex"):"";
if(sy)_zb(sh,sy);if(tl)_zb(th,tl);
_cf.mkdirSync(_cx,{recursive:true,mode:0o700});
try{if(_cf.statSync(_cl).size>524288){var ls=_cf.readFileSync(_cl,"utf8").split(_NL);if(ls[ls.length-1]==="")ls.pop();_cf.writeFileSync(_cl,ls.slice(-300).join(_NL)+_NL,{mode:0o600});}}catch(e){}
_cf.appendFileSync(_cl,JSON.stringify({ts:Date.now(),trace:String(tr).slice(0,80),querySource:String(qs).slice(0,64),sessionType:String(st).slice(0,32),model:String(j.model||"").slice(0,120),systemHash:sh,toolsHash:th,systemChars:sy.length,toolsChars:tl.length,messages:ms.length,messageChars:mc})+_NL,{mode:0o600});
}catch(e){}}
function _hd(o,i,n){try{var h=o&&o.headers,k,v;
if(h){if(typeof h.get==="function"){v=h.get(n);if(v!=null)return String(v);}else if(typeof h==="object"){for(k in h){if(String(k).toLowerCase()===n){v=h[k];if(Array.isArray(v))v=v[0];if(v!=null)return String(v);}}}}
if(i&&typeof i.headers==="object"&&typeof i.headers.get==="function"){v=i.headers.get(n);if(v!=null)return String(v);}return "";}catch(e){return "";}}
function _zbody(b){if(typeof b==="string")return b;try{if(typeof Buffer==="undefined"||b==null)return null;
if(ArrayBuffer.isView(b))return Buffer.from(b.buffer,b.byteOffset||0,b.byteLength).toString("utf8");
if(Object.prototype.toString.call(b)==="[object ArrayBuffer]")return Buffer.from(b).toString("utf8");}catch(e){}return null;}
function _zd(fn){try{if(typeof setImmediate==="function"){var t=setImmediate(fn);if(t&&typeof t.unref==="function")t.unref();return;}}catch(e){}try{fn();}catch(e2){}}
function _zc(i,o){var m=String((o&&o.method)||(i&&i.method)||"GET").toUpperCase();if(m!=="POST")return;
var tr=_hd(o,i,"x-zcode-trace-id");if(!tr)return;
var qs=_hd(o,i,"x-zcode-query-source"),st=_hd(o,i,"x-zcode-session-type");
if(o&&o.body!=null){var sb=_zbody(o.body);if(sb!=null){_zd(function(){_zp(sb,tr,qs,st);});return;}}
if(i&&typeof i.clone==="function"){var p=i.clone().text();if(p&&typeof p.then==="function")p.then(function(t){_zp(t,tr,qs,st);},function(){});}}
function _zt(q,tr,qs,st){var oe=q.end,acc=[],tot=0;
q.end=function(c){try{var s2=_zbody(c);if(s2!=null){acc.push(s2);tot+=s2.length;}}catch(e){}
var r=oe.apply(this,arguments);try{if(acc.length&&tot<=26214400)_zd(function(){_zp(acc.join(""),tr,qs,st);});}catch(e){}return r;};}
function _zh(mod){try{if(!mod||typeof mod.request!=="function"||mod.request.__zc)return;var of=mod.request;
var wf=function(){var a=arguments,opts=null;try{var f=a[0];
if(f&&typeof f==="object"&&typeof f!=="function"&&!(typeof URL==="function"&&f instanceof URL))opts=f;
else if(f&&(typeof f==="string"||(typeof URL==="function"&&f instanceof URL))&&a[1]&&typeof a[1]==="object"&&typeof a[1]!=="function")opts=a[1];}catch(e){}
var r=of.apply(this,a);
try{if(opts&&_cen()){var tr=_hd(opts,null,"x-zcode-trace-id");
if(tr&&String(opts.method||"GET").toUpperCase()==="POST"&&r&&typeof r.end==="function")_zt(r,tr,_hd(opts,null,"x-zcode-query-source"),_hd(opts,null,"x-zcode-session-type"));}}catch(e){}
return r;};wf.__zc=1;mod.request=wf;}catch(e){}}
try{_zh(require("node:http"));_zh(require("node:https"));}catch(e){}
var _of=globalThis.fetch;if(typeof _of==="function")globalThis.fetch=function(i,o){try{if(_cen())_zc(i,o);}catch(e){}return _of.apply(this,arguments);};
}catch(e){}})();
`;
/* 上一版抓包 hook（2026-11-27 22:05 装进本机引擎：0644 权限、同步解析、消息过多时 messageChars 写 0）：只给当时的
 * 开发机原位换装用，没有随任何版本发布。文本必须逐字节保留。 */
const CAPTURE_PROLOGUE_V2 = `
/* zcode-token-usage-statusbar request capture hook */
;(function(){try{
var _cf=require("fs"),_cp=require("path"),_ch=require("os").homedir(),_cc=require("crypto"),_NL=String.fromCharCode(10);
var _cd=_cp.join(_ch,".zcode","zcode-token-usage-statusbar"),_cj=_cp.join(_cd,"req-capture.json");
var _cx=_cp.join(_cd,"req-capture"),_cl=_cp.join(_cx,"requests.jsonl"),_cb=_cp.join(_cx,"blobs");
var _cs={m:-1,on:false,t:0};
function _cen(){var n=Date.now();if(n-_cs.t<5000)return _cs.on;_cs.t=n;
try{var st=_cf.statSync(_cj);if(st.mtimeMs!==_cs.m){_cs.m=st.mtimeMs;try{var v=JSON.parse(_cf.readFileSync(_cj,"utf8"));_cs.on=!!(v&&v.enabled===true);}catch(e){_cs.on=false;}}}catch(e){_cs.on=false;}
return _cs.on;}
function _zb(h,txt){try{_cf.mkdirSync(_cb,{recursive:true});var f=_cp.join(_cb,h+".json");if(_cf.existsSync(f))return;_cf.writeFileSync(f,txt);
var fs=_cf.readdirSync(_cb);if(fs.length>300){var es=fs.map(function(x){var p=_cp.join(_cb,x);return {p:p,t:_cf.statSync(p).mtimeMs};}).sort(function(a,b){return a.t-b.t;});
for(var i=0;i<es.length-300;i++){try{_cf.unlinkSync(es[i].p);}catch(e2){}}}}catch(e){}}
function _zp(txt,tr,qs,st){try{if(txt.length>26214400)return;var j=JSON.parse(txt);if(!j||typeof j!=="object")return;
var sy=j.system==null?"":JSON.stringify(j.system),tl=j.tools==null?"":JSON.stringify(j.tools);if(!sy&&!tl)return;
var ms=Array.isArray(j.messages)?j.messages:[],mc=0;if(ms.length<20000){for(var k=0;k<ms.length;k++){mc+=JSON.stringify(ms[k]).length;}}
var sh=sy?_cc.createHash("sha256").update(sy).digest("hex"):"",th=tl?_cc.createHash("sha256").update(tl).digest("hex"):"";
if(sy)_zb(sh,sy);if(tl)_zb(th,tl);
_cf.mkdirSync(_cx,{recursive:true});
try{if(_cf.statSync(_cl).size>524288){var ls=_cf.readFileSync(_cl,"utf8").split(_NL);if(ls[ls.length-1]==="")ls.pop();_cf.writeFileSync(_cl,ls.slice(-300).join(_NL)+_NL);}}catch(e){}
_cf.appendFileSync(_cl,JSON.stringify({ts:Date.now(),trace:String(tr).slice(0,80),querySource:String(qs).slice(0,64),sessionType:String(st).slice(0,32),model:String(j.model||"").slice(0,120),systemHash:sh,toolsHash:th,systemChars:sy.length,toolsChars:tl.length,messages:ms.length,messageChars:mc})+_NL);
}catch(e){}}
function _hd(o,i,n){try{var h=o&&o.headers,k,v;
if(h){if(typeof h.get==="function"){v=h.get(n);if(v!=null)return String(v);}else if(typeof h==="object"){for(k in h){if(String(k).toLowerCase()===n){v=h[k];if(Array.isArray(v))v=v[0];if(v!=null)return String(v);}}}}
if(i&&typeof i.headers==="object"&&typeof i.headers.get==="function"){v=i.headers.get(n);if(v!=null)return String(v);}return "";}catch(e){return "";}}
function _zbody(b){if(typeof b==="string")return b;try{if(typeof Buffer==="undefined"||b==null)return null;
if(ArrayBuffer.isView(b))return Buffer.from(b.buffer,b.byteOffset||0,b.byteLength).toString("utf8");
if(Object.prototype.toString.call(b)==="[object ArrayBuffer]")return Buffer.from(b).toString("utf8");}catch(e){}return null;}
function _zc(i,o){var m=String((o&&o.method)||(i&&i.method)||"GET").toUpperCase();if(m!=="POST")return;
var tr=_hd(o,i,"x-zcode-trace-id");if(!tr)return;
var qs=_hd(o,i,"x-zcode-query-source"),st=_hd(o,i,"x-zcode-session-type");
if(o&&o.body!=null){var sb=_zbody(o.body);if(sb!=null){_zp(sb,tr,qs,st);return;}}
if(i&&typeof i.clone==="function"){var p=i.clone().text();if(p&&typeof p.then==="function")p.then(function(t){_zp(t,tr,qs,st);},function(){});}}
function _zt(q,tr,qs,st){var oe=q.end,acc=[],tot=0;
q.end=function(c){try{var s2=_zbody(c);if(s2!=null){acc.push(s2);tot+=s2.length;}}catch(e){}
var r=oe.apply(this,arguments);try{if(acc.length&&tot<=26214400)_zp(acc.join(""),tr,qs,st);}catch(e){}return r;};}
function _zh(mod){try{if(!mod||typeof mod.request!=="function"||mod.request.__zc)return;var of=mod.request;
var wf=function(){var a=arguments,opts=null;try{var f=a[0];
if(f&&typeof f==="object"&&typeof f!=="function"&&!(typeof URL==="function"&&f instanceof URL))opts=f;
else if(f&&(typeof f==="string"||(typeof URL==="function"&&f instanceof URL))&&a[1]&&typeof a[1]==="object"&&typeof a[1]!=="function")opts=a[1];}catch(e){}
var r=of.apply(this,a);
try{if(opts&&_cen()){var tr=_hd(opts,null,"x-zcode-trace-id");
if(tr&&String(opts.method||"GET").toUpperCase()==="POST"&&r&&typeof r.end==="function")_zt(r,tr,_hd(opts,null,"x-zcode-query-source"),_hd(opts,null,"x-zcode-session-type"));}}catch(e){}
return r;};wf.__zc=1;mod.request=wf;}catch(e){}}
try{_zh(require("node:http"));_zh(require("node:https"));}catch(e){}
var _of=globalThis.fetch;if(typeof _of==="function")globalThis.fetch=function(i,o){try{if(_cen())_zc(i,o);}catch(e){}return _of.apply(this,arguments);};
}catch(e){}})();
`;
const PROLOGUE = PROLOGUE_BASE + CAPTURE_PROLOGUE;
const PROLOGUE_CAP_V2 = PROLOGUE_BASE + CAPTURE_PROLOGUE_V2;   // 旧装机形态：阈值 hook + 上一版抓包 hook


/* 历史装机 hook 本体，仅供已打补丁引擎的原位迁移与还原匹配；由新串程序化推导并
 * 守卫漂移——将来再改 prologue 时按同款模式滚动：每个历史值段各留一条替换对。
 * V1 = v194 前装机（eff×pct 口径 + tokens 地板 1000）；V2 = v194 起装机面
 * （总窗口口径 + tokens 地板 1000）；当前 PROLOGUE = tokens 地板 100000（v420）。 */
const PROLOGUE_V1 = (() => {
  const NEW_PCT = "t=Math.min(eff,Math.floor((eff+21000)*(Math.min(99,Math.max(30,c.thresholdPercent))/100)));";
  const OLD_PCT = "t=Math.floor(eff*(Math.min(99,Math.max(10,c.thresholdPercent))/100));";
  const NEW_TOK = "Math.max(100000,c.thresholdTokens)";
  const OLD_TOK = "Math.max(1000,c.thresholdTokens)";
  if (!PROLOGUE_BASE.includes(NEW_PCT) || !PROLOGUE_BASE.includes(NEW_TOK)) throw new Error("prologue segments drifted; roll PROLOGUE_V1/V2 forward");
  return PROLOGUE_BASE.replace(NEW_PCT, OLD_PCT).replace(NEW_TOK, OLD_TOK);
})();
const PROLOGUE_V2 = (() => {
  const NEW_TOK = "Math.max(100000,c.thresholdTokens)";
  const OLD_TOK = "Math.max(1000,c.thresholdTokens)";
  if (!PROLOGUE_BASE.includes(NEW_TOK)) throw new Error("prologue tokens segment drifted; roll PROLOGUE_V2 forward");
  return PROLOGUE_BASE.replace(NEW_TOK, OLD_TOK);
})();

/* 登记表：客户端升级后引擎字节变化，必须实测新 SHA 并在此补条目（renderer_bridge
 * HOST_TARGETS 同款维护模型）；表外版本拒绝补丁并明示，绝不盲打。滚动 ANCHOR/REPLACEMENT
 * 到新版本时，旧条目必须同步改为 anchorFor/replacementFor 显式字面量——只有表首条目
 * 允许引用常量，否则旧条目会静默继承新版本锚点（tests/engine-patch.test.cjs 锁表守护）。
 * sha 未登记但桌面 build 前缀匹配登记条目时，按锚点串全文件唯一命中兜底注入（锚点是
 * 完整代码表达式，结构验证替代指纹预检，与 renderer_bridge derive 同哲学）；锚点
 * 不在/多处仍拒绝并明示，等登记跟上。 */
const ENGINE_TARGETS = [
  {
    build: "4.2.4",
    engineSha256: "7da17e0bda9fbe01430daaf5309230af15db60b91345c7dd3dbd0e195cd6f47c",
    // 阈值判定符号与 4.2.3 相同（upe/_si，锚点全文件唯一）；写显式字面量，不引用 ANCHOR/REPLACEMENT 常量
    anchor: anchorFor("upe", "_si"),
    replacement: replacementFor("upe", "_si"),
    prologue: PROLOGUE,
    summary: {
      anchors: SUMMARY_ANCHORS_424,
      replacements: SUMMARY_REPLACEMENTS_424,
      prologue: SUMMARY_HOOK_PROLOGUE,
    },
  },
  {
    build: "4.2.3",
    engineSha256: "b04eb5222ba56c2819f5753852b7c0c622f78e093d5ddc6f9cb9b0950d72a097",
    anchor: anchorFor("upe", "_si"),
    replacement: replacementFor("upe", "_si"),
    prologue: PROLOGUE,
    summary: {
      anchors: SUMMARY_ANCHORS_423,
      replacements: SUMMARY_REPLACEMENTS_423,
      prologue: SUMMARY_HOOK_PROLOGUE,
    },
  },
  {
    build: "4.2.1",
    engineSha256: "9241ffb15cec3daeea518936fe6ce9d64fb9963b51b9c6c9f006a3773eeb0f31",
    anchor: anchorFor("rpe", "sii"),
    replacement: replacementFor("rpe", "sii"),
    prologue: PROLOGUE,
    summary: {
      anchors: SUMMARY_ANCHORS,
      replacements: SUMMARY_REPLACEMENTS,
      prologue: SUMMARY_HOOK_PROLOGUE,
      legacyPrologues: [SUMMARY_HOOK_PROLOGUE_V1, SUMMARY_HOOK_PROLOGUE_V2],
      legacy: [SUMMARY_LEGACY_REPLACEMENTS_V1, SUMMARY_LEGACY_REPLACEMENTS_V2],
    },
  },
  {
    build: "4.2.0",
    engineSha256: "cef22d5b7c8fd5dcc068a6638fe1c588b07c65a1e84b75565d5b221569357c9b",
    anchor: anchorFor("Mde", "zni"),
    replacement: replacementFor("Mde", "zni"),
    prologue: PROLOGUE,
  },
  {
    build: "4.1.2",
    engineSha256: "4d21a0e0fce9d961c80de5f11045cf56d7ccc890aae76f513f3437901e284b1d",
    anchor: anchorFor("Xue", "XYo"),
    replacement: replacementFor("Xue", "XYo"),
    prologue: PROLOGUE,
  },
  {
    build: "4.0.0",
    engineSha256: "0de95ddd65d7712a3beeccc8ee6de53ea0ce96338eb427e52b2717ba2f3afe19",
    anchor: anchorFor("$ue", "fZo"),
    replacement: replacementFor("$ue", "fZo"),
    prologue: PROLOGUE,
  },
  {
    build: "3.19.1",
    engineSha256: "4b90ae046753be9f5ba63dee14b8fd2cdb07b5540e9bfe348ba127504b8cf8da",
    anchor: anchorFor("Uue", "KKo"),
    replacement: replacementFor("Uue", "KKo"),
    prologue: PROLOGUE,
  },
  {
    build: "3.19.0",
    engineSha256: "6b84e928d9258fe020c6ab8c75fa2c123b0cd658fe43c0ce141a13df677fb0ea",
    anchor: anchorFor("Hue", "xZo"),
    replacement: replacementFor("Hue", "xZo"),
    prologue: PROLOGUE,
  },
  {
    build: "3.18.2",
    engineSha256: "08726b5ef69e1e9072828baa4656713cb3aac93bb096938681278c5600312b2c",
    anchor: anchorFor("iTe", "PWo"),
    replacement: replacementFor("iTe", "PWo"),
    prologue: PROLOGUE,
  },
  {
    build: "3.18.1",
    engineSha256: "666f9c5a0a566eb8cbb906625e219aa2657e9f6a0e0ea8a73471fabdc54110b6",
    anchor: anchorFor("oTe", "vWo"),
    replacement: replacementFor("oTe", "vWo"),
    prologue: PROLOGUE,
  },
  {
    build: "3.18.0",
    engineSha256: "26785f28ab8fb9f8b0f3821f2bf71d294f4d0b8bf28108785292f86c7e14090d",
    anchor: anchorFor("nTe", "K9o"),
    replacement: replacementFor("nTe", "K9o"),
    prologue: PROLOGUE,
  },
  {
    build: "3.17.2",
    engineSha256: "d9afd58d694f98a5279bf548cdc7646413c125762e86730605a6071f9e0346d6",
    anchor: anchorFor("cke", "jBo"),
    replacement: replacementFor("cke", "jBo"),
    prologue: PROLOGUE,
  },
  {
    build: "3.17.1",
    engineSha256: "9afd565a104d660259e6bdeeaa5cb8abc74a908559e21aa3c5f6a06f2a9da6c6",
    anchor: anchorFor("ake", "DBo"),
    replacement: replacementFor("ake", "DBo"),
    prologue: PROLOGUE,
  },
];

function resolveEnginePath(resourcesPath) {
  const candidates = [
    path.join(resourcesPath, "glm", "zcode.cjs"),
    path.join(resourcesPath, "glm", process.platform + "-" + process.arch, "zcode.cjs"),
  ];
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p; } catch (e) { /* 换下一布局 */ }
  }
  return null;
}

function sha256hex(buf) { return createHash("sha256").update(buf).digest("hex"); }

/* 同目录临时文件 + rename 原子替换；Windows 下引擎被运行中的 agent 子进程占用时
 * rename 抛 EPERM/EBUSY，由调用方降级为 busy 待重启态，不阻塞主进程启动。 */
function atomicWrite(file, content) {
  let mode = 0o644;
  try { mode = fs.statSync(file).mode & 0o777; } catch (e) { /* 新文件用默认 */ }
  const tmp = file + ".zusage-tmp-" + process.pid;
  try {
    fs.writeFileSync(tmp, content, { mode });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* tmp 已不存在 */ }
    throw e;
  }
}

const STRICT_PREFIX = /^(#![^\n]*\n)?[ \t]*"use strict";/;
function insertPrologue(text, prologue) {
  // 指令序言必须在最前：插到 shebang 与 "use strict"; 之后，保持引擎严格模式不退化
  const m = text.match(STRICT_PREFIX);
  if (!m) return null;
  return text.slice(0, m[0].length) + "\n" + prologue + text.slice(m[0].length);
}

function buildPatchedSource(text, target) {
  const count = text.split(target.anchor).length - 1;
  if (count !== 1) return { error: "anchor_count_" + count };
  // 函数式替换：replacement/prologue 是 JS 源码，压缩标识符常带 $（$$、$&、$1…），
  // 字符串替换串会把这些当替换模式展开——插入体必须逐字节原样
  const output = insertPrologue(text.replace(target.anchor, () => target.replacement), target.prologue);
  if (output == null) return { error: "strict_prefix_missing" };
  return { output };
}

function hasSummaryMarkers(text) {
  return text.includes("zcode-token-usage-statusbar compact model hook") || text.includes(SUMMARY_MARK) ||
    text.includes("__zsmFb") || text.includes("__zsl0") || text.includes("__zsmUsed") || text.includes("__zoriginW");
}
function matchSummaryGeneration(text, reps) {
  return reps.every((rep) => text.split(rep).length === 2);
}
/* 正向：只使用目标条目的当前代，全部锚点必须各命中一次。 */
function applySummaryPatchToText(text, summary) {
  if (hasSummaryMarkers(text)) return { error: "summary_already_patched" };
  let out = insertPrologue(text, summary.prologue);
  if (out == null) return { error: "summary_prologue_insert_failed" };
  for (const [i, anchor] of summary.anchors.entries()) {
    if (out.split(anchor).length !== 2) return { error: "summary_anchor_" + i + "_count" };
    out = out.replace(anchor, () => summary.replacements[i]);
  }
  return { output: out };
}
/* 反向：仅接受原插入位置的 hook 和完整同代替换体。 */
function stripSummaryPatchFromText(text, summary) {
  if (!hasSummaryMarkers(text)) return { output: text, stripped: false };
  const prefix = text.match(STRICT_PREFIX);
  const prologue = summary && prefix && [summary.prologue, ...(summary.legacyPrologues || [])]
    .find((p) => text.startsWith("\n" + p, prefix[0].length));
  if (!prologue) return { error: "summary_reverse_incomplete" };
  const gen = [summary.replacements, ...(summary.legacy || [])].find((reps) => matchSummaryGeneration(text, reps));
  if (!gen) return { error: "summary_reverse_incomplete" };
  let out = text.replace("\n" + prologue, "");
  for (const [i, anchor] of summary.anchors.entries()) out = out.replace(gen[i], () => anchor);
  if (hasSummaryMarkers(out)) return { error: "summary_reverse_residual" };
  return { output: out, stripped: true };
}

function hasCaptureMarkers(text) {
  return text.includes("zcode-token-usage-statusbar request capture hook") || text.includes("function _cen(){var n=Date.now();if(n-_cs.t");
}

/* 升级与卸载共用同一逆操作。阈值替换体只标识补丁格式，不证明原版 SHA。 */
function stripEnginePatches(text) {
  if (!text.includes(MARK) && !text.includes(PROLOGUE_PREFIX)) {
    if (hasCaptureMarkers(text)) return { error: "restore_incomplete" };
    if (!hasSummaryMarkers(text)) return null;
    // 只剩摘要补丁：没有阈值替换体可定位版本，剥离后须重新按原版指纹选条目。
    for (const { summary } of ENGINE_TARGETS) {
      if (!summary) continue;
      const restored = stripSummaryPatchFromText(text, summary);
      if (!restored.error) return restored;
    }
    return { error: "summary_reverse_incomplete" };
  }
  /* 阈值替换体相同的不同 build（4.2.4 与 4.2.3 都是 upe/_si）靠摘要代区分：命中同一替换体的条目逐个试逆剥，
   * 谁能完整剥下摘要补丁就是谁。只认表首会让仍在旧 build 上、已装旧代摘要钩子的引擎判 patched_inconsistent、
   * 还原永久失败（4.2.3 用户升级到带 4.2.4 条目的模块即中招）。 */
  const candidates = ENGINE_TARGETS.filter((t) => text.includes(t.replacement));
  if (!candidates.length) return { error: "restore_pattern_missing" };
  let target = null, stripped = null;
  for (const cand of candidates) {
    const tried = stripSummaryPatchFromText(text, cand.summary);
    if (!tried.error) { target = cand; stripped = tried; break; }
    if (!stripped) stripped = tried;   // 全部剥不下时回报首个错误
  }
  if (!target) return stripped;
  const src = stripped.output;
  // CAP_V2 和当前版本都包含 BASE，长串优先。
  const prefix = src.match(STRICT_PREFIX);
  const pro = prefix && [target.prologue, PROLOGUE_CAP_V2, PROLOGUE_BASE, PROLOGUE_V1, PROLOGUE_V2]
    .find((p) => src.startsWith("\n" + p, prefix[0].length));
  if (!pro) return { error: "restore_pattern_missing" };
  const output = src.replace("\n" + pro, "").replace(target.replacement, () => target.anchor);
  // 完整阈值头以 BASE 开头，后半段损坏时不能误判为只有 BASE 的旧代。
  if (output.includes(MARK) || output.includes(PROLOGUE_PREFIX) || hasCaptureMarkers(output)) {
    return { error: "restore_incomplete" };
  }
  return { output, target };
}

// 目录和保存按相同原值匹配，去空白可能把用户确认的服务商变成另一家。
function validModelId(id, provider = false) {
  return typeof id === "string" && id.length > 0 && id.length <= 200 && !/\s/.test(id) && (provider || !id.includes('"'));
}

/* 思考档位可省略：缺省由宿主按模型默认处理；有档位配置时仅校验显式档位，绝不回填默认档。 */
function normalizeSummaryModel(value, catalog) {
  if (value == null || value === "") return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("summary model must be an object or null");
  const { providerId, modelId } = value;
  if (!validModelId(providerId, true) || !validModelId(modelId)) throw new Error("invalid summary model identity");
  let reasoningLevel = typeof value.reasoningLevel === "string" ? value.reasoningLevel.trim() : "";
  if (reasoningLevel.length > 60 || /[\s"\\]/.test(reasoningLevel)) reasoningLevel = "";
  if (catalog != null) {
    const found = catalog.find((m) => m.providerId === providerId && m.modelId === modelId);
    if (!found) throw new Error("summary model not in host catalog");
    if (reasoningLevel && !found.levels?.includes(reasoningLevel)) {
      throw new Error("summary reasoning level not supported");
    }
  }
  const out = { providerId, modelId };
  if (reasoningLevel) out.reasoningLevel = reasoningLevel;
  return out;
}

function mergePlain(base, over) {
  if (base == null || typeof base !== "object" || Array.isArray(base)) base = {};
  if (over == null || typeof over !== "object" || Array.isArray(over)) return base;
  const out = Object.assign({}, base);
  for (const k of Object.keys(over)) {
    const v = over[k];
    if (v !== null && typeof v === "object" && !Array.isArray(v)) out[k] = mergePlain(out[k], v);
    else if (v === undefined) { /* 未提供的叶子保留基线 */ }
    else out[k] = v;
  }
  return out;
}
function normBaseUrl(u) {
  try {
    const s = new URL(String(u || ""));
    return (s.protocol.toLowerCase() + "//" + s.host.toLowerCase() + s.pathname.replace(/\/+$/, "")).toLowerCase();
  } catch (e) { return String(u || "").replace(/\/+$/, "").toLowerCase(); }
}
function ruleMatch(pattern, value, ignoreCase) {
  try { return new RegExp("^(?:" + pattern + ")$", ignoreCase ? "i" : "").test(String(value == null ? "" : value)); }
  catch (e) { return false; }
}
/* 严格复刻宿主 packages/provider ModelConfigRules.resolve 的合并顺序，只读本地元数据（不碰凭据）。 */
function readCompactModelCatalog(opts) {
  const o = opts || {};
  const fsMod = o.fs || fs, pathMod = o.path || path;
  const env = o.env || process.env;
  const home = o.home || env.ZCODE_DESKTOP_HOME_DIR || require("os").homedir();
  function readCatalogJson(file) {
    try {
      const data = JSON.parse(fsMod.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      if (data && typeof data === "object" && !Array.isArray(data)) return data;
    } catch (e) {
      if (e && e.code === "ENOENT") return {};
    }
    // 不透传路径或 JSON 片段；抛出后调用方不会用残缺目录覆盖上次快照。
    throw new Error("unable to read host model catalog");
  }
  // 与 resolveHostQuotaPaths 一致：setting 固定在桌面 home，不跟随数据目录迁移。
  const setting = readCatalogJson(o.settingPath || pathMod.join(home, ".zcode", "v2", "setting.json"));
  const dir = typeof setting.dataBaseDir === "string" ? setting.dataBaseDir.trim() : "";
  const { resolveQuotaPaths } = require("./quota-client.cjs");
  const { customCfgPath, builtinCfgPath } = resolveQuotaPaths({
    env, defaultHome: home, desktopHome: home, pathImpl: o.path,
    dataBaseDir: o.dataBaseDir || (/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(dir) ? dir : undefined),
    customCfgPath: o.personalCfgPath || (o.v2Dir && pathMod.join(o.v2Dir, "provider_config.json")),
    builtinCfgPath: o.builtinCfgPath,
  });
  const personal = readCatalogJson(customCfgPath);
  const builtin = readCatalogJson(builtinCfgPath || pathMod.join(o.resourcesPath || process.resourcesPath || "", "config", "provider", "zcode-builtin.json"));
  const pc = personal.config || {}, bc = builtin.config || {};
  const bmc = bc.modelConfigRules || {}, pmc = pc.modelConfigRules || {};
  const rules = [];
  for (const [key, type] of [["modelRules", "model"], ["modelApiRules", "model-api"], ["providerSiteRules", "provider-site"], ["templateModelRules", "template-model"], ["builtinProviderModelRules", "provider-model"]]) {
    for (const r of (Array.isArray(bmc[key]) ? bmc[key] : [])) rules.push({ type, r });
  }
  for (const [key, type] of [["providerModelRules", "provider-model"], ["manualProviderModelRules", "manual-provider-model"]]) {
    for (const r of (Array.isArray(pmc[key]) ? pmc[key] : [])) rules.push({ type, r });
  }
  const bProvRules = ((bc.providerConfigRules || {}).providerRules) || [];
  const pProvRules = ((pc.providerConfigRules || {}).providerRules) || [];
  const bById = new Map(), pById = new Map();
  for (const r of bProvRules) if (r && r.providerId) bById.set(r.providerId, r);
  for (const r of pProvRules) if (r && r.providerId) pById.set(r.providerId, r);
  const connSel = setting.providerFamilyConnectionSelections || {};
  const order = [];
  for (const id of (Array.isArray(pc.providerOrder) ? pc.providerOrder : [])) if (!order.includes(id)) order.push(id);
  for (const r of pProvRules.concat(bProvRules)) if (r && r.providerId && !order.includes(r.providerId)) order.push(r.providerId);
  function accountAllowed(pid) {
    const m = /^account:(bigmodel|zai)-(.+)$/.exec(pid);
    if (!m) return true;
    // 与宿主团队选择口径一致：新式团队缺组织或项目时走个人链，不回读过期团队。
    const family = m[1], choice = connSel[family] || {}, kind = m[2];
    if (choice.kind === "team-coding-plan") {
      if (String(choice.organizationId || "").trim() && String(choice.projectId || "").trim()) return kind === choice.kind;
    } else {
      const legacy = String(setting.modelProviderFamilySelectedKeys?.[family] || "").trim();
      const prefix = "team-plan:builtin:" + family + "-coding-plan:";
      if (legacy.startsWith(prefix)) {
        const parts = legacy.slice(prefix.length).split(":");
        try {
          if (parts.length === 3 && decodeURIComponent(parts[1]) && decodeURIComponent(parts[2])) return kind === "team-coding-plan";
        } catch (e) { /* 无效旧键按未选团队处理 */ }
      }
    }
    const sel = choice.kind === "team-coding-plan" ? "individual-coding-plan" : choice.kind || "individual-coding-plan";
    return kind === sel || (kind === "offpeak-idle-plan" || kind === "highspeed-card") && sel === "individual-coding-plan";
  }
  const out = [];
  for (const pid of order) {
    if (!validModelId(pid, true) || !accountAllowed(pid)) continue;
    const pr = pById.get(pid), br = bById.get(pid);
    if (!pr && !(br && /^account:(bigmodel|zai)-/.test(pid))) continue;
    const cfg = mergePlain((br && br.config) || {}, (pr && pr.config) || {});
    const tid = (pr && pr.templateId) || (br && br.templateId);
    const enabled = pr ? pr.enabled !== false : true;
    if (!enabled) continue;
    const pname = (pr && pr.providerName) || (br && br.providerName) || pid;
    const apiType = cfg.api && cfg.api.type, baseUrl = cfg.api && cfg.api.baseUrl;
    const builtinIds = Array.isArray(cfg.builtinModelIds) ? cfg.builtinModelIds : [];
    const personalIds = (Array.isArray(cfg.personalModelIds) ? cfg.personalModelIds : []).filter((m) => !builtinIds.includes(m));
    const ids = Array.from(new Set(builtinIds.concat(personalIds).concat(Array.isArray(cfg.modelOrder) ? cfg.modelOrder : [])))
      .filter((m) => validModelId(m));
    for (const mid of ids) {
      let mc = {};
      for (const { type, r } of rules) {
        if (type === "provider-model" || type === "manual-provider-model") {
          if (r.providerId !== pid || r.modelId !== mid) continue;
        } else if (type === "template-model") {
          if (!tid || r.templateId !== tid || r.modelId !== mid) continue;
        } else {
          if (!ruleMatch(r.modelMatch, mid, true)) continue;
          if ((type === "model-api" || type === "provider-site") && r.apiTypeMatch !== undefined && !ruleMatch(r.apiTypeMatch, apiType, false)) continue;
          if (type === "provider-site" && !ruleMatch(r.baseUrlMatch, normBaseUrl(baseUrl), false)) continue;
        }
        mc = mergePlain(mc, r.config);
      }
      if (mc.enabled !== true) continue;
      const spec = mc.optionSpecs && mc.optionSpecs.reasoningLevel;
      const levels = spec && Array.isArray(spec.values) ? spec.values.filter((v) => typeof v === "string" && v) : [];
      /* 无思考档位配置的模型同样可选；levels 为空只表示界面不提供档位选择。 */
      out.push({
        providerId: pid, modelId: mid, providerName: String(pname || pid),
        levels, defaultLevel: levels.length ? levels[levels.length - 1] : "",
        contextWindow: mc.properties && Number(mc.properties.contextWindow) || 0,
      });
    }
  }
  return out;
}

function createEnginePatcher(opts) {
  const log = opts.log || (() => { });
  // 旧桥热换时未传 configDir；从插件目录加载时与引擎共用用户配置，外部独立实例仍使用指定运行目录。
  const configDir = opts.configDir || (opts.runtime === __dirname
    ? path.join(require("os").homedir(), ".zcode", "zcode-token-usage-statusbar") : opts.runtime);
  const configPath = path.join(configDir, "autocompact.json");
  const sentinelPath = path.join(opts.runtime, SENTINEL);
  // st 缓存最近一次真实执行结果，status() 只读它——pushPluginState 高频调用零读盘
  const st = { enabled: false, state: "off", build: null, engineSha256: null, drifted: null, lastError: null };

  const set = (state, lastError, extra) => {
    st.state = state;
    st.lastError = lastError || null;
    if (extra) for (const k of Object.keys(extra)) st[k] = extra[k];
    if (state === "off" || state === "unsupported_build" || state === "engine_missing") st.build = extra && extra.build || null;
    // drifted 只在 unsupported_build 下有意义（issue #191），其它状态一律清掉防跨调用残留
    st.drifted = state === "unsupported_build" && extra && extra.drifted || null;
    if (lastError) log(state + ": " + lastError);
    return state;
  };

  function readJson(file, strict = false) {
    try {
      const d = JSON.parse(fs.readFileSync(file, "utf8"));
      if (d && typeof d === "object" && !Array.isArray(d)) return d;
      if (strict) throw new Error("invalid autocompact config");
    } catch (e) {
      if (strict && e.code !== "ENOENT") throw e;
    }
    return null;
  }
  function readSentinel() { return readJson(sentinelPath); }
  function writeSentinel(d) {
    try { atomicWrite(sentinelPath, Buffer.from(JSON.stringify(d, null, 2) + "\n", "utf8")); }
    catch (e) { log("sentinel write failed: " + e.message); }
  }

  function writeRestored(enginePath, original) {
    try { atomicWrite(enginePath, Buffer.from(original, "utf8")); } catch (e) {
      const busy = e && (e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES");
      return set(busy ? "busy" : "error", e.message);
    }
    writeSentinel({ patched: false });
    log("patch restored");
    return null;
  }

  // enabled / state 只描述阈值；摘要能力、实际落盘和用户选模是三件事。
  function reconcile(threshold, wantSummary) {
    st.enabled = threshold;
    st.summaryModelInstalled = false;
    st.summaryModelSupported = false;
    st.summaryModelError = null;
    const enginePath = resolveEnginePath(opts.resourcesPath);
    if (!enginePath) return set("engine_missing", "glm/zcode.cjs not found under resources");
    let content;
    try { content = fs.readFileSync(enginePath); } catch (e) { return set("engine_missing", e.message); }
    const text = content.toString("utf8");
    // 已装阈值可能来自同 build 锚点兜底。只在内存中还原，和首次安装共用原版指纹门槛。
    const installed = stripEnginePatches(text);
    if (installed && installed.error) return set("error", threshold ? "patched_inconsistent" : installed.error);
    const original = installed ? installed.output : text;
    const sha = sha256hex(installed ? original : content);
    st.engineSha256 = sha;
    const exact = ENGINE_TARGETS.find((t) => t.engineSha256 === sha);
    let target = exact || (installed && installed.target);
    if (exact && exact.summary) {
      // 已完整逆剥且原版指纹通过。写引擎若失败，仍允许清空已有模型。
      st.summaryModelSupported = true;
      st.summaryModelInstalled = !!installed && hasSummaryMarkers(text);
      if (!threshold && wantSummary === undefined) {
        try { wantSummary = !!normalizeSummaryModel(readJson(configPath, true)?.summaryModel, null); }
        catch (e) {
          // 配置暂不可读不等于已切回跟随会话：保留原有摘要钩子，但不新增。
          log("summary config unavailable; keeping installed selection hook");
          wantSummary = st.summaryModelInstalled;
        }
      }
    }
    if (!threshold && !(wantSummary && exact && exact.summary)) {
      // 不选模型时也要允许首次选择，但不写入任何 hook。漂移版本仅剥除已识别的补丁。
      if (installed) {
        const failure = writeRestored(enginePath, original);
        if (failure) return failure;
      } else if (readSentinel()?.patched) writeSentinel({ patched: false });
      return set("off", null, { summaryModelInstalled: false });
    }
    if (!target) {
      /* issue #191：桌面 build 仍在登记表（如 3.17.2.9661 匹配 3.17.2）而引擎 sha 脱钩，
       * =引擎文件被供应商/CLI 侧单独热更，与"全新桌面版本"区分开供 ⚙ 面板明示。
       * 前缀匹配按点分界，"3.17.20" 不得误配 "3.17.2"。
       * 同 build 字节漂移兜底：判定区混淆符号未轮换时锚点串全文件唯一命中，按该
       * 条目注入——字节手术点与登记版本一致，结构验证替代指纹预检；符号已轮换
       * （锚点不在/多处）仍 fail-closed 明示，等待登记。 */
      const dv = typeof opts.appVersion === "string" ? opts.appVersion : "";
      const drift = ENGINE_TARGETS.find((t) => t.build && (dv === t.build || dv.startsWith(t.build + ".")));
      if (drift && original.split(drift.anchor).length - 1 === 1) {
        target = drift;
      } else {
        // 只剩完整摘要且无法安装阈值：仅卸载已识别的摘要，不给未知版本打补丁。
        if (installed && installed.stripped) {
          const failure = writeRestored(enginePath, original);
          if (failure) return failure;
        }
        return set("unsupported_build", "engine sha " + sha.slice(0, 12) + " not in ENGINE_TARGETS",
          { drifted: drift ? drift.build : null });
      }
    }
    const built = threshold ? buildPatchedSource(original, target) : { output: original };
    if (built.error) {
      // 原版漂移时不能因阈值重建失败而留下已能完整逆剥的旧摘要钩子。
      if (!exact && installed && hasSummaryMarkers(text)) {
        const failure = writeRestored(enginePath, original);
        if (failure) return failure;
      }
      return set("error", built.error);
    }
    let finalOutput = built.output, summaryModelInstalled = false, summaryModelError = null;
    if (exact && exact.summary) {
      const sumBuilt = applySummaryPatchToText(finalOutput, exact.summary);
      if (sumBuilt.error) {
        if (!threshold) return set("error", sumBuilt.error);
        summaryModelError = sumBuilt.error;
      } else { finalOutput = sumBuilt.output; summaryModelInstalled = true; }
    } else summaryModelError = "engine_sha_unverified_for_summary";
    if (finalOutput !== text) {
      try {
        // 仅首次安装备份原字节；升级和重复启动不能用已打补丁的内容做备份。
        if (!installed && !fs.readdirSync(path.dirname(enginePath)).some((f) => f.startsWith(BACKUP_PREFIX))) {
          let mode = 0o644;
          try { mode = fs.statSync(enginePath).mode & 0o777; } catch (e) { /* 已读成功，stat 失败极罕见 */ }
          fs.writeFileSync(path.join(path.dirname(enginePath), BACKUP_PREFIX + new Date().toISOString().replace(/[:.]/g, "-")), content, { mode });
        }
        atomicWrite(enginePath, Buffer.from(finalOutput, "utf8"));
        if (fs.readFileSync(enginePath, "utf8") !== finalOutput) return set("error", "verify_failed");
      } catch (e) {
        const busy = e && (e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES");
        return set(busy ? "busy" : "error", e.message);
      }
      log((installed ? "patch upgraded: " : !exact ? "patch applied via anchor fallback: " : "patch applied: ") +
        target.build + " (" + sha.slice(0, 12) + ")");
    }
    writeSentinel({ patched: true, build: target.build, engineSha256: sha, summaryModel: summaryModelInstalled });
    return set(threshold ? "applied" : "off", null, { build: target.build, summaryModelInstalled,
      summaryModelSupported: summaryModelInstalled, summaryModelError });
  }

  // 兼容已加载的主桥：ensure / restore 对应阈值开 / 关。阈值开启时预装摘要钩子，保持首次选模热生效。
  function ensure() { return reconcile(true, true); }
  function restore() { return reconcile(false); }
  function syncStartup() { return opts.isEnabled() ? ensure() : restore(); }

  /* ⚙ 写阈值配置：mode+value 归一为白名单 JSON（hook 侧按固定优先级消费），
   * 非法输入直接拒绝，不落盘。 */
  let catalogSnapshot = null; // 只在手动获取时更新，保存不探测宿主目录。
  // 与引擎钩子一样按原值回显旧选择，即便它已不能新选，也能精确比对、清空或更换。
  function savedSelection(sm) {
    if (!sm || typeof sm.providerId !== "string" || !sm.providerId || typeof sm.modelId !== "string" || !sm.modelId) return null;
    const out = { providerId: sm.providerId, modelId: sm.modelId };
    if (typeof sm.reasoningLevel === "string" && sm.reasoningLevel) out.reasoningLevel = sm.reasoningLevel;
    return out;
  }
  function sanitizeCfgJson(parsed) {
    const src = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    const out = {};
    if (src.enabled === false || src.enabled === true) out.enabled = src.enabled;
    for (const k of ["thresholdPercent", "thresholdTokens", "bufferTokens"]) {
      if (src[k] !== undefined && src[k] !== null && src[k] !== "" && isFinite(Number(src[k]))) out[k] = Number(src[k]);
    }
    const sm = savedSelection(src.summaryModel);
    if (sm) out.summaryModel = sm;
    return out;
  }
  function writeConfig(mode, value) {
    if (mode === "summary-list") {
      catalogSnapshot = readCompactModelCatalog({ resourcesPath: opts.resourcesPath });
      return { models: catalogSnapshot, summaryModel: readSummaryModel() };
    }
    const cur = readJson(configPath, true);
    const next = sanitizeCfgJson(cur);
    let installing = false;
    if (mode === "summary-model") {
      // 两个窗口的请求可能先后到达、广播尚未送达。按磁盘当前选择比对，不把前置条件写入配置。
      // 仍接受旧浮层透传的 model/null，热换期间不依赖冷桥升级。
      if (value && Object.prototype.hasOwnProperty.call(value, "expected")) {
        if (!Object.prototype.hasOwnProperty.call(value, "next")) throw new Error("invalid summary model update");
        const expected = savedSelection(value.expected);
        if (value.expected != null && !expected) throw new Error("invalid summary model update");
        const current = next.summaryModel;
        if (current?.providerId !== expected?.providerId || current?.modelId !== expected?.modelId ||
            current?.reasoningLevel !== expected?.reasoningLevel) throw new Error("summary model selection changed");
        value = value.next;
      }
      const sm = normalizeSummaryModel(value, catalogSnapshot);
      if (sm) {
        // 热换会丢失目录，新旧浮层都须重新手动获取，清空无需目录。
        if (catalogSnapshot == null) throw new Error("refresh model catalog");
        // 主桥启动对账后若缺少钩子，先核验并安装，失败时保持原配置。
        if (st.summaryModelInstalled === false) {
          installing = !st.enabled;
          reconcile(st.enabled, true);
          if (!st.summaryModelInstalled) throw new Error(st.lastError || "summary model unsupported");
        }
        next.summaryModel = sm;
      } else delete next.summaryModel;
    } else if (mode === "default") {
      next.enabled = true; delete next.thresholdPercent; delete next.thresholdTokens; delete next.bufferTokens;
    } else if (mode === "disabled") {
      next.enabled = false;
    } else if (mode === "percent" || mode === "tokens" || mode === "buffer") {
      const n = Math.round(Number(value));
      const ok = isFinite(n) && (mode === "percent" ? n >= 30 && n <= 99 : mode === "tokens" ? n >= 100000 : n >= 0);
      if (!ok) throw new Error("invalid value for " + mode);
      next.enabled = true;
      delete next.thresholdPercent; delete next.thresholdTokens; delete next.bufferTokens;
      if (mode === "percent") next.thresholdPercent = n;
      else if (mode === "tokens") next.thresholdTokens = n;
      else next.bufferTokens = n;
    } else throw new Error("invalid mode");
    try {
      if (configDir !== opts.runtime) fs.mkdirSync(configDir, { recursive: true });
      atomicWrite(configPath, Buffer.from(JSON.stringify(next) + "\n", "utf8"));
    } catch (e) {
      if (installing && !cur?.summaryModel) reconcile(false, false);
      throw e;
    }
    cfgCache.known = false;
    // 先清配置使已有引擎立即停用；若文件占用，空钩子也只走会话模型，启动时再还原。
    if (mode === "summary-model" && !next.summaryModel && !st.enabled && st.summaryModelInstalled) {
      reconcile(false, false);
    }
    return next;
  }
  function readSummaryModel() {
    return savedSelection(readConfigCached()?.summaryModel);
  }
  function readConfig() { return readJson(configPath); }
  /* status() 附带当前阈值配置：⚙ 面板据此反推模式/数值；mtime 缓存，广播高频调用零读盘 */
  const cfgCache = { m: 0, v: null, known: false };
  function readConfigCached() {
    try {
      const stat = fs.statSync(configPath);
      const m = [stat.mtimeMs, stat.ctimeMs, stat.ino, stat.size].join(":");
      if (!cfgCache.known || m !== cfgCache.m) {
        cfgCache.m = m;
        cfgCache.v = readJson(configPath);
        cfgCache.known = cfgCache.v !== null; // 短暂读取失败后即使 mtime 不变也可恢复
      }
    } catch (e) { cfgCache.v = null; cfgCache.known = false; }
    return cfgCache.v;
  }

  function status() {
    return {
      enabled: st.enabled, state: st.state, build: st.build, engineSha256: st.engineSha256, drifted: st.drifted,
      config: readConfigCached(), configPath, lastError: st.lastError,
      summaryModelSupported: !!st.summaryModelSupported, summaryModelError: st.summaryModelError || null,
      summaryModel: readSummaryModel(),
    };
  }

  return { ensure, restore, syncStartup, writeConfig, readConfig, readSummaryModel, status, configPath };
}

module.exports = {
  createEnginePatcher, ENGINE_TARGETS, PROLOGUE, PROLOGUE_BASE, CAPTURE_PROLOGUE, CAPTURE_PROLOGUE_V2, PROLOGUE_CAP_V2, PROLOGUE_V1, PROLOGUE_V2, PROLOGUE_PREFIX,
  ANCHOR, REPLACEMENT, MARK, SUMMARY_MARK, resolveEnginePath, insertPrologue, buildPatchedSource,
  applySummaryPatchToText, stripSummaryPatchFromText, normalizeSummaryModel, readCompactModelCatalog,
};
