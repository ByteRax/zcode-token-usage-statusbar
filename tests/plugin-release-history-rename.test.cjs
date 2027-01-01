"use strict";
/* 历史版本客户端 × 仓库改名（ByteRax/zcode-token-usage-statusbar → ByteRax/RaxBox）
 * 的真实行为锁（RaxBox 改名 R2 · 角色 A02）。
 *
 * 驱动夹具：tests/helpers/rename-history-driver.cjs——加载各 tag 的真实历史模块字节
 * （git show 提取，RUN/agents/a02-historical/INDEX.json），注入模拟 GitHub/GitCode
 * API、渠道清单、临时 HOME 安装记录。红线：禁止用新版 updater 替代旧客户端。
 *
 * 这些断言是「事实锁不是期望锁」：旧客户端行为无法用新代码修复，实测是什么就锁什么；
 * 期望变化只能来自历史模块字节本身的变化（INDEX.json 摘要失配即夹具漂移）。
 * 历史夹具目录缺失（无 RUN 证据目录的环境）时整组 skip，不视为失败。 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { OLD_REPO, NEW_REPO, GITCODE_REPO, HISTORY_TAGS, historyAvailable, createFixture } =
  require("./helpers/rename-history-driver.cjs");

const MISSING = HISTORY_TAGS.filter((tag) => !historyAvailable(tag));
if (MISSING.length) {
  test(`历史模块夹具缺失即整组跳过（缺：${MISSING.join(",")}；设 ZUSAGE_RENAME_HISTORY_ROOT 指向 RUN/agents/a02-historical）`, (t) => t.skip());
}

for (const tag of HISTORY_TAGS) {
  if (!historyAvailable(tag)) continue;

  /* 未改名基线：旧名 URL 自洽链，检查与安装都走通。 */
  test(`${tag} 未改名基线：旧名资产 + 旧名清单正常发现并安装新版`, async (t) => {
    const f = createFixture({ t, tag, version: "1.0.0" });
    f.apiMode = "ok-old";
    f.catalog = { version: "1.6.0", repoName: OLD_REPO };
    f.writeCatalog(f.catalog);
    f.catalogAfterRefresh = { version: "1.6.0", repoName: OLD_REPO };
    await f.updater.request({ action: "update" });
    const s = f.updater.status();
    assert.equal(s.phase, "updated", s.error);
    assert.equal(s.latestVersion, "1.6.0");
    assert.equal(f.record.version, "1.6.0");
    assert.equal((f.state() || {}).repoMigration ?? null, null);
    assert.equal(f.probes.length, 0);
    assert.ok(f.requests.every((url) => url.includes(OLD_REPO)));
  });

  /* 改名后检查（B 已发布、渠道清单已烙新名）——每个 tag 的分水岭行为。 */
  test(`${tag} 改名后（资产 URL 新名 + 清单新名）的真实行为`, async (t) => {
    const f = createFixture({ t, tag, version: tag.slice(1) });
    f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
    await f.updater.request({ action: "update" });
    const s = f.updater.status();
    if (tag === "v1.4.0" || tag === "v1.4.5") {
      // 无迁移代码、无清单兜底：单腿报错，只能手动切源。
      assert.equal(s.phase, "error");
      assert.equal(s.error, "GitHub Release 资产来源或大小无效");
      assert.equal((f.state() || {}).repoMigration ?? null, null);
      assert.equal(f.probes.length, 0);
    } else if (tag === "v1.5.14") {
      // 有清单兜底但清单也失败：双文案合并；仍无迁移代码。
      assert.equal(s.phase, "error");
      assert.equal(s.error,
        "GitHub Release 资产来源或大小无效；渠道清单回退也失败: GitHub 渠道清单下载源与注册仓库或版本不一致");
      assert.equal((f.state() || {}).repoMigration ?? null, null);
      assert.equal(f.probes.length, 0);
    } else {
      // v1.5.15+：RENAME_SUSPECT → 探测 → 按新名整体重查成功 → 迁移落盘并直升 B。
      assert.equal(s.phase, "updated", s.error);
      assert.equal(s.latestVersion, "1.6.0");
      assert.equal(f.record.version, "1.6.0");
      assert.deepEqual(
        { from: f.state().repoMigration.from, to: f.state().repoMigration.to },
        { from: OLD_REPO, to: NEW_REPO });
      assert.deepEqual(f.probes, [OLD_REPO]);
      assert.deepEqual(f.requests, [
        `https://api.github.com/repos/${OLD_REPO}/releases?per_page=100&page=1`,
        `https://api.github.com/repos/${NEW_REPO}/releases?per_page=100&page=1`,
      ]);
    }
  });

  /* 已改名但渠道清单没跟上（清单仍旧名旧版）：清单兜底成功遮蔽 API 异常。 */
  test(`${tag} 改名后清单没跟上：清单腿成功遮蔽来源异常，不探测不迁移`, async (t) => {
    if (tag === "v1.4.0" || tag === "v1.4.5") return t.skip();   // 无清单兜底，行为同上组
    const f = createFixture({ t, tag, version: "1.0.0" });
    f.catalogAfterRefresh = { version: "1.0.0", repoName: OLD_REPO };
    await f.updater.request({ action: "update" });
    const s = f.updater.status();
    assert.equal(s.phase, "current", s.error);
    assert.equal(s.latestVersion, "1.0.0");
    assert.equal(s.checkedVia, "release-catalog");
    assert.equal((f.state() || {}).repoMigration ?? null, null);
    assert.equal(f.probes.length, 0);
    assert.equal(f.requests.length, 1);   // 只有首跳 API；无探测重查
  });

  if (tag === "v1.5.15" || tag === "v1.5.44") {
    /* 迁移持久化后重启：按新名单请求检查、零探测、记录保留。 */
    test(`${tag} 迁移后重启：按新名一次请求、零探测、记录跨重启保留`, async (t) => {
      const f = createFixture({ t, tag, version: "1.0.0" });
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      await f.updater.request({ action: "update" });
      assert.ok(f.state().repoMigration);
      const calls = f.requests.length, probes = f.probes.length;
      f.apiRepos = new Set([NEW_REPO]);   // 旧名彻底不可达
      f.probe = "throw";                  // 再探测即失败
      const u2 = f.restart();
      await u2.request({ action: "update" });
      const s = u2.status();
      assert.equal(s.phase, "current", s.error);
      assert.equal(s.checkedVia, "release-api");
      assert.deepEqual(f.requests.slice(calls),
        [`https://api.github.com/repos/${NEW_REPO}/releases?per_page=100&page=1`]);
      assert.deepEqual(f.probes.slice(probes), []);
      assert.deepEqual(
        { from: f.state().repoMigration.from, to: f.state().repoMigration.to },
        { from: OLD_REPO, to: NEW_REPO });
    });

    /* 反向改名：新名 API 404 + 清单回旧名 → 探测对象是记录新名 → 改回清除记录。 */
    test(`${tag} 反向改名：按记录新名探测、命中注册名即清除迁移记录`, async (t) => {
      const f = createFixture({ t, tag, version: "1.0.0" });
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      await f.updater.request({ action: "update" });   // 完成迁移
      f.apiRepos = new Set([OLD_REPO]);   // 新名 404（改回后旧名才可达）
      f.assetRepo = OLD_REPO; f.probe = "old";
      f.catalogAfterRefresh = { version: "1.6.0", repoName: OLD_REPO };
      const u2 = f.restart();
      await u2.request({ action: "update" });
      const s = u2.status();
      // 改回后 1.6.0 已在装（首次迁移轮装的），检查结论 current、不再重复安装。
      assert.equal(s.phase, "current", s.error);
      assert.equal(s.latestVersion, "1.6.0");
      assert.equal(f.record.version, "1.6.0");
      assert.equal((f.state() || {}).repoMigration ?? null, null);   // 改回=清除
      assert.deepEqual(f.probes, [OLD_REPO, NEW_REPO]);   // 第二次探测对象是记录里的新名
      assert.deepEqual(f.requests, [
        `https://api.github.com/repos/${OLD_REPO}/releases?per_page=100&page=1`,
        `https://api.github.com/repos/${NEW_REPO}/releases?per_page=100&page=1`,
        `https://api.github.com/repos/${NEW_REPO}/releases?per_page=100&page=1`,
        `https://api.github.com/repos/${OLD_REPO}/releases?per_page=100&page=1`,
      ]);
    });

    /* API 超时 + 清单（旧名 URL 自洽）有新版：清单兜底安装成功、纯网络失败不探测。 */
    test(`${tag} API 超时：清单兜底可发现安装新版，不探测不迁移`, async (t) => {
      const f = createFixture({ t, tag, version: "1.0.0" });
      f.apiMode = "timeout";
      f.catalog = { version: "1.6.0", repoName: OLD_REPO };
      f.writeCatalog(f.catalog);
      f.catalogAfterRefresh = { version: "1.6.0", repoName: OLD_REPO };
      await f.updater.request({ action: "update" });
      const s = f.updater.status();
      assert.equal(s.phase, "updated", s.error);
      assert.equal(s.latestVersion, "1.6.0");
      assert.equal(s.checkedVia, "release-catalog");
      assert.equal((f.state() || {}).repoMigration ?? null, null);
      assert.deepEqual(f.probes, []);
    });
  }

  if (tag === "v1.5.44") {
    /* U07 核心 BUG 复现：探测命中后二次 API 超时、清单失败、镜像成功——
     * v1.5.44 把镜像成功误记为迁移成功（repoMigration 落盘）。事实锁：这是
     * v1.5.44 的真实缺陷（upgrade.md U2），A04 修复后此断言由主控按新模块重评。 */
    test(`${tag} U07：探测后仅镜像成功也会写入迁移记录（v1.5.44 真实缺陷）`, async (t) => {
      const f = createFixture({ t, tag, version: "1.0.0" });
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      f.afterProbe = () => {
        f.apiMode = "timeout";
        f.catalogAfterRefresh = { version: "1.6.0-beta.1", repoName: NEW_REPO };
        f.catalog = { version: "1.6.0-beta.1", repoName: NEW_REPO };
      };
      f.mirrorVersion = "1.6.0";   // 镜像有同版本包：可用性恢复 ≠ 新名验证
      await f.updater.request({ action: "update", install: true });
      const s = f.updater.status();
      // 镜像行安装成功且迁移记录被写入——镜像成功被误记为迁移成功。
      assert.equal(s.phase, "updated", s.error);
      assert.equal(s.checkedVia, "release-mirror");
      assert.equal(s.mirror, true);
      assert.deepEqual(
        { from: f.state().repoMigration.from, to: f.state().repoMigration.to },
        { from: OLD_REPO, to: NEW_REPO });
      assert.deepEqual(f.probes, [OLD_REPO]);
      assert.ok(f.requests.some((url) => url.startsWith("https://api.gitcode.com/")));
      assert.ok(f.requests.some((url) => url.startsWith("https://gitcode.com/")));
    });

    /* U07 对照（v1.5.15）：同场景无镜像三跳——如实报「按新名重新检查仍失败」，不写迁移。 */
    test(`v1.5.15 U07 对照：探测后重查失败如实报错且不写迁移记录`, async (t) => {
      const f = createFixture({ t, tag: "v1.5.15", version: "1.0.0" });
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      f.afterProbe = () => {
        f.apiMode = "timeout";
        f.catalogAfterRefresh = { version: "1.6.0-beta.1", repoName: NEW_REPO };
        f.catalog = { version: "1.6.0-beta.1", repoName: NEW_REPO };
      };
      await f.updater.request({ action: "update", install: true });
      const s = f.updater.status();
      assert.equal(s.phase, "error");
      assert.equal(s.error,
        "仓库已改名为 " + NEW_REPO + "，按新名重新检查仍失败：请求超时 (ETIMEDOUT)；渠道清单回退也失败: GitHub 渠道清单格式无效");
      assert.equal((f.state() || {}).repoMigration ?? null, null);
      assert.equal(f.record.version, "1.0.0");   // 不装未经迁移验证的版本
      assert.deepEqual(f.probes, [OLD_REPO]);
    });

    /* v1.4.x 手动路径对照：同场景直接报资产来源错误、零探测。 */
    for (const manual of ["v1.4.0", "v1.5.14"]) {
      test(`${manual} 改名后手动切源到新名：设置保留且能装新版`, async (t) => {
        const f = createFixture({ t, tag: manual, version: "1.0.0" });
        f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
        await f.updater.request({ action: "update" });
        assert.equal(f.updater.status().phase, "error");
        assert.equal(f.probes.length, 0);
        // 手动路径（宿主层同名市场切源，模拟注册来源更新为新名 GitHub 仓库）：
        f.options.channel = () => ({ kind: "release", flavor: "github", repository: NEW_REPO,
          marketplace: { id: "zusage-marketplace",
            source: { source: "github", repo: NEW_REPO, ref: "plugin-releases" } } });
        f.catalog = { version: "1.6.0", repoName: NEW_REPO };
        f.writeCatalog(f.catalog);
        f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
        const u2 = f.restart();
        await u2.request({ action: "update" });
        const s = u2.status();
        assert.equal(s.phase, "updated", s.error);
        assert.equal(s.latestVersion, "1.6.0");
        assert.equal(f.record.version, "1.6.0");
        assert.equal((f.state() || {}).repoMigration ?? null, null);   // 手动切源不产生迁移记录
      });
    }

    /* 迁移后下载半通：同版本转官方 GitCode 镜像重试一次。 */
    test(`${tag} 迁移生效后下载半通：按已选同版本转镜像行重试安装`, async (t) => {
      const f = createFixture({ t, tag, version: "1.0.0" });
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      await f.updater.request({ action: "update" });   // 迁移完成
      f.downloadMode = "fail-network";
      f.record.version = "1.0.0"; f.writeRecord();     // 回退已装版本再试安装链
      const u2 = f.restart();
      await u2.request({ action: "update", install: true });
      const s = u2.status();
      assert.equal(s.phase, "updated", s.error);
      assert.equal(f.record.version, "1.6.0");
      assert.ok(f.events.includes("prepare:1.6.0:mirror"));   // 镜像行重试发生
      assert.ok(f.requests.some((url) =>
        url === `https://gitcode.com/${GITCODE_REPO}/releases/download/v1.6.0/release-manifest.json`));
    });

    /* 发布交界错配：新名资产 URL + 包 manifest 仍烙旧名 → validateManifest 拒绝，
     * 迁移记录已写（重查成功即写）、不安装错配包。 */
    test(`${tag} 新名资产 + 旧名 manifest 错配包：拒绝安装、迁移记录已写`, async (t) => {
      const f = createFixture({ t, tag, version: "1.0.0" });
      f.newManifestRepo = OLD_REPO;
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      await f.updater.request({ action: "update", install: true });
      const s = f.updater.status();
      assert.equal(s.phase, "error");
      assert.equal(s.error, "发布 manifest 与正式版本、来源或资源不一致");
      assert.equal(s.latestVersion, "1.6.0");   // B 已发现
      assert.equal(f.record.version, "1.0.0");  // 未安装错配包
      assert.deepEqual(
        { from: f.state().repoMigration.from, to: f.state().repoMigration.to },
        { from: OLD_REPO, to: NEW_REPO });
    });

    /* A→B 收敛链：先在旧名链升 A（1.5.45 旧名发布），改名后自动迁移直升 B。 */
    test(`${tag} A→B 收敛链：旧名升 A 后改名，自动迁移直升 B`, async (t) => {
      const f = createFixture({ t, tag, version: "1.5.44" });
      f.newVersion = "1.5.45"; f.newManifestRepo = OLD_REPO;
      f.apiMode = "ok-old";
      f.catalog = { version: "1.5.45", repoName: OLD_REPO };
      f.writeCatalog(f.catalog);
      f.catalogAfterRefresh = { version: "1.5.45", repoName: OLD_REPO };
      await f.updater.request({ action: "update", install: true });
      assert.equal(f.updater.status().phase, "updated");
      assert.equal(f.record.version, "1.5.45");
      f.newVersion = "1.6.0"; f.newManifestRepo = NEW_REPO;
      f.apiMode = "renamed";
      f.catalogAfterRefresh = { version: "1.6.0", repoName: NEW_REPO };
      const u2 = f.restart();
      await u2.request({ action: "update", install: true });
      const s = u2.status();
      assert.equal(s.phase, "updated", s.error);
      assert.equal(f.record.version, "1.6.0");
      assert.deepEqual(
        { from: f.state().repoMigration.from, to: f.state().repoMigration.to },
        { from: OLD_REPO, to: NEW_REPO });
      assert.equal(f.catalogDoc.plugins[0].version, "1.6.0");   // 清单跟进 B
    });
  }
}
