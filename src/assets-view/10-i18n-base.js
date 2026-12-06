    /* ---------- 文案（界面分册 §7）----------
       三张字典表各在自己的分片里（12 / 14 / 16），都是顶层字面量：键带模块前缀，zh 与 en 的键集合必须相同。
       saI18n 第一次取词时才把表并起来——分片加载期没有任何登记调用。 */
    var saI18n = {
      lang: "zh",
      table: null,
      setLang: function (locale) {
        saI18n.lang = locale === "en-US" ? "en" : "zh";
      },
      row: function (key) {
        if (!saI18n.table) {
          var table = {};
          [SA_I18N_CORE, SA_I18N_ITEMS, SA_I18N_PREVIEW].forEach(function (source) {
            var zh = source && source.zh ? source.zh : {};
            var en = source && source.en ? source.en : {};
            Object.keys(zh).forEach(function (name) {
              table[name] = { zh: zh[name], en: en[name] };
            });
          });
          saI18n.table = table;
        }
        return Object.prototype.hasOwnProperty.call(saI18n.table, key) ? saI18n.table[key] : null;
      },
      /* 缺键回退英文、再回退键名，不抛错；params 做 {name} 占位替换。
         单复数：params 里的计数（n，没有则 total）恰好是 1 时优先取「键名.one」（两种语言都登记，键集才对齐） */
      t: function (key, params) {
        var count = params ? (params.n !== undefined ? params.n : params.total) : undefined;
        var row = count === 1 ? saI18n.row(key + ".one") : null;
        if (!row) row = saI18n.row(key);
        var text = row ? (row[saI18n.lang] != null ? row[saI18n.lang] : (row.zh != null ? row.zh : key)) : key;
        if (params) {
          Object.keys(params).forEach(function (name) {
            text = text.split("{" + name + "}").join(String(params[name]));
          });
        }
        return text;
      }
    };
