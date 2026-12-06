    /* ---------- 缩略图管线（界面分册 §14）----------
       只有「图片、可用、有内容」的资源才有缩略图，其余一律占位。条目行挂载时 attach、卸载时 detach；
       调度器同一时刻最多 3 个在途（后挂载的先，可见优先）；结果按资源 id 记进内存缓存（LRU 至多 240 张，
       淘汰与 reset 时立刻 revokeObjectURL）。失败也记原因，同一页面生命周期内不重试。不落盘。 */
    var SA_THUMB_MAX_ACTIVE = 3;
    var SA_THUMB_CACHE_MAX = 240;
    var SA_THUMB_EDGE = 320;
    var SA_THUMB_SMALL_EDGE = 200;
    var SA_THUMB_BYTES = 128 * 1024;
    var SA_THUMB_REASON = { unsupported_mime: "items.thumb.unsupported", too_large: "items.thumb.tooLarge", denied: "items.thumb.denied",
      timeout: "items.thumb.retry", unavailable: "items.thumb.retry", busy: "items.thumb.retry" };
    var saThumbs = {
      inited: false,
      queue: [],
      active: 0,
      cache: {},
      order: [],
      failed: {},
      boxes: [],
      token: 0,
      timer: null,

      init: function () { saThumbs.inited = true; },
      dispose: function () {
        saThumbs.reset();
        saThumbs.inited = false;
      },
      eligible: function (asset) { return saUtil.previewMode(asset) === "image"; },
      /* 登记一个缩略图位；同一个位重复登记先解绑旧的 */
      attach: function (box, asset) {
        saThumbs.detach(box);
        if (!box || !asset) return;
        var entry = { box: box, asset: asset, queued: false };
        saThumbs.boxes.push(entry);
        saThumbs.show(entry);
      },
      detach: function (box) {
        if (!box) return;
        saThumbs.boxes = saThumbs.boxes.filter(function (entry) { return entry.box !== box; });
        saThumbs.queue = saThumbs.queue.filter(function (entry) { return entry.box !== box; });
      },
      show: function (entry) {
        var id = entry.asset.assetId;
        if (Object.prototype.hasOwnProperty.call(saThumbs.cache, id)) saThumbs.paint(entry, saThumbs.cache[id]);
        else if (Object.prototype.hasOwnProperty.call(saThumbs.failed, id)) saThumbs.placeholder(entry, saThumbs.failed[id]);
        else if (!saThumbs.eligible(entry.asset)) saThumbs.placeholder(entry, "");
        else if (!entry.queued) {
          entry.queued = true;
          saThumbs.queue.push(entry);
          saThumbs.schedule();
        }
      },
      schedule: function () {
        if (saThumbs.timer != null) return;
        saThumbs.timer = saUtil.arm(saThumbs.pump, 16);   // 攒一拍再发：同一帧里挂载的行一起排队，可见优先才排得准
      },
      pump: function () {
        saThumbs.timer = null;
        while (saThumbs.active < SA_THUMB_MAX_ACTIVE && saThumbs.queue.length) {
          var entry = saThumbs.queue.pop();
          entry.queued = false;
          if (saThumbs.boxes.indexOf(entry) < 0) continue;   // 行已卸载：排队中的取消
          saThumbs.load(entry);
        }
      },
      load: function (entry) {
        var token = saThumbs.token;
        var id = entry.asset.assetId;
        saThumbs.active += 1;
        saApi.thumbnail(id).then(function (r) {
          saThumbs.active -= 1;
          saThumbs.pump();
          if (!r.ok) {
            if (r.code === "cancelled" || token !== saThumbs.token) return;
            saThumbs.fail(id, r.code);
            return;
          }
          if (token !== saThumbs.token) return;
          saThumbs.decode(r.data).then(function (url) {
            if (token !== saThumbs.token) { URL.revokeObjectURL(url); return; }
            saThumbs.remember(id, url);
            saThumbs.repaint(id);
          }, function (reason) {
            if (token !== saThumbs.token) return;
            saThumbs.fail(id, reason);
          });
        });
      },
      /* base64 → 位图 → Canvas 缩到长边 320 → WebP（超 128 KiB 降质量，再超缩到长边 200；仍超判过大）→ 对象地址 */
      decode: function (data) {
        var bytes = saUtil.b64ToBytes(data.data);
        return saThumbs.bitmap(saUtil.bytesToBlob(bytes, data.mime)).then(function (source) {
          function scaled(edge) {
            var canvas = document.createElement("canvas");
            var ratio = Math.min(1, edge / Math.max(source.width, source.height));
            canvas.width = Math.max(1, Math.round(source.width * ratio));
            canvas.height = Math.max(1, Math.round(source.height * ratio));
            var context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
            if (!context) throw "unavailable";
            context.drawImage(source.image || source, 0, 0, canvas.width, canvas.height);
            return canvas;
          }
          function encode(canvas) {
            return saThumbs.toBlob(canvas, "image/webp", 0.85).then(function (blob) {
              if (blob && blob.size > SA_THUMB_BYTES) return saThumbs.toBlob(canvas, "image/webp", 0.6);
              return blob;
            });
          }
          function finish(blob) {
            if (source.close) { try { source.close(); } catch (e) { /* ignore */ } }
            if (!blob) throw "unavailable";
            if (blob.size > SA_THUMB_BYTES) throw "too_large";
            return URL.createObjectURL(blob);
          }
          return encode(scaled(SA_THUMB_EDGE)).then(function (blob) {
            return blob && blob.size > SA_THUMB_BYTES ? encode(scaled(SA_THUMB_SMALL_EDGE)) : blob;
          }).then(finish, function () { if (source.close) { try { source.close(); } catch (e) { /* ignore */ } } throw "unavailable"; });
        });
      },
      /* 位图：优先 createImageBitmap；不可用时退回 Image 加临时对象地址 */
      bitmap: function (blob) {
        if (typeof createImageBitmap === "function") return createImageBitmap(blob);
        return new Promise(function (resolve, reject) {
          var url = URL.createObjectURL(blob);
          var img = new Image();
          img.onload = function () { resolve({ width: img.naturalWidth, height: img.naturalHeight, image: img, close: function () { URL.revokeObjectURL(url); } }); };
          img.onerror = function () { URL.revokeObjectURL(url); reject("unsupported_mime"); };
          img.src = url;
        });
      },
      toBlob: function (canvas, type, quality) {
        return new Promise(function (resolve) {
          if (typeof canvas.toBlob !== "function") { resolve(null); return; }
          canvas.toBlob(function (blob) { resolve(blob || null); }, type, quality);
        });
      },
      remember: function (id, url) {
        if (!Object.prototype.hasOwnProperty.call(saThumbs.cache, id)) saThumbs.order.push(id);
        saThumbs.cache[id] = url;
        saThumbs.evict();
      },
      /* LRU：淘汰最旧且当前没有挂载在页面上的地址；全部在挂载中就允许临时超过上限 */
      evict: function () {
        var shown = {};
        saThumbs.boxes.forEach(function (entry) { shown[entry.asset.assetId] = true; });
        while (saThumbs.order.length > SA_THUMB_CACHE_MAX) {
          var index = -1;
          for (var i = 0; i < saThumbs.order.length; i += 1) {
            if (!shown[saThumbs.order[i]]) { index = i; break; }
          }
          if (index < 0) return;
          var evicted = saThumbs.order.splice(index, 1)[0];
          saThumbs.revoke(evicted);
        }
      },
      revoke: function (id) {
        var url = saThumbs.cache[id];
        delete saThumbs.cache[id];
        if (url) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }
      },
      fail: function (id, code) {
        saThumbs.failed[id] = SA_THUMB_REASON[code] || "items.thumb.unavailable";
        saThumbs.repaint(id);
      },
      repaint: function (id) {
        saThumbs.boxes.forEach(function (entry) {
          if (entry.asset.assetId !== id) return;
          if (Object.prototype.hasOwnProperty.call(saThumbs.cache, id)) saThumbs.paint(entry, saThumbs.cache[id]);
          else saThumbs.placeholder(entry, saThumbs.failed[id]);
        });
      },
      paint: function (entry, url) {
        var box = entry.box;
        saUtil.clear(box);
        box.className = "sa-thumb-media";
        var img = saUtil.el("img", "sa-thumb-img");
        img.setAttribute("alt", "");
        img.setAttribute("decoding", "async");
        img.setAttribute("src", url);   // 只可能是本页用工具回包字节建出的 blob: 对象地址
        box.appendChild(img);
      },
      /* 占位：类型图标 + 扩展名；有原因时改写成原因 */
      placeholder: function (entry, reasonKey) {
        saItems.fileArt(entry.box, saUtil.fileArt(entry.asset), reasonKey ? saI18n.t(reasonKey) : "");
      },
      /* 换绑、清空、关闭：队列与缓存全清，在途结果一律丢弃 */
      reset: function () {
        saThumbs.token += 1;
        if (saThumbs.timer != null) { clearTimeout(saThumbs.timer); saThumbs.timer = null; }
        saThumbs.queue = [];
        saThumbs.boxes = [];
        saThumbs.failed = {};
        saThumbs.order.slice().forEach(saThumbs.revoke);
        saThumbs.order = [];
      },
      stats: function () {
        return { active: saThumbs.active, queued: saThumbs.queue.length, cached: saThumbs.order.length, failed: Object.keys(saThumbs.failed).length };
      }
    };
