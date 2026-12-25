/* SnowFX 5.2 R2 · 48-render-report — 共享渲染回报契约（P1-01：GPU 空几何被错记成有效消费）。
 *
 * 两条绘制后端（PixiJS：42；Canvas2D：11）与两种雪浪几何（一维逐列轮廓：39；局部二维密度场：25）都往同一份
 * 回报对象里记，判定只在这里做一次：
 *   身份   sessionEpoch／patchId／physicsStepId／source——取自本帧真正拿来画的补丁视图（GPU 回读或 CPU 位置）；
 *   点     selectedPointCount＝视图带进来的材料点数；contributingPointCount＝真正进入最终几何的点数——
 *          转交铲斗的车后点、越界点、落进被丢弃的微小轮廓的点、落在裁剪区外的点都不计；
 *   几何   contourCount／triangleCount（没有三角化的路径记折点数）／bounds／solidArea／crestArea；
 *   提交   submitted＝后端确实把这个几何交给了渲染器（PixiJS：所在图层本帧被渲染器渲染；Canvas2D：fill 已调用）。
 *
 * 旧病（历史审阅 P1-01）：42 算出了 drawn 却在 drawn===false 时照发 patch.onRendered；11 在轮廓无效时照回报；
 * 19 把 res.pointCount 直接记成 visiblePoints——「GPU 算完／回读完／通过校验／被选中／有贡献／几何非空／已提交」
 * 被并成了一个数。这里分成两层：
 *   finish  几何级（后端填完几何后调）：有贡献的点 >0、几何非空、坐标有限、有效面积过阈值、与可知的裁剪范围有交集；
 *   verdict 代际级（18 拿回报去记账前调）：来源是 GPU、代际与被消费的那份回读一致、确实已提交。
 * 计数语义不宣称「屏幕像素已显示」：PixiJS Graphics 的命令记录与渲染器实际提交是两个阶段，submitted 只保证
 * 「非空几何已记录、所在图层本帧确实被渲染器渲染」。Canvas2D 与 PixiJS 走同一套判断。
 *
 * 回报对象由各后端各持一份、逐帧复用（Begin 清点标记），不逐帧分配。 */

var RAX_SNOW_RENDER_MAX_POINTS = 1024;
var RAX_SNOW_RENDER_MIN_SOLID_AREA = 4;   /* px²：实体带的有效面积阈值（低于它的碎片不成几何） */
var RAX_SNOW_RENDER_MIN_CREST_AREA = 3;   /* px²：只有雪尖可见时的有效面积阈值 */

function raxSnowRenderReportCreate() {
  return { sessionEpoch: -1, patchId: 0, physicsStepId: -1, source: "cpu", backend: "",
    selectedPointCount: 0, contributingPointCount: 0, contourCount: 0, triangleCount: 0,
    bounds: { x0: 0, y0: 0, x1: 0, y1: 0 }, solidArea: 0, crestArea: 0, area: 0, clip: null,
    submitted: false, valid: false, reason: "",
    _contrib: new Uint8Array(RAX_SNOW_RENDER_MAX_POINTS) };
}
/* 一帧的开始：身份与点数取自视图，上一帧的贡献标记与几何清零。backend 是给诊断看的后端名（"pixi"／"canvas2d"）。 */
function raxSnowRenderReportBegin(report, patch, backend) {
  report.sessionEpoch = patch.epoch;
  report.patchId = patch.id;
  report.physicsStepId = patch.stepId;
  report.source = patch.source === "gpu" ? "gpu" : "cpu";
  report.backend = backend || "";
  report.selectedPointCount = Math.max(0, Math.min(patch.count | 0, RAX_SNOW_RENDER_MAX_POINTS));
  report.contributingPointCount = 0; report.contourCount = 0; report.triangleCount = 0;
  report.solidArea = 0; report.crestArea = 0; report.area = 0; report.clip = null;
  report.submitted = false; report.valid = false; report.reason = "";
  var c = report._contrib, n = RAX_SNOW_RENDER_MAX_POINTS;
  for (var i = 0; i < n; i++) c[i] = 0;
  return report;
}
/* 第 i 个材料点进入了最终几何（同一个点标多次只算一个）。越界下标忽略。 */
function raxSnowRenderReportContrib(report, i) {
  if (i >= 0 && i < report.selectedPointCount) report._contrib[i] = 1;
}
function raxSnowRenderReportGeometry(report, solidArea, crestArea, contourCount, triangleCount, x0, y0, x1, y1) {
  report.solidArea = solidArea; report.crestArea = crestArea; report.area = solidArea + crestArea;
  report.contourCount = contourCount; report.triangleCount = triangleCount;
  report.bounds.x0 = x0; report.bounds.y0 = y0; report.bounds.x1 = x1; report.bounds.y1 = y1;
}
function raxSnowRenderReportReject(report, reason) {
  report.valid = false; report.reason = reason;
  return report;
}
/* 几何级判定（后端填完几何后调）。clip＝后端可知的裁剪范围 {x0,y0,x1,y1}（世界／视口坐标，与 bounds 同系），
 * 传 null 表示后端不知道裁剪范围（不过这道检查，不等于通过）。通过时 reason 记 "solid" 或 "crest-only"。 */
function raxSnowRenderReportFinish(report, clip) {
  var c = report._contrib, n = 0, i;
  for (i = 0; i < report.selectedPointCount; i++) n += c[i];
  report.contributingPointCount = n;
  report.clip = clip || null;
  if (!(n > 0)) return raxSnowRenderReportReject(report, "no-contributing-points");
  if (!(report.contourCount > 0)) return raxSnowRenderReportReject(report, "no-geometry");
  var b = report.bounds;
  if (!(Number.isFinite(b.x0) && Number.isFinite(b.y0) && Number.isFinite(b.x1) && Number.isFinite(b.y1) && b.x1 > b.x0 && b.y1 > b.y0)) {
    return raxSnowRenderReportReject(report, "non-finite-bounds");
  }
  var solid = report.solidArea, crest = report.crestArea;
  if (!(Number.isFinite(solid) && Number.isFinite(crest)) || solid < 0 || crest < 0) return raxSnowRenderReportReject(report, "non-finite-area");
  var solidOk = solid >= RAX_SNOW_RENDER_MIN_SOLID_AREA, crestOk = crest >= RAX_SNOW_RENDER_MIN_CREST_AREA;
  if (!solidOk && !crestOk) return raxSnowRenderReportReject(report, "area-below-threshold");
  if (clip && !(b.x1 > clip.x0 && b.x0 < clip.x1 && b.y1 > clip.y0 && b.y0 < clip.y1)) return raxSnowRenderReportReject(report, "outside-clip");
  report.valid = true; report.reason = solidOk ? "solid" : "crest-only";
  return report;
}
/* 代际级判定（18 记账前调）：只有「来源是 GPU、与被消费的那份回读同代同代际、确实已提交」的回报才算一次有效提交。
 * res＝19 的回读结果（sessionEpoch／patchId／physicsStepId）。CPU 来源的帧、旧补丁的视图、代际对不上的一律 false。 */
function raxSnowRenderReportVerdict(report, res) {
  if (!report || !res) return false;
  if (report.valid !== true || report.submitted !== true) return false;
  if (report.source !== "gpu") return false;
  if (report.sessionEpoch !== res.sessionEpoch || report.patchId !== res.patchId || report.physicsStepId !== res.physicsStepId) return false;
  if (!(report.contributingPointCount > 0) || report.contributingPointCount > report.selectedPointCount) return false;
  if (!(report.area >= Math.min(RAX_SNOW_RENDER_MIN_SOLID_AREA, RAX_SNOW_RENDER_MIN_CREST_AREA))) return false;
  return true;
}
