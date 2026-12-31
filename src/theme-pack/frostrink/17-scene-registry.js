/* FrostRink scene registry (05-RINK 场景合同 / IF-v1 §8)：单一无副作用注册点。
 * 纯数据表：id、名称中英、catalog 时长（seconds）、活跃帧率上限（fps）、工厂键（factory）、
 * 预览动作（action＝scene.requestAction(name) 的稳定名，W4/IF-v2 §J；actionZh/actionEn 供
 * 设置页按钮文案）。顺序即槽位下标（plNNScene 0..13）与 catalog.scenes 顺序，前六为原有
 * 场景、后八为 W4 新增原创演出；真实工厂是 11–16 与 A06 的 18/19/26–31 场景分片里的函数
 * 声明（同名拼接作用域，声明提升），宿主 20-scene-host.js 按 factory 键分发；本表不引用
 * 工厂、不做任何 I/O——构建器可单独抽取。
 * 消费方：随机池与固定场景合法性、轮换时长（rotSec）、低频期帧率上限都从这张表读，
 * 不再内联三值表；未知 id 查表返回 null，宿主据此隔离该项并给 sceneReason
 * （unknown_scene:<id>，只跑冰霜层），禁止静默回退 hockey。 */
var ZU_FR_SCENE_DEFS = [
  { id: "hockey", nameZh: "冰球", nameEn: "Hockey", seconds: 28, fps: 60, factory: "hockey", action: "reshoot", actionZh: "再射门", actionEn: "Shoot again" },
  { id: "fishing", nameZh: "冰钓", nameEn: "Ice Fishing", seconds: 34, fps: 20, factory: "fishing", action: "reel-in", actionZh: "提竿", actionEn: "Reel in" },
  { id: "kite", nameZh: "风筝", nameEn: "Kite", seconds: 30, fps: 24, factory: "kite", action: "shift-wind", actionZh: "换风", actionEn: "Shift wind" },
  { id: "skating", nameZh: "滑冰", nameEn: "Skating", seconds: 30, fps: 30, factory: "skating", action: "spin", actionZh: "旋转", actionEn: "Spin" },
  { id: "curling", nameZh: "冰壶", nameEn: "Curling", seconds: 32, fps: 30, factory: "curling", action: "sweep", actionZh: "刷冰", actionEn: "Sweep" },
  { id: "penguins", nameZh: "企鹅", nameEn: "Penguins", seconds: 28, fps: 30, factory: "penguins", action: "lead-jump", actionZh: "领跳", actionEn: "Lead jump" },
  { id: "delivery", nameZh: "企鹅快递", nameEn: "Penguin Express", seconds: 28, fps: 30, factory: "delivery", action: "rush", actionZh: "加急配送", actionEn: "Rush delivery" },
  { id: "racing", nameZh: "冰上赛车", nameEn: "Ice Racing", seconds: 36, fps: 60, factory: "racing", action: "launch", actionZh: "发车", actionEn: "Launch" },
  { id: "snowfight", nameZh: "雪人大战", nameEn: "Snowfight", seconds: 32, fps: 30, factory: "snowfight", action: "throw", actionZh: "投雪球", actionEn: "Throw snowball" },
  { id: "train", nameZh: "极地列车", nameEn: "Polar Train", seconds: 34, fps: 24, factory: "train", action: "whistle", actionZh: "鸣笛", actionEn: "Whistle" },
  { id: "repair", nameZh: "冰面施工", nameEn: "Ice Repair", seconds: 30, fps: 24, factory: "repair", action: "patch", actionZh: "补冰", actionEn: "Patch ice" },
  { id: "camp", nameZh: "极光露营", nameEn: "Aurora Camp", seconds: 36, fps: 20, factory: "camp", action: "firewood", actionZh: "添柴", actionEn: "Add firewood" },
  { id: "bearfish", nameZh: "北极熊捕鱼", nameEn: "Bear Fishing", seconds: 32, fps: 24, factory: "bearfish", action: "pounce", actionZh: "扑鱼", actionEn: "Pounce" },
  { id: "blocks", nameZh: "程序员搬砖", nameEn: "Code Blocks", seconds: 30, fps: 24, factory: "blocks", action: "pass-block", actionZh: "递方块", actionEn: "Pass block" }
];

function zuFrSceneDef(id) {
  for (var i = 0; i < ZU_FR_SCENE_DEFS.length; i++) {
    if (ZU_FR_SCENE_DEFS[i].id === id) return ZU_FR_SCENE_DEFS[i];
  }
  return null;
}
