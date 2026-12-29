    /* ---------- 图片传输（100% 复刻参考项目粘贴/拖拽直传模型；原 T062 演进）----------
       本分片自包含实现编辑器图片上传，不改 60-composer 的内部状态：paste／dragover／drop 监听委托
       挂在编辑器容器 #zc-composer 上（该容器由壳建一次、composer 重渲染只清子节点不换容器）；插入
       与占位符替换直接操作 ZC.composer.activeTextarea() 暴露的当前编辑目标并派发 input（composer
       自有监听负责草稿同步）。与参考项目同款流程：
       - 粘贴／拖入／本地选择（插图弹层「选择本地图片上传」）→ 在光标处插占位 `![Uploading <名>...]()`
         （无尾随空格，邻接补空格由插入逻辑统一负责；重名自动加序号）→ 读文件 → 自动经
         community_upload（confirmed 由这里补；altText＝净化后的原文件名 ≤80，参考
         sanitizeUploadedImageAltText 口径）上传；
       - 粘贴／拖拽先扫 dataTransfer.items（getAsFile）再回退 files（参考 extractImageFilesFromTransfer
         同款——边缘来源的图片只经 items 暴露时不漏）；
       - 成功把占位 token 精确替换为后端 markdown 并 toast；失败删除占位 token，编辑器内上传反馈条
         （.zc-comp-upload-bar，由 ZC.composer.feedback 驱动）给原因＋[改用外链插入]＋[×]，未连接
         时另有 [连接 GitHub]（走唯一授权条入口 ZC.composer.connect(null)）；
       - 未配置上传目标（community_upload_target 回 enabled:false）＝反馈条「未配置上传目标」＋[去配置]
         （我们独有；占位保留，配置保存成功后自动续传）；多文件串行逐个上传；
       - 反馈条状态存本模块（composer 重渲染摘走后由 reattach 依状态补挂，零轮询零请求）。
       纪律（保留既有安全面）：
       - 上传目标零默认：页面经 community_upload_target 工具读取「用户明示授权的公开存储目标」，
         未配置（enabled:false）→ 不发起任何上传；绝不自动创建仓库，不内嵌任何仓库地址／URL 字面量。
       - 粘贴／拖入内容是不可信输入：文件类型双校验（MIME 白名单＋扩展名白名单且同族，svg 一律拒）、
         1B..5MB 大小闸；拒绝时只提示原因，不发起任何请求。
       - 纯度：零周期定时器（仅 state 变化后补挂的一次性 setTimeout(0)）；mount 时零工具调用（目标
         读取只在首个文件出现时发生）；面板挂在 #zc-composer 内部（不改九挂载点顺序）。
       - 登记位：init 里把本模块挪到 composer 之前（逆序卸载时 composer 先于 upload 卸载；
         tests/community-view-upload.test.cjs 钉住「upload 紧邻 composer 之前」）。 */
    var ZC_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;   // 与扩展侧 community-upload 同一上限（解码后）
    var ZC_UPLOAD_MIME = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
    var ZC_UPLOAD_EXT = { png: "png", jpg: "jpg", jpeg: "jpg", gif: "gif", webp: "webp" };
    var ZC_UPLOAD_ERR = { type: 1, large: 1, empty: 1, read_failed: 1, read_unsupported: 1, busy: 1, not_connected: 1, no_target: 1, not_logged_in: 1, rate_limited: 1, network: 1, write_failed: 1, timeout: 1, unknown_outcome: 1, invalid_input: 1, invalid_data: 1, cancelled: 1, confirm: 1, bad_target: 1 };
    var ZC_UPLOAD = {
      listeners: [], unsub: null, timer: null, styleEl: null,
      gen: 0, sending: false, job: null, queue: [], seq: 0,
      target: null, showConfig: false, configError: "", notice: "", feedback: null,
      configDraft: { owner: "", repo: "", path: "", branch: "" }
    };
    var ZC_UPLOAD_STRINGS = {
      zh: {
        "upload.uploadingToast": "正在上传图片 ({name})...",
        "upload.successToast": "图片上传成功，已插入正文",
        "upload.openUrlFallback": "改用外链插入",
        "upload.noTarget": "未配置上传目标",
        "upload.configure": "去配置",
        "upload.connect": "浏览器免密连接 GitHub",
        "upload.close": "关闭",
        "upload.authNeeded": "免密连接 GitHub 后即可直接粘贴/拖拽上传图片，也可改用 HTTPS 外链",
        "upload.config.open": "配置存储目标…",
        "upload.config.save": "保存目标",
        "upload.config.hint": "目标须是你自己拥有、愿意公开的 GitHub 仓库目录；保存后图片将公开到该地址",
        "upload.config.owner": "仓库所有者",
        "upload.config.repo": "仓库",
        "upload.config.path": "目录",
        "upload.config.branch": "分支",
        "upload.config.confirm": "我确认该目录可公开用于社区图片",
        "upload.scope.visible": "上传后这张图片将公开可访问：{url}",
        "upload.scope.none": "未配置图片存储目标，已禁用上传",
        "upload.scope.checking": "正在检查存储目标…",
        "upload.scope.failed": "存储目标读取失败，已禁用上传",
        "upload.notice.saved": "已设为存储目标，图片将公开到 {url}",
        "upload.err.type": "不支持的图片类型：仅支持 PNG、JPEG、GIF、WebP",
        "upload.err.large": "图片超过 5 MB 上限",
        "upload.err.empty": "图片内容为空",
        "upload.err.read_failed": "读取图片失败，请重试",
        "upload.err.read_unsupported": "当前环境无法读取图片内容",
        "upload.err.busy": "上一张还在上传，请稍候",
        "upload.err.not_connected": "免密连接 GitHub 后即可直接粘贴/拖拽上传图片，也可改用 HTTPS 外链",
        "upload.err.no_target": "未配置图片存储目标，已禁用上传",
        "upload.err.not_logged_in": "免密连接 GitHub 后即可直接粘贴/拖拽上传图片，也可改用 HTTPS 外链",
        "upload.err.rate_limited": "上传过于频繁，请稍后再试",
        "upload.err.network": "网络异常，请稍后重试",
        "upload.err.write_failed": "上传失败，请稍后重试",
        "upload.err.timeout": "上传超时：结果未知，可能已成功，请先在目标仓库确认",
        "upload.err.unknown_outcome": "结果未知：文件可能已上传，请先在目标仓库确认，不要盲目重传（重传会另存新文件）",
        "upload.err.invalid_input": "输入不符合要求",
        "upload.err.invalid_data": "图片数据无效",
        "upload.err.cancelled": "已取消",
        "upload.err.confirm": "请先勾选确认",
        "upload.err.bad_target": "目标格式不正确（检查所有者、仓库、目录与分支）",
        "upload.err.insert_failed": "已上传但未能插入编辑器，图片地址：{url}"
      },
      en: {
        "upload.uploadingToast": "Uploading image ({name})...",
        "upload.successToast": "Image uploaded and inserted.",
        "upload.openUrlFallback": "Insert HTTPS URL",
        "upload.noTarget": "No upload target configured",
        "upload.configure": "Set up",
        "upload.connect": "Passwordless GitHub Auth",
        "upload.close": "Close",
        "upload.authNeeded": "Connect GitHub to upload images directly, or insert an HTTPS image URL.",
        "upload.config.open": "Configure target…",
        "upload.config.save": "Save target",
        "upload.config.hint": "Pick a repository directory you own and agree to make public; uploaded images will be public there",
        "upload.config.owner": "Owner",
        "upload.config.repo": "Repository",
        "upload.config.path": "Directory",
        "upload.config.branch": "Branch",
        "upload.config.confirm": "I confirm this directory may be used for public community images",
        "upload.scope.visible": "This image will be publicly accessible after upload: {url}",
        "upload.scope.none": "No image storage target configured; upload is disabled",
        "upload.scope.checking": "Checking storage target…",
        "upload.scope.failed": "Could not read the storage target; upload is disabled",
        "upload.notice.saved": "Storage target saved; images will be public under {url}",
        "upload.err.type": "Unsupported image type: PNG, JPEG, GIF or WebP only",
        "upload.err.large": "Image exceeds the 5 MB limit",
        "upload.err.empty": "The image is empty",
        "upload.err.read_failed": "Reading the image failed; try again",
        "upload.err.read_unsupported": "This environment cannot read image data",
        "upload.err.busy": "Previous upload is still in progress; please wait",
        "upload.err.not_connected": "Connect GitHub to upload images directly, or insert an HTTPS image URL.",
        "upload.err.no_target": "No image storage target configured; upload is disabled",
        "upload.err.not_logged_in": "Connect GitHub to upload images directly, or insert an HTTPS image URL.",
        "upload.err.rate_limited": "Uploading too frequently; try again later",
        "upload.err.network": "Network error; try again later",
        "upload.err.write_failed": "Upload failed; try again later",
        "upload.err.timeout": "Upload timed out: outcome unknown, it may have succeeded; check the target repository first",
        "upload.err.unknown_outcome": "Outcome unknown: the file may have been uploaded. Check the target repository first; do not retry blindly (a retry stores a new file)",
        "upload.err.invalid_input": "Input does not meet the requirements",
        "upload.err.invalid_data": "Invalid image data",
        "upload.err.cancelled": "Cancelled",
        "upload.err.confirm": "Confirm first",
        "upload.err.bad_target": "Invalid target (check owner, repository, directory and branch)",
        "upload.err.insert_failed": "Uploaded but could not insert into the editor; image URL: {url}"
      }
    };
    function zcUploadT(key, vars) {
      return zcT("upload." + key, vars);
    }
    function zcUploadTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_UPLOAD.listeners.push({ node: node, type: type, fn: fn });
    }
    /* ---------- 类型与大小（不可信输入的双校验）---------- */
    function zcUploadExtOf(name) {
      var s = typeof name === "string" ? name : "";
      var at = s.lastIndexOf(".");
      if (at < 0 || at === s.length - 1) return "";
      return s.slice(at + 1).toLowerCase();
    }
    /* 双校验：MIME 在白名单且扩展名在白名单且同族（svg 的 MIME 与扩展名都不在表内，必拒）。 */
    function zcUploadTypeOk(mime, name) {
      var family = ZC_UPLOAD_MIME[mime];
      if (!family) return false;
      return ZC_UPLOAD_EXT[zcUploadExtOf(name)] === family;
    }
    /* 扫描文件清单：按序挑出全部可上传图片，记录首个拒绝原因（有文件但全被拒时给原因提示）。 */
    function zcUploadScan(files) {
      var out = { picked: [], reason: "", sawFile: false };
      if (!files || typeof files.length !== "number") return out;
      for (var i = 0; i < files.length; i += 1) {
        var f = files[i];
        if (!f || typeof f !== "object") continue;
        out.sawFile = true;
        var mime = typeof f.type === "string" ? f.type : "";
        if (mime.indexOf("image/") !== 0) continue;
        var size = typeof f.size === "number" && isFinite(f.size) ? f.size : -1;
        var name = typeof f.name === "string" ? f.name : "";
        if (!zcUploadTypeOk(mime, name)) { if (!out.reason) out.reason = "type"; continue; }
        if (size < 1) { if (!out.reason) out.reason = "empty"; continue; }
        if (size > ZC_UPLOAD_MAX_BYTES) { if (!out.reason) out.reason = "large"; continue; }
        out.picked.push({ file: f, name: name || "image." + ZC_UPLOAD_MIME[mime], size: size, type: mime });
      }
      return out;
    }
    /* ---------- 编辑目标与占位 token ---------- */
    function zcUploadActiveTa() {
      if (ZC.composer && typeof ZC.composer.activeTextarea === "function") {
        var ta = ZC.composer.activeTextarea();
        if (ta) return ta;
      }
      var host = document.getElementById("zc-composer");
      return host ? host.querySelector("textarea.zc-comp-editor") : null;
    }
    function zcUploadFireInput(ta) {
      if (!ta) return;
      if (typeof ta.fire === "function") { ta.fire("input", {}); return; }
      if (typeof ta.dispatchEvent === "function" && typeof window.Event === "function") {
        try { ta.dispatchEvent(new window.Event("input", { bubbles: true })); } catch (e) { /* 派发失败不阻断 */ }
      }
    }
    /* 占位 token（参考 L11377 逐字）：无尾随空格——邻接补空格由 zcUploadInsertAtCursor 统一负责 */
    function zcUploadMakeToken(name) {
      var base = "![Uploading " + name + "...]()";
      var ta = zcUploadActiveTa();
      var value = ta && typeof ta.value === "string" ? ta.value : "";
      if (value.indexOf(base) < 0) return base;
      ZC_UPLOAD.seq += 1;
      return "![Uploading image-" + ZC_UPLOAD.seq + "-" + name + "...]()";
    }
    function zcUploadInsertAtCursor(ta, text) {
      if (!ta) return false;
      var value = typeof ta.value === "string" ? ta.value : "";
      var start = typeof ta.selectionStart === "number" ? ta.selectionStart : value.length;
      var end = typeof ta.selectionEnd === "number" ? ta.selectionEnd : start;
      if (start > value.length) start = value.length;
      if (end > value.length) end = value.length;
      if (end < start) end = start;
      var before = value.slice(0, start);
      var after = value.slice(end);
      var padBefore = before !== "" && !/[\s]$/.test(before) ? " " : "";
      var padAfter = after !== "" && !/^[\s]/.test(after) ? " " : "";
      var head = before + padBefore;
      var tail = padAfter + after;
      ta.value = head + text + tail;
      var cursor = (head + text + padAfter).length;
      ta.selectionStart = cursor;
      ta.selectionEnd = cursor;
      zcUploadFireInput(ta);
      return true;
    }
    /* 在任一可见编辑器里找含 token 的那个；替换／删除后派发 input。找不到时退化：替换＝末尾追加。 */
    function zcUploadTaWithToken(token) {
      var host = document.getElementById("zc-composer");
      var list = host ? host.querySelectorAll("textarea.zc-comp-editor") : [];
      for (var i = 0; i < list.length; i += 1) {
        if (typeof list[i].value === "string" && list[i].value.indexOf(token) >= 0) return list[i];
      }
      return null;
    }
    function zcUploadReplaceToken(token, markdown) {
      var ta = zcUploadTaWithToken(token);
      if (!ta) {
        ta = zcUploadActiveTa();
        if (!ta) return false;
        var value0 = typeof ta.value === "string" ? ta.value : "";
        ta.value = (value0 === "" ? "" : value0 + " ") + markdown;
        zcUploadFireInput(ta);
        return true;
      }
      var value = ta.value;
      var at = value.indexOf(token);
      ta.value = value.slice(0, at) + markdown + value.slice(at + token.length);
      zcUploadFireInput(ta);
      return true;
    }
    function zcUploadRemoveToken(token) {
      var ta = zcUploadTaWithToken(token);
      if (!ta) return false;
      var value = ta.value;
      var at = value.indexOf(token);
      ta.value = value.slice(0, at) + value.slice(at + token.length);
      zcUploadFireInput(ta);
      return true;
    }
    /* ---------- 反馈条（状态存这里，DOM 由 composer 承载）---------- */
    function zcUploadSetFeedback(fb) {
      ZC_UPLOAD.feedback = fb && typeof fb === "object" ? fb : null;
      zcUploadSyncFeedback();
    }
    function zcUploadSyncFeedback() {
      if (!ZC.composer || typeof ZC.composer.feedback !== "object" || ZC.composer.feedback === null) return;
      if (ZC_UPLOAD.feedback) ZC.composer.feedback.show(ZC_UPLOAD.feedback);
      else ZC.composer.feedback.hide();
    }
    function zcUploadErrText(code) {
      var key = ZC_UPLOAD_ERR[code] ? "err." + code : "err.write_failed";
      return zcUploadT(key);
    }
    function zcUploadToastErr(code) {
      zcUploadToastOk(zcUploadErrText(code));
    }
    /* altText（P2-2）：取原文件名（去目录、剥 [ ] ( ) < > ` 与控制字符、压平空白、截 80），
       敏感串命中或清洗后为空一律回退 "image"——写进正文的 alt 只描述文件，不外泄路径（参考
       sanitizeUploadedImageAltText 同口径；敏感判定复用 composer 的 SENSITIVE_RE）。 */
    function zcUploadAltText(name) {
      var raw = typeof name === "string" ? name.replace(/\\/g, "/") : "";
      var at = raw.lastIndexOf("/");
      var baseName = (at >= 0 ? raw.slice(at + 1) : raw).trim();
      if (baseName === "") return "image";
      if (typeof zcComposerSensitive === "function" && zcComposerSensitive(baseName)) return "image";
      var cleaned = baseName
        .replace(/[\r\n\t\0\[\]()<>`]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
      return cleaned || "image";
    }
    /* ---------- 读取与自动上传（占位先插、串行队列）---------- */
    function zcUploadIngest(files) {
      var scan = zcUploadScan(files);
      if (!scan.sawFile) return false;
      if (scan.picked.length === 0) {
        zcUploadToastErr(scan.reason || "type");
        return true;
      }
      ZC_UPLOAD.queue = ZC_UPLOAD.queue.concat(scan.picked.slice(1));
      zcUploadAdopt(scan.picked[0]);
      return true;
    }
    function zcUploadAdopt(picked) {
      ZC_UPLOAD.gen += 1;
      var myGen = ZC_UPLOAD.gen;
      var ta = zcUploadActiveTa();
      if (!ta) { zcUploadNext(); return; }
      var token = zcUploadMakeToken(picked.name);
      zcUploadInsertAtCursor(ta, token);
      ZC_UPLOAD.job = { token: token, name: picked.name, size: picked.size, type: picked.type, data: "", reading: true, blocked: false };
      zcUploadSetFeedback({ text: zcUploadT("uploadingToast", { name: picked.name }), closable: false });
      zcUploadEnsureTarget();
      zcUploadRead(picked.file, myGen);
    }
    function zcUploadFailRead(code) {
      var job = ZC_UPLOAD.job;
      if (!job) return;
      zcUploadRemoveToken(job.token);
      ZC_UPLOAD.job = null;
      zcUploadSetFeedback({ text: zcUploadErrText(code), fallback: true, closable: true });
      zcUploadToastErr(code);
      zcUploadNext();
    }
    function zcUploadRead(file, myGen) {
      var FR = typeof window !== "undefined" ? window.FileReader : null;
      if (typeof FR !== "function") { zcUploadFailRead("read_unsupported"); return; }
      var reader;
      try { reader = new FR(); } catch (e) { zcUploadFailRead("read_unsupported"); return; }
      reader.onload = function () {
        if (myGen !== ZC_UPLOAD.gen || !ZC_UPLOAD.job) return;
        var result = String(reader.result);
        var mark = ";base64,";
        var at = result.indexOf(mark);
        if (at <= 5 || result.indexOf("data:") !== 0 || result.slice(5, at) !== ZC_UPLOAD.job.type) {
          zcUploadFailRead("type");
          return;
        }
        var data = result.slice(at + mark.length);
        if (data === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) { zcUploadFailRead("read_failed"); return; }
        ZC_UPLOAD.job.data = data;
        ZC_UPLOAD.job.reading = false;
        zcUploadEvaluate();
      };
      reader.onerror = function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        zcUploadFailRead("read_failed");
      };
      try { reader.readAsDataURL(file); } catch (e) { zcUploadFailRead("read_failed"); }
    }
    /* ---------- 存储目标（页面零默认；读取只在首个文件出现时发生一次）---------- */
    function zcUploadEnsureTarget() {
      if (ZC_UPLOAD.target) { zcUploadEvaluate(); return; }
      var call;
      try {
        call = ZC.api.call("community_upload_target", { action: "get" });
      } catch (e) {
        ZC_UPLOAD.target = { loaded: true, enabled: false, target: null, publicUrl: null, failed: true };
        zcUploadEvaluate();
        return;
      }
      var myGen = ZC_UPLOAD.gen;
      call.then(function (res) {
        if (myGen !== ZC_UPLOAD.gen) return;
        var data = res && res.ok && res.data && typeof res.data === "object" ? res.data : null;
        var target = data && data.target && typeof data.target === "object" ? data.target : null;
        ZC_UPLOAD.target = {
          loaded: true,
          enabled: data !== null && data.enabled === true && target !== null,
          target: target,
          publicUrl: data && typeof data.publicUrl === "string" ? data.publicUrl : null,
          failed: data === null
        };
        zcUploadEvaluate();
      }, function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        ZC_UPLOAD.target = { loaded: true, enabled: false, target: null, publicUrl: null, failed: true };
        zcUploadEvaluate();
      });
    }
    function zcUploadEvaluate() {
      var job = ZC_UPLOAD.job;
      if (!job || job.reading || ZC_UPLOAD.sending) return;
      var t = ZC_UPLOAD.target;
      if (!t) return;   /* 目标读取在途：回包后由 ensureTarget 再评估 */
      if (!t.enabled) {
        if (!job.blocked) {
          job.blocked = true;
          zcUploadSetFeedback({ text: zcUploadT("noTarget"), configure: true, closable: true });
        }
        return;
      }
      zcUploadStart();
    }
    function zcUploadStart() {
      var job = ZC_UPLOAD.job;
      if (!job || job.reading || ZC_UPLOAD.sending) return;
      var t = ZC_UPLOAD.target;
      if (!t || !t.enabled) return;
      ZC_UPLOAD.sending = true;
      /* myGen 只捕获不自增：与读文件段同代（gen 由 adopt／dismiss／unmount 推进——自增会让
         排队续传的第二份文件在读完成后被自家守卫丢弃，队列断流） */
      var myGen = ZC_UPLOAD.gen;
      zcUploadSetFeedback({ text: zcUploadT("uploadingToast", { name: job.name }), closable: false });
      var call;
      try {
        call = ZC.api.call("community_upload", {
          data: job.data, contentType: job.type, confirmed: true,
          altText: zcUploadAltText(job.name)
        });
      } catch (e) {
        ZC_UPLOAD.sending = false;
        zcUploadFailJob("network");
        return;
      }
      call.then(function (res) {
        if (myGen !== ZC_UPLOAD.gen) return;   /* 卸载／换文件后的迟到回包：丢弃，不插入不报错 */
        ZC_UPLOAD.sending = false;
        if (res && res.ok && res.data && typeof res.data.url === "string" && res.data.url !== "") {
          var md = typeof res.data.markdown === "string" && res.data.markdown !== ""
            ? res.data.markdown
            : "![" + job.name + "](" + res.data.url + ")";
          zcUploadReplaceToken(job.token, md);
          ZC_UPLOAD.job = null;
          zcUploadSetFeedback(null);
          zcUploadToastOk(zcUploadT("successToast"));
          zcUploadNext();
          return;
        }
        var code = res && typeof res.code === "string" && ZC_UPLOAD_ERR[res.code] ? res.code : (res && typeof res.error === "string" && ZC_UPLOAD_ERR[res.error] ? res.error : "network");
        zcUploadFailJob(code);
      }, function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        ZC_UPLOAD.sending = false;
        zcUploadFailJob("network");
      });
    }
    /* 失败收口：删占位 token、反馈条给原因（未连接时另有连接钮）、toast、队尾续传 */
    function zcUploadFailJob(code) {
      var job = ZC_UPLOAD.job;
      if (!job) return;
      zcUploadRemoveToken(job.token);
      ZC_UPLOAD.job = null;
      var auth = code === "not_connected" || code === "not_logged_in";
      zcUploadSetFeedback({
        text: zcUploadErrText(code),
        connect: auth, fallback: true, closable: true
      });
      zcUploadToastErr(code);
      zcUploadNext();
    }
    function zcUploadNext() {
      if (ZC_UPLOAD.queue.length === 0) return;
      var next = ZC_UPLOAD.queue.shift();
      zcUploadAdopt(next);
    }
    function zcUploadDismissFeedback() {
      ZC_UPLOAD.gen += 1;
      if (ZC_UPLOAD.job && ZC_UPLOAD.job.token) zcUploadRemoveToken(ZC_UPLOAD.job.token);
      ZC_UPLOAD.job = null;
      ZC_UPLOAD.queue = [];
      zcUploadSetFeedback(null);
    }
    /* ---------- toast（轻量：只用于上传链；composer 的 toast 体系不跨模块复用）---------- */
    function zcUploadToastOk(text) {
      /* 2026-12-29：全局 toast 的显隐时序（is-shown 类＋时长＋截断）统一归 60-composer——
         全局样式里 .zc-toast 基态透明，只靠 hidden=false 的旧直显路径会看不见 */
      try {
        if (typeof ZC.composer === "object" && ZC.composer && typeof ZC.composer.toast === "function") { ZC.composer.toast(text); return; }
      } catch (e) { /* 回退到本模块的直显路径 */ }
      var host = document.getElementById("zc-toast");
      if (!host) return;
      zcClear(host);
      host.appendChild(document.createTextNode(text));
      host.hidden = false;
      if (host.classList) host.classList.add("is-shown");
      setTimeout(function () {
        if (host.textContent === text) { if (host.classList) host.classList.remove("is-shown"); host.hidden = true; zcClear(host); }
      }, 3200);
    }
    /* ---------- 粘贴／拖拽（委托在 #zc-composer 上）----------
       先扫 dataTransfer.items（kind 为 file 或缺省且带 getAsFile）逐个 getAsFile，空了再回退
       files——部分来源（截图工具／跨应用拖拽）的图片只经 items 暴露（参考
       extractImageFilesFromTransfer 同款）；初筛只认图片形态，严格双校验仍由 zcUploadScan 把关。 */
    function zcUploadHasFiles(dt) {
      var types = dt && dt.types;
      if (!types || typeof types.length !== "number") return false;
      for (var i = 0; i < types.length; i += 1) {
        if (String(types[i]) === "Files") return true;
      }
      return false;
    }
    function zcUploadIsImageFile(f) {
      if (!f || typeof f !== "object") return false;
      var mime = typeof f.type === "string" ? f.type.toLowerCase() : "";
      if (mime.indexOf("image/") === 0) return true;
      var ext = zcUploadExtOf(typeof f.name === "string" ? f.name : "");
      return ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif" || ext === "webp";
    }
    function zcUploadFilesFromTransfer(dt) {
      var out = [];
      var items = dt && dt.items && typeof dt.items.length === "number" ? dt.items : null;
      if (items) {
        for (var i = 0; i < items.length; i += 1) {
          var item = items[i];
          if (!item || typeof item !== "object") continue;
          var mime = typeof item.type === "string" ? item.type.toLowerCase() : "";
          var isFileKind = !item.kind || item.kind === "file";
          if (isFileKind && (mime.indexOf("image/") === 0 || typeof item.getAsFile === "function")) {
            var f = typeof item.getAsFile === "function" ? item.getAsFile() : null;
            if (f && zcUploadIsImageFile(f)) out.push(f);
          }
        }
      }
      if (out.length > 0) return out;
      var files = dt && dt.files && typeof dt.files.length === "number" ? dt.files : null;
      if (files) {
        for (var j = 0; j < files.length; j += 1) {
          if (files[j] && zcUploadIsImageFile(files[j])) out.push(files[j]);
        }
      }
      return out;
    }
    function zcUploadDragBox() {
      var host = document.getElementById("zc-composer");
      return host ? host.querySelector(".zc-comp") : null;
    }
    function zcUploadDragClass(on) {
      var box = zcUploadDragBox();
      if (box && box.classList) box.classList.toggle("is-dragover", on === true);
    }
    function zcUploadOnDragover(ev) {
      if (!ev || !zcUploadHasFiles(ev.dataTransfer)) return;
      ev.preventDefault();   /* 允许 drop：文件拖拽的浏览器默认行为是打开文件，必须拦 */
      if (ev.dataTransfer && typeof ev.dataTransfer === "object") ev.dataTransfer.dropEffect = "copy";
      zcUploadDragClass(true);
    }
    function zcUploadOnDragleave() {
      zcUploadDragClass(false);
    }
    function zcUploadOnDrop(ev) {
      zcUploadDragClass(false);
      if (!ev) return;
      var dt = ev.dataTransfer;
      if (!dt) return;
      var files = zcUploadFilesFromTransfer(dt);
      if (files.length === 0 && !zcUploadHasFiles(dt)) return;   /* 非文件拖拽不拦截 */
      if (ev.preventDefault) ev.preventDefault();   /* 有文件参与就拦默认（防整页导航） */
      zcUploadIngest(files);
    }
    function zcUploadOnPaste(ev) {
      if (!ev) return;
      var dt = ev.clipboardData;
      if (!dt) return;
      var files = zcUploadFilesFromTransfer(dt);
      if (files.length === 0) return;   /* 纯文本粘贴不拦截 */
      if (ev.preventDefault) ev.preventDefault();
      zcUploadIngest(files);
    }
    /* ---------- 配置存储目标（工具回显公开地址后展示，页面不自拼任何 URL）---------- */
    function zcUploadPanel() {
      return document.getElementById("zc-upload-panel");
    }
    function zcUploadOpenConfig() {
      ZC_UPLOAD.showConfig = true;
      ZC_UPLOAD.configError = "";
      zcUploadRenderPanel();
    }
    function zcUploadEnsurePanel() {
      var host = document.getElementById("zc-composer");
      if (!host) return null;
      var panel = zcUploadPanel();
      if (!panel) {
        panel = zcEl("div", { id: "zc-upload-panel", class: "zc-up", role: "group", "aria-label": zcUploadT("config.open") });
      }
      if (panel.parentNode !== host) host.appendChild(panel);
      return panel;
    }
    function zcUploadScopeUrl() {
      var t = ZC_UPLOAD.target;
      if (!t || !t.enabled || !t.target || typeof t.publicUrl !== "string") return "";
      var dir = typeof t.target.path === "string" ? t.target.path : "";
      return dir === "" ? t.publicUrl : t.publicUrl + "/" + dir + "/";
    }
    function zcUploadBuildConfig(panel) {
      var form = zcEl("div", { class: "zc-up-form" });
      form.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("config.hint") }));
      var fields = [
        ["zc-up-owner", "config.owner", "text"], ["zc-up-repo", "config.repo", "text"],
        ["zc-up-path", "config.path", "text"], ["zc-up-branch", "config.branch", "text"]
      ];
      fields.forEach(function (one) {
        var row = zcEl("label", { class: "zc-up-field" });
        row.appendChild(zcEl("span", { text: zcUploadT(one[1]) }));
        var input = zcEl("input", { id: one[0], type: "text", value: ZC_UPLOAD.configDraft[one[0].replace("zc-up-", "")] });
        row.appendChild(input);
        form.appendChild(row);
      });
      var agree = zcEl("label", { class: "zc-up-field" });
      var check = zcEl("input", { id: "zc-up-confirm", type: "checkbox" });
      agree.appendChild(check);
      agree.appendChild(zcEl("span", { text: zcUploadT("config.confirm") }));
      form.appendChild(agree);
      if (ZC_UPLOAD.configError !== "") {
        form.appendChild(zcEl("p", { class: "zc-up-error", text: zcUploadErrText(ZC_UPLOAD.configError) }));
      }
      var actions = zcEl("div", { class: "zc-up-actions" });
      var save = zcEl("button", { id: "zc-up-save", class: "zc-btn zc-btn-primary", type: "button", text: zcUploadT("config.save") });
      zcUploadTrack(save, "click", zcUploadSaveTarget);
      actions.appendChild(save);
      var back = zcEl("button", { id: "zc-up-config-cancel", class: "zc-btn", type: "button", text: zcUploadT("close") });
      zcUploadTrack(back, "click", function () {
        ZC_UPLOAD.showConfig = false;
        ZC_UPLOAD.configError = "";
        var panelNow = zcUploadPanel();
        if (panelNow && panelNow.parentNode) panelNow.parentNode.removeChild(panelNow);
      });
      actions.appendChild(back);
      form.appendChild(actions);
      panel.appendChild(form);
    }
    function zcUploadRenderPanel() {
      if (!ZC_UPLOAD.showConfig) return;
      var panel = zcUploadEnsurePanel();
      if (!panel) return;
      ZC_UPLOAD.listeners = ZC_UPLOAD.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
      zcClear(panel);
      var t = ZC_UPLOAD.target;
      var scopeUrl = zcUploadScopeUrl();
      if (!t) panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.checking") }));
      else if (t.enabled && scopeUrl !== "") panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.visible", { url: scopeUrl }) }));
      else if (t.failed) panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.failed") }));
      else panel.appendChild(zcEl("p", { class: "zc-up-scope", text: zcUploadT("scope.none") }));
      if (ZC_UPLOAD.notice !== "") panel.appendChild(zcEl("p", { class: "zc-up-notice", text: ZC_UPLOAD.notice }));
      zcUploadBuildConfig(panel);
    }
    function zcUploadField(id) {
      var el = document.getElementById(id);
      return el && typeof el.value === "string" ? el.value.trim() : "";
    }
    function zcUploadSaveTarget() {
      var draft = {
        owner: zcUploadField("zc-up-owner"),
        repo: zcUploadField("zc-up-repo"),
        path: zcUploadField("zc-up-path"),
        branch: zcUploadField("zc-up-branch")
      };
      ZC_UPLOAD.configDraft = draft;
      var check = document.getElementById("zc-up-confirm");
      if (!check || check.checked !== true) {
        ZC_UPLOAD.configError = "confirm";
        zcUploadRenderPanel();
        return;
      }
      var input = {
        action: "set",
        owner: draft.owner,
        repo: draft.repo,
        path: draft.path,
        branch: draft.branch,
        confirmed: true
      };
      var call;
      try {
        call = ZC.api.call("community_upload_target", input);
      } catch (e) {
        ZC_UPLOAD.configError = "network";
        zcUploadRenderPanel();
        return;
      }
      var myGen = ZC_UPLOAD.gen;
      call.then(function (res) {
        if (myGen !== ZC_UPLOAD.gen) return;
        if (res && res.ok && res.data && res.data.enabled === true) {
          ZC_UPLOAD.target = {
            loaded: true, enabled: true,
            target: res.data.target && typeof res.data.target === "object" ? res.data.target : null,
            publicUrl: typeof res.data.publicUrl === "string" ? res.data.publicUrl : null,
            failed: false
          };
          ZC_UPLOAD.showConfig = false;
          ZC_UPLOAD.configError = "";
          var panelNow = zcUploadPanel();
          if (panelNow && panelNow.parentNode) panelNow.parentNode.removeChild(panelNow);
          zcUploadToastOk(zcUploadT("notice.saved", { url: ZC_UPLOAD.target.publicUrl || "" }));
          if (ZC_UPLOAD.job && ZC_UPLOAD.job.blocked) {
            ZC_UPLOAD.job.blocked = false;
            zcUploadSetFeedback({ text: zcUploadT("uploadingToast", { name: ZC_UPLOAD.job.name }), closable: false });
            zcUploadEvaluate();
          }
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "network";
        ZC_UPLOAD.configError = code === "invalid_input" ? "bad_target" : (ZC_UPLOAD_ERR[code] ? code : "write_failed");
        zcUploadRenderPanel();
      }, function () {
        if (myGen !== ZC_UPLOAD.gen) return;
        ZC_UPLOAD.configError = "network";
        zcUploadRenderPanel();
      });
    }
    /* ---------- 生命周期 ---------- */
    function zcUploadMountStyle() {
      if (ZC_UPLOAD.styleEl || !ZC_UPLOAD_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-upload-style";
      el.textContent = ZC_UPLOAD_CSS;
      document.head.appendChild(el);
      ZC_UPLOAD.styleEl = el;
    }
    /* composer 重渲染会清掉反馈条与配置面板：按模块状态补挂（反馈条经 composer.feedback.show，
     * 配置面板直接重建）。触发：① state 变化后的一次性 setTimeout(0)；② 编辑器容器 input 委托。 */
    function zcUploadReattach() {
      zcUploadSyncFeedback();
      if (ZC_UPLOAD.showConfig) zcUploadRenderPanel();
    }
    function zcUploadOnState() {
      if (!ZC_UPLOAD.feedback && !ZC_UPLOAD.showConfig) return;
      if (ZC_UPLOAD.timer != null) return;
      ZC_UPLOAD.timer = setTimeout(function () {
        ZC_UPLOAD.timer = null;
        zcUploadReattach();
      }, 0);
    }
    function zcUploadMount() {
      zcUploadMountStyle();
      var host = document.getElementById("zc-composer");
      if (host) {
        zcUploadTrack(host, "paste", zcUploadOnPaste);
        zcUploadTrack(host, "dragover", zcUploadOnDragover);
        zcUploadTrack(host, "dragleave", zcUploadOnDragleave);
        zcUploadTrack(host, "drop", zcUploadOnDrop);
        zcUploadTrack(host, "input", zcUploadOnState);
      }
      ZC_UPLOAD.unsub = zcOnState(zcUploadOnState);
    }
    function zcUploadUnmount() {
      ZC_UPLOAD.gen += 1;            /* 在途读取／目标读取／上传回包全部作废 */
      ZC_UPLOAD.sending = false;
      if (ZC_UPLOAD.unsub) { ZC_UPLOAD.unsub(); ZC_UPLOAD.unsub = null; }
      ZC_UPLOAD.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      ZC_UPLOAD.listeners = [];
      if (ZC_UPLOAD.timer != null) { clearTimeout(ZC_UPLOAD.timer); ZC_UPLOAD.timer = null; }
      var panel = zcUploadPanel();
      if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      if (ZC_UPLOAD.styleEl && ZC_UPLOAD.styleEl.parentNode) ZC_UPLOAD.styleEl.parentNode.removeChild(ZC_UPLOAD.styleEl);
      ZC_UPLOAD.styleEl = null;
      ZC_UPLOAD.job = null;
      ZC_UPLOAD.queue = [];
      ZC_UPLOAD.target = null;
      ZC_UPLOAD.notice = "";
      ZC_UPLOAD.showConfig = false;
      ZC_UPLOAD.configError = "";
      ZC_UPLOAD.feedback = null;
    }
    function zcUploadInit() {
      zcStrings(ZC_UPLOAD_STRINGS);
      /* 登记位前移到 composer 之前（幂等）：理由见文件头注释。 */
      var mods = ZC.modules;
      var at = -1;
      var composerAt = -1;
      for (var i = 0; i < mods.length; i += 1) {
        if (mods[i].name === "upload") at = i;
        else if (mods[i].name === "composer" && composerAt < 0) composerAt = i;
      }
      if (at >= 0 && composerAt >= 0 && at > composerAt) mods.splice(composerAt, 0, mods.splice(at, 1)[0]);
      ZC.upload = {
        state: function () {
          var job = ZC_UPLOAD.job;
          return {
            job: job ? { name: job.name, type: job.type, reading: job.reading, blocked: job.blocked } : null,
            queue: ZC_UPLOAD.queue.length,
            targetLoaded: !!ZC_UPLOAD.target,
            targetEnabled: !!(ZC_UPLOAD.target && ZC_UPLOAD.target.enabled),
            sending: ZC_UPLOAD.sending,
            showConfig: ZC_UPLOAD.showConfig,
            feedback: ZC_UPLOAD.feedback ? Object.assign({}, ZC_UPLOAD.feedback) : null
          };
        },
        /* composer 消费的联动入口：文件注入（插图弹层本地选择）／反馈条控制／配置面板 */
        ingestFiles: zcUploadIngest,
        reattach: zcUploadReattach,
        openConfig: zcUploadOpenConfig,
        dismissFeedback: zcUploadDismissFeedback
      };
    }
    ZC.register("upload", { init: zcUploadInit, mount: zcUploadMount, unmount: zcUploadUnmount });
