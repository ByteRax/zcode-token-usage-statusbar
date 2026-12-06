    /* ---------- 缩略图管线（界面分册 §14）----------
       只有「图片、可用、有内容」的资源才有缩略图，其余一律占位。条目行挂载时 attach、卸载时 detach；
       调度器同一时刻最多 3 个在途（后挂载的先，可见优先）；结果按资源 id 记进内存缓存（LRU 至多 240 张，
       淘汰与 reset 时立刻 revokeObjectURL）。失败也记原因，同一页面生命周期内不重试。不落盘。 */
    var SA_THUMB_MAX_ACTIVE = 3;
    var SA_THUMB_CACHE_MAX = 240;
    var SA_THUMB_EDGE = 320;
    var SA_THUMB_SMALL_EDGE = 200;
    var SA_THUMB_BYTES = 128 * 1024;
    /* 工具回 too_large（原图超过缩略图源的上限，或超过像素上限）是「图片过大」；页面侧编码降级之后仍超 128 KiB
       （thumb_too_large）才是「缩略图过大」——两种原因各说各的（界面分册 §14；2026-12-06 真机上 19 MB 的原图挂着「缩略图过大」） */
    var SA_THUMB_REASON = { unsupported_mime: "items.thumb.unsupported", too_large: "items.thumb.imageTooLarge", thumb_too_large: "items.thumb.tooLarge",
      denied: "items.thumb.denied",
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
      /* 谁有缩略图：type 图片、可用、有内容（mime 不设限——SVG 等由数据层回 unsupported_mime，页面照实给原因） */
      eligible: function (asset) {
        return !!asset && asset.type === "image" && asset.availability === "available" && !!asset.hasContent;
      },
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
        if (!entry.asset) return;
        if (saItems.isUnavailable(entry.asset)) { saThumbs.placeholder(entry, "items.thumb.unavailable"); return; }   // 未知（引用核对前）走下面的常规占位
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
          /* 失败应答不走 error 通道而是 {state: "<错误码>"}：这里不查 state 就会拿 undefined 去解码 */
          var d = r.data;
          if (!d || d.state !== "ok") {
            if (token === saThumbs.token) saThumbs.fail(id, d && typeof d.state === "string" && d.state ? d.state : "unavailable");
            return;
          }
          if (token !== saThumbs.token) return;
          saThumbs.decode(d).then(function (url) {
            if (token !== saThumbs.token) { URL.revokeObjectURL(url); return; }
            saThumbs.remember(id, url);
            saThumbs.repaint(id);
          }, function (reason) {
            if (token !== saThumbs.token) return;
            saThumbs.fail(id, reason);
          });
        });
      },
      /* base64 → 位图 → Canvas 缩到长边 320 → WebP 0.85（超 128 KiB 降 0.6，仍超缩到长边 200；再超判过大）→ 对象地址 */
      decode: function (data) {
        var bytes = saUtil.b64ToBytes(data.data);
        if (!bytes) return Promise.reject("unavailable");   // base64 不合法（契约外）：按「暂不可用」占位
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
          function encode(canvas, quality) {
            return saThumbs.toBlob(canvas, "image/webp", quality).then(function (blob) {
              if (blob && blob.size > SA_THUMB_BYTES && quality > 0.6) return saThumbs.toBlob(canvas, "image/webp", 0.6);
              return blob;
            });
          }
          function finish(blob) {
            if (source.close) { try { source.close(); } catch (e) { /* ignore */ } }
            if (!blob) throw "unavailable";
            if (blob.size > SA_THUMB_BYTES) throw "thumb_too_large";
            return URL.createObjectURL(blob);
          }
          return encode(scaled(SA_THUMB_EDGE), 0.85).then(function (blob) {
            return blob && blob.size > SA_THUMB_BYTES ? encode(scaled(SA_THUMB_SMALL_EDGE), 0.6) : blob;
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
            img.onerror = function () { URL.revokeObjectURL(url); reject("undecodable"); };   // 数据层只发四种位图的字节：解不开就是解不开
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
        var at = saThumbs.order.indexOf(id);
        if (at >= 0) saThumbs.order.splice(at, 1);   // 重新命中就挪到队尾（LRU 而不是 FIFO）
        else if (saThumbs.cache[id] && saThumbs.cache[id] !== url) saThumbs.revoke(id);
        saThumbs.order.push(id);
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
      /* 原因只认工具回包的错误码：已知的转成文案键；artifact_missing 文案同「原文件不可用」；
         其余（解码器抛的是 DOMException，不是字符串码；或契约外的码）一律是「无法解码」——
         文件在、状态列写「可用」的卡片不能挂「原文件不可用」（2026-12-06 真机取证） */
      fail: function (id, code) {
        saThumbs.failed[id] = SA_THUMB_REASON[code] || (code === "artifact_missing" ? "items.thumb.unavailable" : "items.thumb.undecodable");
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
      /* 占位：没有原因时是类型图标 + 扩展名；有原因（不可用、失败）时是警示图标 + 原因文字 */
      placeholder: function (entry, reasonKey) {
        var box = entry.box;
        var note = reasonKey ? saI18n.t(reasonKey) : "";
        if (!note) { saItems.fileArt(box, saUtil.fileArt(entry.asset)); return; }
        saUtil.clear(box);
        box.className = "sa-thumb-media sa-fileart";
        var warn = saUtil.icon("alert", "sa-icon-lg");
        warn.style.setProperty("color", "var(--sa-warning)");
        saUtil.add(box, warn, saUtil.el("span", "sa-fileart-note", { text: note }));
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
