'use strict';
/* SnowFX 5.2 · WebGPU 假设备（Mock 层）。
 *
 * 职责边界：只负责「协议与失败路径」——资源纪律、代际、新鲜度、乱序、超时、设备丢失、卸载后的迟到回调。
 * 它不代替真实 GPU 的数值验证：WGSL 在这里从不执行（compute submit 走的是 17 的 CPU 影子求解器），把 WGSL 改坏
 * 整套 Node 测试照样全绿。真实数值验证在无头 Chrome 的真实 WebGPU 上做——冒烟用例 tests/theme-snowfx-52-gpu-real.test.cjs
 * （有 Chrome／WebGPU 才跑，否则显式跳过），完整证据由 scripts/snowfx52_real_gpu.mjs 出。
 *
 * 按调用面实现 WebGPU API；compute submit 用 CPU 参考解（17）按同一条时间步计划推进一个「影子求解器」
 * 冒充 GPU 状态，copyBufferToBuffer 时把影子状态打包成 16-float 粒子数据写进回读缓冲。回读内容可改写
 * （setReadback，用于注入哨兵、NaN、坏质量）；mapAsync 的落地时机默认自动（微任务），也可手动控制
 * （setAutoFlush(false) + flushMaps()）以构造每两步回读、延迟、乱序、永不完成等时序。
 */
const pack = require('./theme-pack-load.cjs');

const GPU_STAGES = { COMPUTE: 0x4 };   /* 真实值：VERTEX=1 FRAGMENT=2 COMPUTE=4（mock 也按真实值，别把错值当事实） */
const GPU_USAGE = { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x8, COPY_SRC: 0x4, MAP_READ: 0x1 };
const PARAMS_FLOATS = 20;   /* WGSL Params 有效负载 80B */
const isAb = (v) => Object.prototype.toString.call(v) === '[object ArrayBuffer]';
const isF32 = (v) => ArrayBuffer.isView(v) && v.BYTES_PER_ELEMENT === 4 && !(v instanceof Uint32Array);

/* 17+18+19 以同一工厂作用域装载（与包内名序一致），主 realm 执行（TypedArray 无跨 realm 的 instanceof 问题）。
 * 导出的名字逐个取：不存在的（例如把回归测试拿到修复前的源码上跑）是 undefined，由用例自己报错——
 * 这样「旧实现因缺陷而红」是逐例可见的，不会变成整个文件装载失败。 */
function loadModules() {
  const names = ['zuMpmCreateSolver', 'zuMpmCreatePatchManager', 'zuGpuMpmCreate', 'zuGpuMpmUnpackPositions', 'zuGpuMpmPackParticles',
    'ZU_MPM_PATCH_W', 'ZU_MPM_PATCH_H', 'ZU_MPM_PATCH_MAX_POINTS', 'ZU_MPM_GPU_MAX_AGE_STEPS', 'ZU_MPM_GPU_MAX_AGE_MS',
    'ZU_GPU_MPM_PARTICLE_FLOATS', 'ZU_GPU_MPM_PARTICLE_STRIDE', 'ZU_GPU_MPM_XY_FLOATS', 'ZU_GPU_MPM_READBACK_TIMEOUT_MS',
    /* SnowFX 5.2 R2：渲染回报契约（48）——18 记账前按它做代际级判定；用例照渲染端的填法造合法回报。 */
    'raxSnowRenderReportCreate', 'raxSnowRenderReportBegin', 'raxSnowRenderReportContrib', 'raxSnowRenderReportGeometry', 'raxSnowRenderReportFinish', 'raxSnowRenderReportVerdict'];
  /* SnowFX 5.2 R2：22／23／48 一并装载——生产包按名序全量拼装，测试也走同一条精确路径（历史重放／统一收尾／回报判定），
   * 不再落在「分片不在」的兼容分支上。 */
  const source = ['17-mpm-solver', '18-mpm-patches', '19-gpu-mpm', '22-mpm-history', '23-patch-finalize', '24-mpm-auto-mode', '48-render-report'].map((name) => pack.fragmentSource(name)).join('\n');
  const factory = new Function('GPUShaderStage', 'GPUBufferUsage', 'GPUMapMode', source + '\nvar __o = {};\n[' + names.map((n) => JSON.stringify(n)).join(',') +
    '].forEach(function (k) { try { __o[k] = eval(k); } catch (e) { __o[k] = undefined; } });\nreturn __o;');
  return factory(GPU_STAGES, GPU_USAGE, { READ: 1 });
}

/* 解析一个 256B 参数槽（writeParams 的字段序）：dt、铲斗线、点数。 */
function readParamsSlot(arrayBuffer, byteOffset) {
  const u32 = new Uint32Array(arrayBuffer, byteOffset, PARAMS_FLOATS), f32 = new Float32Array(arrayBuffer, byteOffset, PARAMS_FLOATS);
  return { gridW: u32[0], gridH: u32[1], dx: f32[2], dt: f32[3], groundRow: f32[5], pointCount: u32[6],
    mu0: f32[9], bladeX: f32[14], bladeVx: f32[15], bladeTop: f32[16], bladeTan: f32[17], groundY: f32[19] };
}

function makeFakeDevice(modules) {
  const counts = { bindGroups: 0, pipelines: 0, submits: 0, writeBuffers: 0, passes: 0, dispatches: 0,
    buffersCreated: 0, buffersDestroyed: 0, devicesDestroyed: 0, computeSubmits: 0, copySubmits: 0 };
  const buffers = [];
  const pendingMaps = [];
  /* 粒子缓冲＝唯一 STORAGE|COPY_SRC|COPY_DST 的缓冲；回读缓冲＝最近一次粒子缓冲同尺寸的 MAP_READ 缓冲。 */
  const PARTICLE_USAGE = GPU_USAGE.STORAGE | GPU_USAGE.COPY_SRC | GPU_USAGE.COPY_DST;
  let particleSize = 0, readback = null, autoFlush = true, lose = null, lastUpload = null;
  let shaderErrors = null, devicesCreated = 0;
  /* 设备丢失时「在途映射被拒」与 lost 兑现的先后由实现定（收口审查第三轮）：缺省 lost 先到；'reject-first' 先拒在途映射、
   * 紧接着同步兑现 lost（自检那条 catch 隔着 promise 链的好几个微任务，管理器看来仍是 lost 先落地）；'reject-then-later-lost'
   * 先拒在途映射、lost 隔一个宏任务才兑现——这才是 catch 先跑的时序。 */
  let lossOrder = 'lost-first';
  counts.devicesCreated = 0;
  let lastParticles = null;   /* 最近一次上传的粒子缓冲（每个粒子缓冲各挂一个影子求解器） */
  let lastParams = null, pendingSlots = 0;
  /* 影子求解器：用该粒子缓冲上传的初始布点建（与生产 18 同一布点规则），材料按 params 的 mu0 认。 */
  function ensureShadow() {
    const buffer = lastParticles;
    if (!buffer || buffer._shadow || !buffer._data || !lastParams) return;
    const upload = buffer._data, n = upload.length / 16;
    const shadow = modules.zuMpmCreateSolver({ gridW: lastParams.gridW, gridH: lastParams.gridH, dx: lastParams.dx, capacity: n, gravity: 980,
      groundY: lastParams.groundRow * lastParams.dx });   /* 与 GPU params 同地面行 */
    for (let i = 0; i < n; i++) {
      const b = i * 16;
      shadow.setParticle(i, upload[b], upload[b + 1], upload[b + 2], upload[b + 3], upload[b + 13], lastParams.mu0 > 50000 ? 1 : 0, upload[b + 12] || 1);
    }
    buffer._shadow = shadow;
  }

  function makeBuffer(size, usage) {
    const isReadback = !!(usage & GPU_USAGE.MAP_READ) && size === particleSize;
    const b = { size, usage, isReadback, destroyed: false, mapped: null, _data: null, mapCount: 0, copies: 0,
      mapAsync() {
        b.mapCount++;
        return new Promise((resolve, reject) => {
          pendingMaps.push({ buffer: b, resolve, reject });
          if (autoFlush) queueMicrotask(flushMaps);
        });
      },
      getMappedRange(offset, length) {
        if (b.destroyed) throw new Error('GPUBuffer: getMappedRange on destroyed buffer');
        if (!b.mapped) throw new Error('GPUBuffer: not mapped');
        return b.mapped;
      },
      unmap() { b.mapped = null; },
      destroy() { if (!b.destroyed) { b.destroyed = true; counts.buffersDestroyed++; } } };
    buffers.push(b);
    counts.buffersCreated++;
    return b;
  }
  function flushMaps() {
    const list = pendingMaps.splice(0, pendingMaps.length);
    for (const item of list) {
      if (item.buffer.destroyed) { item.reject(new Error('GPUBuffer: mapAsync on destroyed buffer')); continue; }
      if (!item.buffer.isReadback) { item.buffer.mapped = new ArrayBuffer(item.buffer.size); item.resolve(); continue; }
      const data = readback ? readback(item.buffer._data, item.buffer) : item.buffer._data;   /* 缺省＝影子状态（冒充真实回读） */
      item.buffer.mapped = data || new ArrayBuffer(item.buffer.size);
      item.resolve();
    }
  }
  const device = {
    lost: new Promise((resolve) => { lose = resolve; }),
    features: new Set(), limits: { maxComputeWorkgroupSizeX: 64 }, destroyed: false,
    createShaderModule({ code }) { return { code, getCompilationInfo: async () => ({ messages: shaderErrors ? [{ type: 'error', message: shaderErrors, lineNum: 1 }] : [] }) }; },
    createBindGroupLayout() { return {}; },
    createPipelineLayout() { return {}; },
    createComputePipeline() { counts.pipelines++; return {}; },
    createBindGroup() { counts.bindGroups++; return { id: counts.bindGroups }; },
    createBuffer({ size, usage }) {
      if (usage === PARTICLE_USAGE) particleSize = size;
      return makeBuffer(size, usage);
    },
    createCommandEncoder() {
      const handle = { compute: false, copies: [] };
      return {
        beginComputePass() {
          counts.passes++; handle.compute = true;
          return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { counts.dispatches++; }, end() {} };
        },
        copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) { handle.copies.push([src, dst, size]); if (dst && dst.destroyed) throw new Error('GPUBuffer: copy to destroyed buffer'); },
        finish() { return handle; }
      };
    },
    queue: {
      writeBuffer(buffer, offset, data, dataOffset, size) {
        counts.writeBuffers++;
        const bytes = data && data.byteLength !== undefined ? data.byteLength : (data.length * 4);
        const view = isAb(data) ? data.slice(0) : data;
        buffer._data = view;
        /* 类型判定不跨 realm 用 instanceof：整包测试里生产代码跑在 vm 沙箱里，传进来的是另一个 realm 的 TypedArray。 */
        if (isF32(view) && buffer.usage === PARTICLE_USAGE) { buffer._shadow = null; lastParticles = buffer; }   /* 重新上传＝影子作废 */
        if (isAb(view) && (size === undefined ? view.byteLength : size) >= 256) {
          /* 参数环：记下本次写入的槽数与首槽参数（同一 submit 内各子步同 dt）。 */
          lastParams = readParamsSlot(view, 0);
          pendingSlots = Math.floor((size === undefined ? view.byteLength : size) / 256);
        }
      },
      submit(handles) {
        counts.submits++;
        for (const handle of handles) {
          if (handle.compute) counts.computeSubmits++;
          if (handle.copies.length) counts.copySubmits++;
          if (handle.compute) {
            /* 影子求解器按同一条计划推进 pendingSlots 个子步（冒充 compute 的实际执行）。 */
            ensureShadow();
            const shadow = lastParticles && lastParticles._shadow;
            if (shadow && lastParams) {
              shadow.setBlade(lastParams.bladeX, lastParams.bladeTop, lastParams.bladeVx, Math.abs(lastParams.bladeTan), lastParams.bladeTan < 0 ? -1 : undefined);   /* SnowFX 5.2：斜铲面随参数槽下传（带符号的 tan 携带方向） */
              /* 自检 240 子步分批。旧求解器没有 stepPlan 时用等价的 stepFixed(dt×n, n)——回归测试拿到修复前的源码上跑时，
               * 红的是缺陷断言而不是夹具。 */
              const plan = shadow.stepPlan ? (dt, n) => shadow.stepPlan(dt, n) : (dt, n) => shadow.stepFixed(dt * n, n);
              for (let left = Math.max(1, pendingSlots); left > 0; left -= 60) plan(lastParams.dt, Math.min(60, left));
            }
            pendingSlots = 0;
          }
          for (const [src, dst] of handle.copies) {
            if (dst && dst.isReadback) {
              dst.copies++;
              /* 把影子求解器的当前状态打包成 16-float 数据（冒充 copyBufferToBuffer 的结果）。 */
              dst._data = src && src._shadow ? packShadow(src._shadow) : (src && src._data ? src._data : null);
            }
          }
        }
      }
    },
    /* 与真机一致：销毁设备会让 lost 兑现。收口审查第一轮 R2：此前不兑现，管理器 fail() 销毁设备后被
     * device-lost 二次回调的缺陷（一次失败记两次、真实原因被盖掉）在夹具上测不出来。 */
    destroy() {
      if (device.destroyed) return;
      device.destroyed = true; counts.devicesDestroyed++;
      /* 与真机一致：设备失效时在途的 mapAsync 全部被拒（收口审查第三轮：此前不拒，自检「回读被拒」的 catch 在夹具上走不到）。 */
      rejectPendingMaps('GPUBuffer: mapAsync on a lost device');
      lose({ reason: 'destroyed' });
    }
  };
  function rejectPendingMaps(message) {
    for (const item of pendingMaps.splice(0, pendingMaps.length)) item.reject(new Error(message));
  }
  function packShadow(solver) {
    const n = solver.count, out = new Float32Array(n * 16);
    const pos = new Float64Array(n * 2), vel = new Float64Array(n * 2), mass = new Float64Array(n), jp = new Float64Array(n);
    solver.readPositions(pos); solver.readVelocities(vel); solver.readMasses(mass); solver.readDensityJp(jp);
    for (let i = 0; i < n; i++) {
      const b = i * 16;
      out[b] = pos[i * 2]; out[b + 1] = pos[i * 2 + 1]; out[b + 2] = vel[i * 2]; out[b + 3] = vel[i * 2 + 1];
      out[b + 4] = 1; out[b + 7] = 1;   /* F 的值回读路径不消费（解包只取 xy 与质量） */
      out[b + 12] = jp[i]; out[b + 13] = mass[i]; out[b + 14] = 0;
    }
    return out.buffer;
  }
  return {
    device, counts, buffers, pendingMaps, flushMaps,
    setAutoFlush(value) { autoFlush = !!value; },
    /* 只结算第 index 个在途映射（构造乱序回调：先发后到）。 */
    settle(index) {
      const item = pendingMaps.splice(index, 1)[0];
      if (!item) throw new Error('no pending map at ' + index);
      if (item.buffer.destroyed) { item.reject(new Error('GPUBuffer: mapAsync on destroyed buffer')); return; }
      item.buffer.mapped = item.buffer.isReadback ? (readback ? readback(item.buffer._data, item.buffer) : item.buffer._data) || new ArrayBuffer(item.buffer.size) : new ArrayBuffer(item.buffer.size);
      item.resolve();
    },
    setReadback(fn) { readback = fn; },
    shadowOf: (index) => (index >= 0 && buffers[index] ? buffers[index]._shadow : null),
    /* 注入 WGSL 编译错误（自检必须拒绝并清理资源）；清空用 null。 */
    setShaderErrors(message) { shaderErrors = message || null; },
    particleBuffers: () => buffers.filter((b) => b.usage === PARTICLE_USAGE),
    /* 真实的设备丢失（不是我们主动销毁）。到达顺序见 setLossOrder。 */
    lose(reason) {
      const info = { reason: reason || 'destroyed' };
      if (lossOrder === 'reject-first') rejectPendingMaps('GPUBuffer: mapAsync on a lost device');
      if (lossOrder === 'reject-then-later-lost') {
        rejectPendingMaps('GPUBuffer: mapAsync on a lost device');
        setTimeout(() => lose(info), 0);          // lost 晚一个宏任务才兑现（Promise 只会兑现一次，之后管理器 destroy 里的再兑现是空操作）
        return;
      }
      lose(info);
    },
    setLossOrder(order) { lossOrder = ['reject-first', 'reject-then-later-lost'].includes(order) ? order : 'lost-first'; },
    /* 回读被拒而设备没丢（比如映射时内存不足）：在途的映射全部被拒，lost 不兑现。 */
    rejectPending(message) { rejectPendingMaps(message || 'GPUBuffer: mapAsync failed'); },
    /* 每次 requestDevice 相当于新一代设备：destroyed 标记复位、lost 是一条新的 Promise（真机每台设备各有自己的 lost；
     * 复用同一个已销毁的对象，会让上一代的 device-lost 回调打到新一代上）。 */
    newDevice() {
      counts.devicesCreated++;
      device.destroyed = false;
      device.lost = new Promise((resolve) => { lose = resolve; });
      return this.device;   /* 经 fake.device：用例可以在它上面装可控闸（如首次申请拿不到设备） */
    },
    liveBuffers() { return buffers.filter((b) => !b.destroyed).length; }
  };
}

/* 假设备的 navigator.gpu 与 WebGPU 枚举——既可装到 globalThis（分片直载），也可作为 globals 交给 loadPack（整包 vm 沙箱）。 */
function navigatorOf(fake) {
  /* 每次 requestDevice 相当于新一代设备：destroyed 标记复位、lost 是一条新的 Promise（真机每台设备各有自己的 lost；
     * 复用同一个已销毁的对象会让上一代的 device-lost 回调打到新一代上）。 */
  return { gpu: { requestAdapter: async () => ({ requestDevice: async () => fake.newDevice() }) } };
}
function webgpuGlobals(fake) {
  return { navigator: navigatorOf(fake), GPUShaderStage: GPU_STAGES, GPUBufferUsage: GPU_USAGE, GPUMapMode: { READ: 1 } };
}
function installWebgpu(fake) {
  Object.defineProperty(globalThis, 'navigator', { value: navigatorOf(fake), configurable: true });
  return () => {
    try { delete globalThis.navigator; } catch (e) { Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true }); }
  };
}

/* probe → selfTest → ready 的管理器（自检回读＝CPU 参考解 30 帧 × 8 子步，与生产同计划）。 */
async function readyManager(modules, fake) {
  const manager = modules.zuGpuMpmCreate({ onState: () => {} });
  if (await manager.probe() !== 'probed') throw new Error('fake adapter not probed');
  const selftest = await manager.selfTest((o) => modules.zuMpmCreateSolver(o));
  if (selftest !== 'ready') throw new Error('selftest not ready: ' + selftest + ' ' + JSON.stringify(manager.lastError));
  return manager;
}

/* 可手动推进的时钟。 */
function makeClock(start) {
  const clock = { t: start || 1000 };
  clock.now = () => clock.t;
  clock.advance = (ms) => { clock.t += ms; return clock.t; };
  return clock;
}

/* patch manager 的固定夹具：一片厚 20px 的雪、承载面 y=300、区域 [0,1000]。 */
function makePatchFixture(modules, overrides) {
  const state = { extracted: 0, deposited: 0 };
  /* GPU 链路的回归默认显式走 mirror-validate（CPU 权威＋GPU 镜像）：缺省的 auto 在快速 CPU 上会判 cpu-only、不建 runner，
   * 那是「模式」用例（52-gpu-mode）要验的事，不是这里。 */
  const manager = modules.zuMpmCreatePatchManager(Object.assign({
    gpuMode: 'mirror-validate',
    extract: () => { state.extracted = 500; return 500; },
    deposit: (region, x, mass) => { state.deposited += mass; return true; },
    thicknessAt: () => 20,
    floorAt: () => 300,
    regionBounds: () => ({ x0: 0, x1: 1000 })
  }, overrides || {}));
  return { manager, state };
}
const PLOW = (extra) => Object.assign({ vm: 'plowing', region: 0, dir: 1, front: 200, x: 180, vx: 60, style: 'classic', scale: 1 }, extra || {});

/* 固定种子 LCG。 */
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

module.exports = { GPU_STAGES, GPU_USAGE, loadModules, makeFakeDevice, installWebgpu, webgpuGlobals, navigatorOf, readyManager, makeClock, makePatchFixture, PLOW, lcg, readParamsSlot };
