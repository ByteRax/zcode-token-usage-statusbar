import contextlib
import errno
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import renderer_bridge as bridge
import patch_install as asar
from tests.helpers.py_test_support import make_asar

HOST = Path('/Applications/ZCode.app/Contents/Resources/app.asar')
try:
    HOST_ACCESSIBLE = HOST.is_file()
except OSError:
    HOST_ACCESSIBLE = False
PANE_ANCHORS = {
    '4.2.4': b'"data-testid":IS(aGe,e),"data-session-id":t??`draft`,',
    '4.2.1': b'"data-testid":YC(MUe,e),"data-session-id":t??`draft`,',
    '4.2.0': b'"data-testid":XS(fWe,e),"data-session-id":t??`draft`,',
    '3.19.0': b'"data-testid":cw(gWe,e),"data-session-id":t??`draft`,',
    '3.18.2': b'"data-testid":aC(YVe,e),"data-session-id":t??`draft`,',
    '3.18.1': b'"data-testid":DS(EHe,e),"data-session-id":t??`draft`,',
    '3.18.0': b'"data-testid":iC(GVe,e),"data-session-id":t??`draft`,',
    '3.17.2': b'"data-testid":Fx(hVe,e),"data-session-id":t??`draft`,',
    '3.17.1': b'"data-testid":Gb(aBe,e),"data-session-id":t??`draft`,',
    '3.16.3': b'"data-testid":Sb(WRe,e),"data-session-id":t??`draft`,',
    '3.16.2': b'"data-testid":hb(WRe,e),"data-session-id":t??`draft`,',
    '3.16.1': b'"data-testid":vb(VRe,e),"data-session-id":t??`draft`,',
    '3.15.3': b'"data-testid":Oa(Mr,e),"data-session-id":t??`draft`,',
}


def pane_stub_prefix():
    """SessionPane 夹具的自由名桩，函数名与前缀名从 PANE_ANCHORS 现取：各版本 data-testid 的
    混淆名随登记条目变化，手抄名单漏掉新版本（4.2.0 的 XS/fWe）即 ReferenceError。"""
    fns, prefixes = set(), set()
    for anchor in PANE_ANCHORS.values():
        for fn, prefix in re.findall(rb'"data-testid":(\w+)\((\w+),e\)', anchor):
            fns.add(fn.decode())
            prefixes.add(prefix.decode())
    return ('const vb=()=>"pane",'
            + ','.join(f'{name}=vb' for name in sorted(fns) if name != 'vb')
            + ',' + ','.join(f'{name}=null' for name in sorted(prefixes)) + ';\n')


def mini_for(target):
    names = target['names']
    pane = target['pane']
    # 函数签名参数名随版本映射变化（3.17.1 起为 e,t,l,u,d），按登记条目动态生成
    signature = ','.join(pane.get(k, 't') for k in ('paneId', 'sessionId', 'workspacePath',
                                                    'workspaceIdentity', 'remoteSessionId'))
    return (f'const {names["registry"]}=new Map;'
            f'function {names["key"]}(e){{return e.workspacePath}}'
            f'function {names["topic"]}(e){{return e}}').encode() + (
                f'function SessionPane({signature}){{return {{'.encode() + PANE_ANCHORS[target['version']] +
                b'children:null}}export{ ' + names['registry'].encode() + b' };')


MINI = mini_for(bridge.NEWEST)
# 篡改用例改写最新目标的 registry 混淆名（随 NEWEST 变化，不能写死 pf）
REGISTRY = bridge.NEWEST['names']['registry'].encode()

# 自动推导的合成夹具：逐项复刻真实 bundle 的稳定形状（注册表/key/topic 绑定、
# acquire、store 生命周期、SessionPane 参数与 testid 锚点）。
RICH = (
    b'import{A as zz,C as gee}from"./parts-TEST.js";'
    b'const hf=new Map,wde=`__base__`,Tde=3e4;'
    b'function Ede(e){let t=e.workspaceIdentity?.trim()||e.workspacePath;'
    b'return`${e.remoteSessionId??`__base__`} ${t}`}'
    b'class FakeStore{getState(){return this.state}async connect(e={}){this.closed=!0}}'
    b'class FakeLayer{acquire(e){if(this.disposed)throw Error(`SessionDataLayer released`);'
    b'let t=gee(e),n=Cde(),r=this.entries.get(t);return r}}'
    b'function Cde(){return 1}'
    b'function r4({paneId:e,sessionId:t,workspacePath:c,workspaceIdentity:l,remoteSessionId:u}){'
    b'const s={key:r,layer:new FakeLayer(),refCount:1,keepWarmTimer:null,stale:!1};hf.set(r,s);'
    b'hf.get(r);hf.delete(r);'
    b'return{workspacePath:c,workspaceIdentity:l,remoteSessionId:u,'
    b'"data-testid":hb(WRe,e),"data-session-id":t??`draft`,children:null}};'
    b'export{hf};'
)
RICH_PARTS = {"/out/renderer/assets/parts-TEST.js": b'export const C = e => e;'}


def patched_module(module, target):
    anchor = PANE_ANCHORS[target['version']]
    # 属性写入名随 target 的 pane 参数映射变化（3.17.1 起为 l/u/d/e），期望值走实现同款生成
    return module.replace(anchor, anchor + bridge.pane_attributes(target)) + bridge.bridge_code(target)


def synthetic_target(target, module):
    return dict(target, sha256=hashlib.sha256(module).hexdigest())


def archive(path, module=MINI, version=bridge.HOST_VERSION, extra=None):
    target = next((item for item in bridge.HOST_TARGETS if item['version'] == version), bridge.NEWEST)
    files = {'/package.json': json.dumps({'name': '@zcode/desktop', 'version': version,
                                        'type': 'module'}).encode(),
             target['asset']: module, '/other.txt': b'third party bytes\0\xff'}
    files.update(extra or {})
    header = {'files': {}}
    payload = b''
    for name, data in files.items():
        parent = header
        parts = name.strip('/').split('/')
        for part in parts[:-1]:
            parent = parent['files'].setdefault(part, {'files': {}})
        parent['files'][parts[-1]] = {'size': len(data), 'offset': str(len(payload)),
                                     'integrity': asar.compute_integrity(data)}
        payload += data
    header['files']['alias'] = {'link': 'other.txt'}
    header['files']['external'] = {'size': 7, 'unpacked': True}
    encoded = json.dumps(header, separators=(',', ':')).encode()
    padded = (len(encoded) + 7) // 4 * 4
    path.write_bytes(struct.pack('<4I', 4, padded + 4, padded, len(encoded)) +
                     encoded + b'\0' * (padded - len(encoded) - 4) + payload)


def read(path, name=bridge.ASSET):
    with path.open('rb') as stream:
        h, b = asar.read_header(stream)
        return bridge._read(stream, dict(asar.iter_files(h)), b, name)


def metadata(path):
    with path.open('rb') as stream:
        h, _ = asar.read_header(stream)
        return dict(asar.iter_files(h))


class RendererBridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='renderer-bridge-test-')
        self.root = Path(self.tmp.name)
        self.src = self.root / 'input.asar'
        archive(self.src)
        # 多版本化后指纹在 HOST_TARGETS 表里：夹具把表整体换成 MINI 的合成目标
        self.pin = patch.object(bridge, 'HOST_TARGETS', [synthetic_target(bridge.NEWEST, MINI)])
        self.pin.start()
        self.addCleanup(self.pin.stop)
        self.addCleanup(self.tmp.cleanup)

    def test_micro_roundtrip_integrity_and_other_files(self):
        before = self.src.read_bytes()
        out = bridge.rewrite_asar(self.src, self.root / 'patched.asar')
        expected = patched_module(MINI, bridge.NEWEST)
        self.assertEqual(read(out), expected)
        self.assertEqual(metadata(out)[bridge.ASSET]['integrity'],
                         asar.compute_integrity(expected))
        restored = bridge.rewrite_asar(out, self.root / 'restored.asar', 'remove')
        self.assertEqual(read(restored), MINI)
        self.assertEqual(self.src.read_bytes(), before)
        for path, node in metadata(self.src).items():
            if path != bridge.ASSET:
                after = metadata(out)[path].copy()
                original = node.copy()
                after.pop('offset', None)
                original.pop('offset', None)
                self.assertEqual(after, original)
                if 'offset' in node:
                    self.assertEqual(read(out, path), read(self.src, path))

    def test_repeated_patch_and_remove(self):
        out = bridge.rewrite_asar(self.src, self.root / 'one.asar')
        repeat = bridge.rewrite_asar(out, self.root / 'two.asar')
        self.assertEqual(read(repeat), read(out))
        self.assertEqual(read(repeat).count(b'export function getExistingConversationStore'), 1)
        self.assertEqual(bridge.transform_module(MINI, 'remove'), MINI)

    def test_unknown_hash_and_version(self):
        for module, version in [(MINI + b' ', bridge.HOST_VERSION), (MINI, '3.15.4')]:
            archive(self.src, module, version)
            with self.assertRaises(bridge.BridgeError):
                bridge.rewrite_asar(self.src, self.root / 'no.asar')
            self.assertFalse((self.root / 'no.asar').exists())

    def test_tampering_and_third_party(self):
        for data in [MINI + bridge.BRIDGE, patched_module(MINI, bridge.NEWEST)]:
            for tampered in [data.replace(b'const key', b'const KEY'),
                             data.replace(b'const ' + REGISTRY, b'const ' + REGISTRY.upper()),
                             data + bridge.BRIDGE]:
                self.assertIsNone(bridge.target_for_module(tampered))
                for operation in ['patch', 'remove']:
                    with self.assertRaises(bridge.BridgeError):
                        bridge.transform_module(tampered, operation)
            third_party = b'\n;globalThis.thirdParty = 1;'
            self.assertEqual(bridge.transform_module(data + third_party, 'remove'), MINI + third_party)
            with self.assertRaises(bridge.BridgeError):
                bridge.transform_module(data + third_party, 'patch')

    def test_both_versions_scope_patch_upgrade_and_roundtrip(self):
        self.pin.stop()
        targets = [synthetic_target(target, mini_for(target)) for target in bridge.HOST_TARGETS]
        with patch.object(bridge, 'HOST_TARGETS', targets):
            for target in targets:
                with self.subTest(version=target['version']):
                    module = mini_for(target)
                    expected = patched_module(module, target)
                    legacy = module + bridge.bridge_code(target)
                    for data in [module, legacy, expected]:
                        self.assertEqual(bridge.target_for_module(data), target)
                        self.assertEqual(bridge.transform_module(data, 'patch'), expected)
                        self.assertEqual(bridge.transform_module(data, 'remove'), module)
                    self.assertEqual(expected.count(bridge.pane_attributes(target)), 1)
                    archive(self.src, module, target['version'])
                    out = bridge.rewrite_asar(self.src, self.root / f'{target["version"]}.asar')
                    self.assertEqual(read(out, target['asset']), expected)

    def test_scope_tamper_is_refused(self):
        data = patched_module(MINI, bridge.NEWEST)
        anchor = PANE_ANCHORS[bridge.HOST_VERSION]
        attrs = bridge.pane_attributes(bridge.NEWEST)
        path_name = bridge.NEWEST['pane']['workspacePath'].encode()
        for tampered in [data.replace(b'"data-zusage-scope-version":"1"',
                                      b'"data-zusage-scope-version":"2"'),
                         data.replace(b'"data-zusage-workspace-path":' + path_name + b'??``',
                                      b'"data-zusage-workspace-path":zz??``'),
                         data.replace(attrs, attrs[:-1]),
                         data.replace(anchor + attrs,
                                      anchor + attrs + attrs),
                         data.replace(anchor, b'"data-session-id":t??`draft`,')]:
            self.assertIsNone(bridge.target_for_module(tampered))
            for operation in ['patch', 'remove']:
                with self.assertRaises(bridge.BridgeError):
                    bridge.transform_module(tampered, operation)
        with self.assertRaises(bridge.BridgeError):
            bridge.transform_module(data.replace(bridge.BRIDGE, b''), 'patch')

    def test_missing_and_duplicate_anchor_fail_closed(self):
        anchor = PANE_ANCHORS[bridge.HOST_VERSION]
        for module in [MINI.replace(anchor, b'"data-session-id":t??`draft`,'),
                       MINI.replace(anchor, anchor + anchor)]:
            target = synthetic_target(bridge.NEWEST, module)
            with patch.object(bridge, 'HOST_TARGETS', [target]):
                for data in [module, module + bridge.BRIDGE]:
                    self.assertIsNone(bridge.target_for_module(data))
                    for operation in ['patch', 'remove']:
                        with self.assertRaises(bridge.BridgeError):
                            bridge.transform_module(data, operation)

    def test_integrity_tamper(self):
        raw = self.src.read_bytes().replace(b'third party bytes', b'third party BYTES')
        # Only modified nodes are integrity checked; unrelated data is copied verbatim.
        self.src.write_bytes(raw.replace(MINI, MINI.replace(REGISTRY, REGISTRY.upper(), 1)))
        with self.assertRaisesRegex(bridge.BridgeError, 'integrity'):
            bridge.rewrite_asar(self.src, self.root / 'no.asar')

    def test_output_restrictions(self):
        for output in [self.src, HOST, HOST.with_name('bridge.asar'),
                       self.root / 'copy.app' / 'bridge.asar', self.root / 'Resources' / 'bridge.asar']:
            with self.assertRaises(bridge.BridgeError):
                bridge.rewrite_asar(self.src, output)
        existing = self.root / 'exists.asar'
        existing.write_bytes(b'keep')
        with self.assertRaises(bridge.BridgeError):
            bridge.rewrite_asar(self.src, existing)
        self.assertEqual(existing.read_bytes(), b'keep')

    def test_output_restriction_dangling_symlink(self):
        # 从 test_output_restrictions 拆出：建符号链接在 Windows 无特权时抛 WinError 1314，
        # 跳过只落在本用例，不连累前三条（输出位置白名单、已存在文件不覆盖）照常运行。
        link = self.root / 'dangling.asar'
        try:
            link.symlink_to(self.root / 'new-target.asar')
        except OSError as e:
            # 只在 Windows 上按「无符号链接特权」跳过；POSIX 上同样的 errno 属于真实失败，照常抛出
            if sys.platform == "win32" and (getattr(e, "winerror", None) == 1314 or e.errno == errno.EPERM):
                self.skipTest("Windows 无符号链接特权（WinError 1314）")
            raise
        with self.assertRaises(bridge.BridgeError):
            bridge.rewrite_asar(self.src, link)
        self.assertFalse((self.root / 'new-target.asar').exists())

    def test_map_layout_refused(self):
        for name in [bridge.ASSET + '.map', bridge.ASSET[:-3] + '.map']:
            archive(self.src, extra={name: b'{"version":3}'})
            with self.assertRaisesRegex(bridge.BridgeError, 'source map'):
                bridge.rewrite_asar(self.src, self.root / 'no.asar')
        mapped = MINI + b'\n//# sourceMappingURL=x.map'
        with patch.object(bridge, 'HOST_TARGETS', [synthetic_target(bridge.NEWEST, mapped)]):
            archive(self.src, mapped)
            with self.assertRaisesRegex(bridge.BridgeError, 'source map'):
                bridge.rewrite_asar(self.src, self.root / 'no.asar')

    @unittest.skipUnless(shutil.which('node'), 'Node required')
    def test_node_syntax(self):
        self.pin.stop()
        for target in bridge.HOST_TARGETS:
            with self.subTest(version=target['version']):
                pristine = mini_for(target)
                pinned = synthetic_target(target, pristine)
                module = self.root / f'{target["version"]}.mjs'
                with patch.object(bridge, 'HOST_TARGETS', [pinned]):
                    module.write_bytes(bridge.transform_module(pristine, 'patch'))
                subprocess.run(['node', '--check', str(module)], check=True, capture_output=True)

    @unittest.skipUnless(shutil.which('node'), 'Node required')
    def test_scope_props_track_current_pane_and_clear_remote_values(self):
        self.pin.stop()
        assertions = r'''
const first = SessionPane('pane-1','session-1','/workspace','remote:ssh:server','remote-1');
assert.equal(first['data-zusage-scope-version'],'1');
assert.equal(first['data-session-id'],'session-1');
assert.equal(first['data-zusage-workspace-path'],'/workspace');
assert.equal(first['data-zusage-workspace-identity'],'remote:ssh:server');
assert.equal(first['data-zusage-remote-session-id'],'remote-1');
assert.equal(first['data-zusage-pane-id'],'pane-1');
const next = SessionPane('pane-2',null,null,undefined,null);
assert.equal(next['data-session-id'],'draft');
for (const key of ['workspace-path','workspace-identity','remote-session-id'])
  assert.equal(next['data-zusage-' + key],'');
assert.equal(next['data-zusage-pane-id'],'pane-2');
'''
        for target in bridge.HOST_TARGETS:
            with self.subTest(version=target['version']):
                module = mini_for(target)
                with patch.object(bridge, 'HOST_TARGETS', [synthetic_target(target, module)]):
                    patched = bridge.transform_module(module, 'patch')
                text = patched.decode().replace('export function', 'function')
                text = text.replace('export{ ' + target['names']['registry'] + ' };', '')
                fixture = pane_stub_prefix() + text + assertions
                script = self.root / f'{target["version"]}-props.cjs'
                script.write_text('const vm=require("node:vm");vm.runInNewContext(' +
                                  json.dumps(fixture) + ',{assert:require("node:assert/strict")});')
                result = subprocess.run(['node', str(script)], capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(result.returncode, 0, result.stderr)

    def skip_unless_host_is_newest(self):
        """真机样本用例只对登记表最新版本成立：宿主已升到未登记版本（该版本走 derive 路径）时
        跳过，而不是报 Missing packed file 的 ERROR——那不是回归，只是样本换了。"""
        try:
            version = json.loads(read(HOST, '/package.json'))['version']
        except Exception as error:   # 读不到版本号：无法判断，照常让用例自己的断言报错
            raise AssertionError('host package.json unreadable') from error
        if version != bridge.NEWEST['version']:
            self.skipTest(f'host archive is {version}, pinned newest is {bridge.NEWEST["version"]}')

    @unittest.skipUnless(HOST_ACCESSIBLE and shutil.which('node'), 'Read-only host archive and Node required')
    def test_actual_host_archive_roundtrip_and_vm(self):
        self.skip_unless_host_is_newest()   # 跳过判定先于停 pin（与下一条真机用例同序）
        self.pin.stop()
        # Hash all packed files without evaluating any renderer or accessing its database.
        before = asar.source_fingerprint(HOST)
        original = bridge.transform_module(read(HOST), 'remove')
        self.assertEqual(hashlib.sha256(original).hexdigest(), bridge.ASSET_SHA256)
        out = bridge.rewrite_asar(HOST, self.root / 'host-patched.asar')
        module = self.root / 'host-patched.mjs'
        module.write_bytes(read(out))
        subprocess.run(['node', '--check', str(module)], check=True, capture_output=True)
        restored = bridge.rewrite_asar(out, self.root / 'host-restored.asar', 'remove')
        self.assertEqual(read(restored), original)
        old_nodes, new_nodes = metadata(HOST), metadata(out)
        self.assertEqual(set(old_nodes), set(new_nodes))
        with HOST.open('rb') as src, out.open('rb') as dst:
            _, base1 = asar.read_header(src)
            _, base2 = asar.read_header(dst)
            for name, node in old_nodes.items():
                if name == bridge.ASSET:
                    continue
                new = new_nodes[name]
                self.assertEqual({k: v for k, v in node.items() if k != 'offset'},
                                 {k: v for k, v in new.items() if k != 'offset'})
                if node.get('unpacked') or 'link' in node:
                    continue
                src.seek(base1 + int(node['offset']))
                dst.seek(base2 + int(new['offset']))
                remaining = node['size']
                while remaining:
                    count = min(asar.BLOCK, remaining)
                    self.assertEqual(src.read(count), dst.read(count), name)
                    remaining -= count
        self.assertEqual(asar.source_fingerprint(HOST), before)
        text = original.decode()
        names = bridge.NEWEST['names']
        # key 函数体含模板插值花括号；用下一个 function 边界截取
        key_start = text.index(f'function {names["key"]}(e)')
        key = text[key_start:text.index('function ', key_start + 1)]
        methods = text[text.index('getState(){return this.state}'):
                       text.index('async connect(e={})', text.index('getState(){return this.state}'))]
        # 新包 topic 函数为跨资产 import 别名；契约恒为 conversation/<id>，夹具内联同款实现
        topic = f'function {names["topic"]}(e){{return `conversation/${{e}}`;}}'
        # VM_ASSERTIONS 以 pf/Ode/hee 书写；按当前目标的混淆名起别名
        aliases = ''.join(f'const {alias} = {real};\n' for alias, real in
                          (('pf', names['registry']), ('Ode', names['key']), ('hee', names['topic']))
                          if alias != real)
        fixture = (f'const {names["registry"]} = new Map();\n' + key + topic + '\n' + aliases +
                   'class FixtureStore {\n' + methods +
                   '\n}\n' + bridge.BRIDGE.decode().replace('export function', 'function'))
        script = self.root / 'fixture.cjs'
        script.write_text('const vm = require("node:vm");\nvm.runInNewContext(' +
                          json.dumps(fixture + VM_ASSERTIONS) +
                          ', {assert: require("node:assert/strict"), console});\n')
        result = subprocess.run(['node', str(script)], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('VM contract passed', result.stdout)

    @unittest.skipUnless(HOST_ACCESSIBLE, 'Read-only host archive required')
    def test_derive_matches_pinned_host_entry(self):
        # 自动推导必须能复现人工登记的指纹（真机 bundle 是唯一权威样本）
        self.skip_unless_host_is_newest()
        self.pin.stop()
        pristine = bridge.transform_module(read(HOST), 'remove')
        self.assertEqual(hashlib.sha256(pristine).hexdigest(), bridge.ASSET_SHA256)
        derived = bridge.derive_target(bridge.HOST_VERSION, pristine, bridge.ASSET,
                                       set(metadata(HOST)))
        self.assertEqual(derived['version'], bridge.NEWEST['version'])
        self.assertEqual(derived['asset'], bridge.NEWEST['asset'])
        self.assertEqual(derived['sha256'], bridge.NEWEST['sha256'])
        self.assertEqual(derived['names'], bridge.NEWEST['names'])
        self.assertEqual(derived['pane'], bridge.NEWEST['pane'])
        self.assertTrue(derived['derived'])
        # 已补过桥的真机安装同样能推导：按指纹还原原始模块后再出条目
        installed = bridge.derive_from_asar(HOST)
        self.assertEqual(installed['names'], bridge.NEWEST['names'])
        self.assertEqual(installed['pane'], bridge.NEWEST['pane'])
        self.assertEqual(installed['sha256'], bridge.NEWEST['sha256'])


# 各代际桥模板正文的 SHA256（占位符未代入的原字节；v1/v2 取自发布 tag 的 renderer_bridge.py 逐字核对）。
# 已发布代际冻结：已部署机器的 asar 里就是逐字节这一份，改任何字节都会让升级剥离认不出它
# （issue #307 复盘）。当前代未发布前可更新钉值；一旦发布，再改模板必须升 BRIDGE_GEN、把旧模板
# 原样留作 BRIDGE_TEMPLATE_V<N> 并扩 _original_module 的识别集合。
PINNED_TEMPLATE_SHA256 = {
    'v1': '1899d681070f667e676fa9bfd299e81c27540162d721c00c8f39b006e2ef2e5b',   # v1.5.0–v1.5.7
    'v2': '9a42813e4e46de82dbace38878f9f29746522e6c7c38dfbf616f1f2bdef8bf9f',   # v1.5.9–v1.5.17
    'v3': 'f25d75eafc511cbddd9c6e5c869a0830810e28cd6aa612d3a9f43d785ddc9b84',   # 当前代
}


class BridgeGenerationTests(unittest.TestCase):
    """桥代际的隔离回归：不读真机 asar。

    test_actual_host_archive_roundtrip_and_vm 只在「装了 ZCode 且 asar 里恰好部署着旧桥」的机器上才覆盖
    遗留代升级剥离，本机桥一升级（SessionStart 自动打桥）它就不再走这条路径——曾在合并后约 20 分钟失效，
    去掉 V1/V2 识别或误改遗留模板正文的变异全部通过。关键不变量必须有不依赖本机状态的等价测试。
    """

    def setUp(self):
        self.pinned = synthetic_target(bridge.NEWEST, MINI)
        pin = patch.object(bridge, 'HOST_TARGETS', [self.pinned])
        pin.start()
        self.addCleanup(pin.stop)

    @staticmethod
    def templates():
        found = {'current': bridge.BRIDGE_TEMPLATE}
        for name in dir(bridge):
            if re.fullmatch(r'BRIDGE_TEMPLATE_V\d+', name):
                found[name] = getattr(bridge, name)
        return found

    def test_template_bytes_are_frozen_per_generation(self):
        seen = {}
        for name, template in self.templates().items():
            begin = re.search(rb':(v\d+) begin \*/', template)
            end = re.search(rb':(v\d+) end \*/', template)
            self.assertTrue(begin and end and begin.group(1) == end.group(1), name)
            label = begin.group(1).decode()
            self.assertNotIn(label, seen, f'{name} 与 {seen.get(label)} 同代际 {label}')
            seen[label] = name
            self.assertIn(label, PINNED_TEMPLATE_SHA256, f'{label} 未钉 SHA256：新增代际必须同时登记钉值')
            self.assertEqual(
                hashlib.sha256(template).hexdigest(), PINNED_TEMPLATE_SHA256[label],
                f'{name}（{label}）正文变了：若该代际已随正式版发布，必须升 BRIDGE_GEN、把旧模板原样'
                f'留作 BRIDGE_TEMPLATE_V<N> 并扩 _original_module 识别集合；未发布才可更新钉值')
        current = bridge.BRIDGE_GEN.decode()
        self.assertEqual(seen.get(current), 'current')
        self.assertTrue(all(int(label[1:]) < int(current[1:]) for label in seen if label != current))

    def test_every_legacy_generation_is_recognized_upgraded_and_removed(self):
        anchor = PANE_ANCHORS[bridge.NEWEST['version']]
        expected = patched_module(MINI, bridge.NEWEST)
        legacy = {name: template for name, template in self.templates().items() if name != 'current'}
        self.assertGreaterEqual(len(legacy), 2)   # 至少 V1、V2
        for name, template in legacy.items():
            with self.subTest(template=name):
                deployed = (MINI.replace(anchor, anchor + bridge.pane_attributes(bridge.NEWEST)) +
                            bridge.bridge_code(bridge.NEWEST, template))
                self.assertEqual(bridge.target_for_module(deployed), self.pinned)
                self.assertEqual(bridge.transform_module(deployed, 'patch'), expected)
                self.assertEqual(bridge.transform_module(deployed, 'remove'), MINI)


class DeriveTests(unittest.TestCase):
    """表外版本的严格推导与就地自动补丁（合成 asar，不碰真机安装）。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bridge-derive-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.target = self.root / 'app.asar'
        archive(self.target, RICH, '9.9.9', RICH_PARTS)

    def test_auto_patch_present_remove_cycle(self):
        result = bridge.ensure_deployed(self.target)
        self.assertEqual(result['status'], 'patched', result)
        self.assertIn('auto-derived', result['detail'])
        self.assertIn(bridge.MARKER, read(self.target))
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'present')
        removed = bridge.remove_deployed(self.target)
        self.assertEqual(removed['status'], 'removed', removed)
        self.assertIn('auto-derived', removed['detail'])
        self.assertEqual(read(self.target), RICH)
        self.assertEqual(bridge.remove_deployed(self.target)['status'], 'skipped-unknown')

    @unittest.skipUnless(shutil.which('node'), 'Node required')
    def test_auto_patch_module_parses(self):
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        module = self.root / 'auto.mjs'
        module.write_bytes(read(self.target))
        subprocess.run(['node', '--check', str(module)], check=True, capture_output=True)

    def test_strip_refuses_tampered_or_truncated_bridge(self):
        derived = bridge.derive_target('9.9.9', RICH,
                                       "/out/renderer/assets/styles-n-UNIiNg.js", set(RICH_PARTS))
        patched = bridge.transform_module(RICH, 'patch', derived)
        self.assertEqual(bridge._strip_auto_bridge(patched), RICH)
        for name, mutate in {
            'duplicate end marker': lambda data: data.replace(bridge.END, bridge.END + bridge.END),
            'missing trailing newline': lambda data: data[:-1],
            'altered pane attribute': lambda data: data.replace(
                b'"data-zusage-pane-id":e,', b'"data-zusage-pane-id":"x",'),
        }.items():
            with self.subTest(name):
                mutated = mutate(patched)
                self.assertNotEqual(mutated, patched)
                with self.assertRaises(bridge.BridgeError):
                    bridge._strip_auto_bridge(mutated)

    def test_remove_rechecks_source_fingerprint_before_publish(self):
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        calls = []

        def drifting(path):
            calls.append(path)
            return {'size': len(calls)}

        with patch.object(bridge.asar, 'source_fingerprint', drifting), \
                patch.object(bridge.os, 'replace') as publish:
            result = bridge.remove_deployed(self.target)
        self.assertEqual(result['status'], 'skipped-error', result)
        publish.assert_not_called()
        self.assertIn(bridge.MARKER, self.target.read_bytes())

    def test_one_bridged_among_multiple_assets_is_not_present(self):
        multi = self.root / 'multi.asar'
        derived = bridge.derive_target('9.9.9', RICH,
                                       "/out/renderer/assets/styles-n-UNIiNg.js", set(RICH_PARTS))
        archive(multi, bridge.transform_module(RICH, 'patch', derived), '9.9.9',
                dict(RICH_PARTS, **{'/out/renderer/assets/styles-second.js': RICH}))
        before = multi.read_bytes()
        result = bridge.ensure_deployed(multi)
        self.assertEqual(result['status'], 'skipped-unknown')
        self.assertIn('unpatched derivable', result['detail'])
        self.assertEqual(multi.read_bytes(), before)

    def test_bridged_plus_unrelated_asset_stays_present(self):
        # 无关的 styles-* chunk 不可推导时不能把幂等 present 变成每次跳过
        multi = self.root / 'multi-unrelated.asar'
        archive(multi, RICH, '9.9.9',
                dict(RICH_PARTS, **{'/out/renderer/assets/styles-second.js': b'export const x=1;'}))
        self.assertEqual(bridge.ensure_deployed(multi)['status'], 'patched')
        self.assertEqual(bridge.ensure_deployed(multi)['status'], 'present')

    def test_cli_derive_rejects_source_map_sideload(self):
        mapped = self.root / 'mapped.asar'
        archive(mapped, RICH, '9.9.9',
                dict(RICH_PARTS, **{bridge.ASSET + '.map': b'{}'}))
        with self.assertRaises(bridge.BridgeError):
            bridge.derive_from_asar(mapped)

    def test_derive_refuses_unverified_shapes(self):
        asset = "/out/renderer/assets/styles-n-UNIiNg.js"
        anchor = b'"data-testid":hb(WRe,e),"data-session-id":t??`draft`,'
        cases = {
            'duplicate anchor': RICH.replace(anchor, anchor + anchor),
            'duplicate session attribute': RICH.replace(
                b'"data-session-id":t??`draft`,', b'"data-session-id":t??`draft`,"data-session-id":t??`draft`,', 1),
            'missing topic import': RICH.replace(b'import{A as zz,C as gee}from"./parts-TEST.js";', b''),
            'missing store state': RICH.replace(b'getState(){return this.state}', b''),
            'missing closed flag': RICH.replace(b'this.closed=!0', b''),
            'source map': RICH + b'\n//# sourceMappingURL=styles-TEST.js.map',
            'testid pane mismatch': RICH.replace(b'"data-testid":hb(WRe,e)', b'"data-testid":hb(WRe,x)'),
            'unexpected registry entry': RICH.replace(b'stale:!1', b'stale:0'),
            'ambiguous component params': RICH.replace(
                b'function Cde(){return 1}',
                b'function Cde(){return 1}function wrap({paneId:x,sessionId:y,workspacePath:z,'
                b'workspaceIdentity:w,remoteSessionId:v}){return 0}'),
            'non-ascii import source': RICH.replace(b'./parts-TEST.js', b'./parts-\xff.js'),
            'already bridged': RICH + b'\n/* zusage-existing-conversation-store:v1 begin */',
        }
        for name, module in cases.items():
            with self.subTest(name):
                with self.assertRaises(bridge.BridgeError):
                    bridge.derive_target('9.9.9', module, asset, set(RICH_PARTS))
        # topic import 存在但目标 chunk 不在归档里：拒绝
        with self.assertRaises(bridge.BridgeError):
            bridge.derive_target('9.9.9', RICH, asset, set())

    def test_derive_refuses_two_candidate_headers_even_with_identical_parameter_names(self):
        # 歧义守卫单独锁定：第二个候选头与真实 SessionPane 头的参数名完全相同——后置的
        # 「testid pane 参数不匹配」守卫兜不住它（取错候选也「匹配」），只能靠歧义守卫拒绝
        asset = "/out/renderer/assets/styles-n-UNIiNg.js"
        twin = RICH.replace(b'function Cde(){return 1}',
                            b'function Cde(){return 1}function twin({paneId:e,sessionId:t,workspacePath:c,'
                            b'workspaceIdentity:l,remoteSessionId:u}){return 0}')
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.derive_target('9.9.9', twin, asset, set(RICH_PARTS))
        self.assertIn('Ambiguous SessionPane component parameters', str(caught.exception))

    def test_ambiguous_renderer_assets_refuse(self):
        ambiguous = self.root / 'ambiguous.asar'
        clone = RICH.replace(b'"data-testid":hb(WRe,e)', b'"data-testid":zz(QQ,e)')
        archive(ambiguous, RICH, '9.9.9',
                dict(RICH_PARTS, **{'/out/renderer/assets/styles-second.js': clone}))
        result = bridge.ensure_deployed(ambiguous)
        self.assertEqual(result['status'], 'skipped-unknown')
        self.assertIn('ambiguous', result['detail'])

    def test_cli_derive_prints_pasteable_entry(self):
        command = [sys.executable, '-B', str(Path(bridge.__file__).resolve()),
                   'derive', str(self.target)]
        result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("'version': '9.9.9'", result.stdout)
        self.assertIn("'registry': 'hf'", result.stdout)
        self.assertIn("b'\"data-testid\":hb(WRe,e),\"data-session-id\":t??`draft`,'", result.stdout)
        # 已自动补过桥的归档也能推导（按标记还原）
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        after = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(after.returncode, 0, after.stderr)
        self.assertIn("'registry': 'hf'", after.stdout)


class PinnedDriftFallbackTests(unittest.TestCase):
    """表内版本资产字节漂移（宿主对同版本号重 build）：derive 结构推导兜底。

    登记条目钉「重 build 前」的官方字节，asar 里放漂移后的重 build——deploy 走
    derive 兜底打桥、幂等走剥桥推导识别、卸载对称剥离，推导不过仍 fail-closed。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='bridge-drift-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.derived = bridge.derive_target(bridge.HOST_VERSION, RICH, bridge.ASSET, set(RICH_PARTS))
        pinned = dict(self.derived, sha256=hashlib.sha256(RICH).hexdigest())
        pinned.pop('derived', None)
        self.pin = patch.object(bridge, 'HOST_TARGETS', [pinned])
        self.pin.start()
        self.addCleanup(self.pin.stop)
        self.drift = b'/*rebuilt*/' + RICH
        self.target = self.root / 'app.asar'
        archive(self.target, self.drift, bridge.HOST_VERSION, RICH_PARTS)

    def test_drift_falls_back_to_derive_then_present_then_remove(self):
        result = bridge.ensure_deployed(self.target)
        self.assertEqual(result['status'], 'patched', result)
        self.assertIn(bridge.MARKER, read(self.target))
        self.assertIn(bridge.pane_attributes(self.derived), read(self.target))
        # 幂等：兜底桥的 present 识别（pinned 校验不过时剥桥→推导验证）
        again = bridge.ensure_deployed(self.target)
        self.assertEqual(again['status'], 'present', again)
        self.assertIn('derived fingerprint', again['detail'])
        # 卸载对称：剥桥还原漂移原字节
        removed = bridge.remove_deployed(self.target)
        self.assertEqual(removed['status'], 'removed', removed)
        self.assertEqual(read(self.target), self.drift)
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')

    def test_drift_with_unverifiable_shape_stays_fail_closed(self):
        anchor = b'"data-testid":hb(WRe,e),"data-session-id":t??`draft`,'
        broken = self.drift.replace(anchor, anchor + anchor)
        bad = self.root / 'bad.asar'
        archive(bad, broken, bridge.HOST_VERSION, RICH_PARTS)
        result = bridge.ensure_deployed(bad)
        self.assertEqual(result['status'], 'skipped-unknown', result)
        self.assertIn('host build drift', result['detail'])
        self.assertIn('derive refused', result['detail'])
        self.assertEqual(read(bad), broken)

    def test_unverifiable_bytes_under_bridge_stay_fail_closed(self):
        # 剥桥成功但剩余内容不可推导（既漂移又被改坏 store 形状）：卸载与幂等
        # 识别都 fail-closed，不写盘——钉住剥桥后必须过 derive 复核这半步。
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        patched = read(self.target)
        tampered = patched.replace(b'getState(){return this.state}', b'')
        bad = self.root / 'bad2.asar'
        archive(bad, tampered, bridge.HOST_VERSION, RICH_PARTS)
        self.assertEqual(bridge.ensure_deployed(bad)['status'], 'skipped-error')
        self.assertEqual(bridge.remove_deployed(bad)['status'], 'skipped-error')
        self.assertEqual(read(bad), tampered)

    def test_transplanted_bridge_from_other_generation_stays_fail_closed(self):
        # 移植桥：锚点/属性串合法、剥桥可推导，但桥块是其它代际指纹生成的字节
        # （names 映射错误）——重打整模块比对必须拦下，幂等与卸载都拒绝。
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        patched = read(self.target)
        start, end = patched.index(bridge.BEGIN), patched.index(bridge.END) + len(bridge.END)
        transplanted = (patched[:start] + bridge.bridge_code(bridge.NEWEST)[1:-1] +
                        patched[end:])
        bad = self.root / 'bad3.asar'
        archive(bad, transplanted, bridge.HOST_VERSION, RICH_PARTS)
        self.assertEqual(bridge.ensure_deployed(bad)['status'], 'skipped-error')
        self.assertEqual(bridge.remove_deployed(bad)['status'], 'skipped-error')
        self.assertEqual(read(bad), transplanted)

    def test_rebound_pane_attributes_stay_fail_closed(self):
        # 属性串改绑（桥块合法、scope 归属映射错误）：重打整模块比对是唯一防线，
        # 幂等与卸载都拒绝——钉住「整模块逐字节等于现状」不被降级为块级比对。
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        patched = read(self.target)
        tampered = patched.replace(b'"data-zusage-pane-id":e,', b'"data-zusage-pane-id":t,', 1)
        bad = self.root / 'bad4.asar'
        archive(bad, tampered, bridge.HOST_VERSION, RICH_PARTS)
        self.assertEqual(bridge.ensure_deployed(bad)['status'], 'skipped-error')
        self.assertEqual(bridge.remove_deployed(bad)['status'], 'skipped-error')
        self.assertEqual(read(bad), tampered)


class EnsureDeployedTests(unittest.TestCase):
    """插件安装链的 in-place 部署 API：真实读写临时 asar，不碰真机安装。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bridge-ensure-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.target = self.root / 'app.asar'
        archive(self.target)
        self.pin = patch.object(bridge, 'HOST_TARGETS', [synthetic_target(bridge.NEWEST, MINI)])
        self.pin.start()
        self.addCleanup(self.pin.stop)

    def test_ensure_present_short_circuits_without_lock(self):
        # 锁窗口纪律：只读短路在锁外——桥已在位时绝不触碰目标锁（只读检查若被
        # 移回锁内，多窗口并发 SessionStart 会重新整段互卡）
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "patched")
        import runtime_lock
        with patch.object(runtime_lock, "file_lock",
                          side_effect=AssertionError("lock forbidden on present")):
            self.assertEqual(bridge.ensure_deployed(self.target)["status"], "present")

    def test_ensure_builds_outside_lock_and_replaces_inside(self):
        # 构建段（mkstemp 落 stage）在锁外、提交在短锁内：顺序记录锁定结构
        import contextlib
        import runtime_lock
        order = []
        real_lock = runtime_lock.file_lock

        @contextlib.contextmanager
        def lock(lock_path):
            order.append("lock")
            try:
                yield
            finally:
                order.append("unlock")

        real_mkstemp = asar.bounded_mkstemp

        def mkstemp(*args, **kwargs):
            order.append("build")
            return real_mkstemp(*args, **kwargs)

        with patch.object(runtime_lock, "file_lock", lock), \
                patch.object(asar, "bounded_mkstemp", side_effect=mkstemp):
            self.assertEqual(bridge.ensure_deployed(self.target)["status"], "patched")
        self.assertLess(order.index("build"), order.index("lock"))
        self.assertEqual(order[-1], "unlock")

    def test_ensure_rebuilds_when_source_changes_during_build(self):
        # 锁窗口纪律：锁外构建期间目标被并发改写 → 短锁内指纹重验不符 → 丢弃本轮 stage、
        # 基于新内容整体重试一次并成功；二次仍变才按 skipped-error 报告（与 mobile 补装同款）
        real_fingerprint = asar.source_fingerprint
        calls = []

        def fingerprint_with_concurrent_write(path):
            value = real_fingerprint(path)
            calls.append(path)
            if len(calls) == 1:   # 锁外 before 已取：模拟另一进程改写归档里的第三方文件
                archive(self.target, extra={'/other.txt': b'drifted third party bytes\0\xff'})
            return value

        with patch.object(asar, 'source_fingerprint', side_effect=fingerprint_with_concurrent_write):
            result = bridge.ensure_deployed(self.target)
        self.assertEqual(result['status'], 'patched', result)
        self.assertEqual(len(calls), 4, 'before → 重验拒 → 重建 before → 重验过')
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'present')
        self.assertFalse(list(self.root.glob('.zusage-bridge-*')), '被拒的那一轮 stage 已清理')

    def test_ensure_gives_up_after_one_rebuild_when_the_target_keeps_changing(self):
        # 二次重验仍变：按 skipped-error 报告，不无限重建、不发布任何一轮的 stage
        real_fingerprint = asar.source_fingerprint
        calls = []

        def always_drifting(path):
            calls.append(path)
            archive(self.target, extra={'/other.txt': b'drift %d\0\xff' % len(calls)})
            return real_fingerprint(path)

        with patch.object(asar, 'source_fingerprint', side_effect=always_drifting):
            result = bridge.ensure_deployed(self.target)
        self.assertEqual(result['status'], 'skipped-error', result)
        self.assertIn('kept changing', result['detail'])
        self.assertEqual(len(calls), 4, 'before → 重验拒 → 重建 before → 重验拒，到此为止')
        self.assertFalse(list(self.root.glob('.zusage-bridge-*')), '两轮 stage 均已清理')

    def test_patch_present_remove_absent_lifecycle(self):
        # 就地替换不得把安装目录 asar 的权限降成 mkstemp 的 0600
        self.target.chmod(0o644)
        result = bridge.ensure_deployed(self.target)
        self.assertEqual(result["status"], "patched")
        self.assertEqual(result["version"], bridge.HOST_VERSION)
        if os.name == "nt":
            # Windows 的 st_mode 恒 0o666、chmod 只切只读位：精确 0o644 不可观测，只锁「未被降成只读」（可写位保住）
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode) & 0o222, 0o222)
        else:
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o644)
        self.assertIn(".zusage.lock".replace(".zusage", "zusage"), str(list(self.root.iterdir()) or ""))  # 锁文件随 asar 命名
        with self.target.open('rb') as stream:
            header, base = asar.read_header(stream)
            data = bridge._read(stream, dict(asar.iter_files(header)), base, bridge.ASSET)
        self.assertIn(bridge.MARKER, data)
        # 幂等：已带桥再 ensure → present，不重写
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "present")
        # 卸载对称清理 → removed → 还原为干净模块 → absent
        self.assertEqual(bridge.remove_deployed(self.target)["status"], "removed")
        if os.name == "nt":
            # Windows 的 st_mode 恒 0o666、chmod 只切只读位：精确 0o644 不可观测，只锁「未被降成只读」（可写位保住）
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode) & 0o222, 0o222)
        else:
            self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o644)
        with self.target.open('rb') as stream:
            header, base = asar.read_header(stream)
            data = bridge._read(stream, dict(asar.iter_files(header)), base, bridge.ASSET)
        self.assertEqual(hashlib.sha256(data).hexdigest(), hashlib.sha256(MINI).hexdigest())
        self.assertEqual(bridge.remove_deployed(self.target)["status"], "absent")

    def test_upgrade_old_bridge_atomically_for_both_versions(self):
        self.pin.stop()
        targets = [synthetic_target(target, mini_for(target)) for target in bridge.HOST_TARGETS]
        with patch.object(bridge, 'HOST_TARGETS', targets):
            for target in targets:
                with self.subTest(version=target['version']):
                    module = mini_for(target)
                    archive(self.target, module + bridge.bridge_code(target), target['version'])
                    before = self.target.read_bytes()
                    real_replace = bridge.os.replace

                    def replace(stage, destination):
                        self.assertEqual(Path(destination), self.target)
                        self.assertEqual(self.target.read_bytes(), before)
                        self.assertEqual(read(Path(stage), target['asset']), patched_module(module, target))
                        real_replace(stage, destination)

                    with patch.object(bridge.os, 'replace', side_effect=replace) as publish:
                        result = bridge.ensure_deployed(self.target)
                    self.assertEqual(result['status'], 'patched')
                    self.assertEqual(result['version'], target['version'])
                    publish.assert_called_once()
                    self.assertEqual(read(self.target, target['asset']), patched_module(module, target))
                    deployed = self.target.read_bytes()
                    with patch.object(bridge.os, 'replace') as publish:
                        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'present')
                    publish.assert_not_called()
                    self.assertEqual(self.target.read_bytes(), deployed)
                    self.assertEqual(bridge.remove_deployed(self.target)['status'], 'removed')
                    self.assertEqual(read(self.target, target['asset']), module)
                    self.assertEqual(read(self.target, '/other.txt'), b'third party bytes\0\xff')
                    self.assertFalse(list(self.root.glob('.zusage-bridge-*')))

    def test_upgrade_failure_leaves_old_archive_intact(self):
        archive(self.target, MINI + bridge.BRIDGE)
        before = self.target.read_bytes()
        with patch.object(bridge.os, 'replace', side_effect=OSError('publication failed')):
            result = bridge.ensure_deployed(self.target)
        # 发布被拒的新契约：stage 保留移交（issue #67），由调用方转存待替换链或清理
        self.assertEqual(result['status'], 'replace-failed')
        self.assertTrue(Path(result['stage']).is_file())
        self.assertIn('publication failed', result['detail'])
        self.assertEqual(self.target.read_bytes(), before)
        Path(result['stage']).unlink()
        # stage 构建或发布前的其它异常仍走 skipped-error 且不残留
        with patch.object(bridge, '_rewrite_to', side_effect=OSError('disk error')):
            result = bridge.ensure_deployed(self.target)
        self.assertEqual(result['status'], 'skipped-error')
        self.assertEqual(self.target.read_bytes(), before)
        self.assertFalse(list(self.root.glob('.zusage-bridge-*')))

    def test_ensure_rejects_tampering_and_suffix_without_writes(self):
        suffix = b'\n;globalThis.thirdParty = 1;'
        current = patched_module(MINI, bridge.NEWEST)
        for module in [MINI + bridge.BRIDGE + suffix, current + suffix,
                       current.replace(b'"data-zusage-scope-version":"1"',
                                       b'"data-zusage-scope-version":"2"'),
                       current.replace(b'const key', b'const KEY')]:
            archive(self.target, module)
            before = self.target.read_bytes()
            with patch.object(bridge.os, 'replace') as publish:
                self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'skipped-error')
            publish.assert_not_called()
            self.assertEqual(self.target.read_bytes(), before)

    def test_unknown_version_and_unreadable_path_never_raise(self):
        unknown = self.root / 'unknown.asar'
        archive(unknown, version='9.9.9')
        result = bridge.ensure_deployed(unknown)
        self.assertEqual(result["status"], "skipped-unknown")
        self.assertEqual(result["version"], '9.9.9')
        self.assertEqual(bridge.ensure_deployed(self.root / 'missing.asar')["status"], "skipped-error")
        self.assertEqual(bridge.remove_deployed(self.root / 'missing.asar')["status"], "skipped-error")
        # 其它文件在桥旁不受影响：unknown 归档未被改写
        self.assertEqual(bridge.remove_deployed(unknown)["status"], "skipped-unknown")

    def test_asset_drift_for_pinned_version_fails_closed(self):
        # 版本已登记但资产内容与指纹不符（宿主 build 漂移）：拒绝手术
        drifted = self.root / 'drift.asar'
        archive(drifted, module=MINI + b' ')
        result = bridge.ensure_deployed(drifted)
        self.assertEqual(result["status"], "skipped-unknown")
        self.assertIn("hash mismatch", result["detail"])


VM_ASSERTIONS = r''' 
(async () => {
 const scope = {sessionId:'session',workspacePath:'/workspace with spaces',remoteSessionId:'remote'};
 const store = new FixtureStore();
 store.listeners = new Set(); store.liveDeltaListeners = new Set();
 store.modelTransitionListeners = new Set(); store.closed = false;
 store.state = {snapshot:{sessionId:'session',seq:1,rows:[{text:'host'}]},status:'live'};
 store.state.circular = store.state;
 const session = {store,refCount:2};
 const layer = {entries:new Map([[hee(scope.sessionId),session]]),disposed:false};
 const entry = {layer,refCount:3,stale:false};
 pf.set(Ode(scope),entry);
 let rpc = 0;
 store.connect = store.close = layer.acquire = () => {rpc++;throw Error('Forbidden lifecycle');};
 const handle = getExistingConversationStore(scope);
 assert.deepEqual(Object.keys(handle).sort(), ['getState','off','subscribe']);
 assert(Object.isFrozen(handle));
 assert.equal(session.store,store);
 const state = handle.getState();
 assert.equal(handle.getState(),state); assert.notEqual(state,store.state); assert.equal(state.circular,state);
 assert(Object.isFrozen(state.snapshot.rows[0]));
 try {state.snapshot.rows[0].text='consumer';state.snapshot.rows.push({});} catch (_) {}
 assert.equal(store.state.snapshot.rows[0].text,'host');
 assert(!Object.isFrozen(store.state.snapshot));
 store.state.snapshot.rows[0].text='new';
 assert.equal(handle.getState(),state);
 assert.equal(handle.getState().snapshot.rows[0].text,'host');
 assert.equal(state.snapshot.rows[0].text,'host');
 let calls=0; const off = handle.subscribe(() => calls++);
 handle.subscribe(() => {throw Error('consumer error');});
 handle.subscribe(async () => {throw Error('async consumer error');});
 store.setState({status:'live'}); assert.equal(calls,1);
 const liveState = handle.getState();
 assert.notEqual(liveState,state);
 assert.equal(liveState.snapshot.rows[0].text,'new');
 assert.equal(handle.getState(),liveState);
 off(); off(); store.setState({status:'live'}); assert.equal(calls,1);
 handle.off();handle.off(); assert.equal(store.listeners.size,0);
 assert.equal(handle.getState(),null);
 assert.equal(entry.refCount,3);assert.equal(session.refCount,2);assert.equal(rpc,0);
 for (const invalid of [null, [], {}, {...scope,sessionId:''}, {...scope,remoteSessionId:'__base__'},
   {...scope,sessionId:'a b'}, {...scope,workspaceIdentity:3}, {...scope,extra:true},
   {...scope,workspacePath:'\0'}, {...scope,get sessionId(){throw Error('getter');}}])
   assert.throws(() => getExistingConversationStore(invalid), /scope|identifier/);
 assert.equal(getExistingConversationStore({...scope,remoteSessionId:'other'}),null);
 assert.equal(getExistingConversationStore({...scope,workspacePath:'/other'}),null);
 assert.equal(getExistingConversationStore({...scope,sessionId:'missing'}),null);
 for (const mode of ['closed','stale','disposed','replaced','sessionReplaced','storeReplaced']) {
   const h = getExistingConversationStore(scope); const cancel = h.subscribe(() => {throw Error('stale');});
   if(mode==='closed')store.closed=true;
   if(mode==='stale')entry.stale=true;
   if(mode==='disposed')layer.disposed=true;
   if(mode==='replaced')pf.set(Ode(scope),{...entry});
   if(mode==='sessionReplaced')layer.entries.set(hee(scope.sessionId),{store});
   if(mode==='storeReplaced')session.store={closed:false};
   assert.equal(getExistingConversationStore(scope) === null, ['closed','stale','disposed'].includes(mode));
   assert.equal(h.getState(),null);cancel();h.off();assert.equal(store.listeners.size,0);
   store.closed=false;entry.stale=false;layer.disposed=false;session.store=store;
   pf.set(Ode(scope),entry);layer.entries.set(hee(scope.sessionId),session);
 }
 const h = getExistingConversationStore(scope);h.subscribe(()=>{calls++;});
 store.closed=true;store.setState({status:'closed'});assert.equal(store.listeners.size,0);
 assert.equal(h.getState(),null);store.closed=false;store.setState({status:'live'});
 assert.equal(entry.refCount,3);assert.equal(session.refCount,2);assert.equal(rpc,0);
 const identityScope = {...scope,workspaceIdentity:' identity '};
 pf.set(Ode(identityScope),entry);
 assert(getExistingConversationStore({...identityScope,workspacePath:'/different'}));
 assert.equal(typeof globalThis.__zusageGetExistingConversationStore,'function');
 assert.equal(typeof globalThis.__zusageConversationDiagnostics,'function');
 const diag = globalThis.__zusageConversationDiagnostics();
 assert(diag.keys.includes(Ode(scope)));
 const live = diag.sessions.find(item => item.topic === hee(scope.sessionId));
 assert(live && live.status === 'live' && live.seq === 1);
 assert(diag.keys.includes(Ode(identityScope)));
 /* v2 acquire：仅 sess_subagent_ 前缀 + 本地键；非子代理 id 与白名单外字段拒绝；
  * 主 layer 的 acquire 被 Forbidden 替身占据时按失败返回 null 不抛（此时该键
  * 仍是主 entry）。成功路径另装 childLayer：lease off 归还、包装器停机；
  * childLayer.entries 兼带主会话条目，保持其后 diag 断言可查。 */
 assert.equal(typeof globalThis.__zusageAcquireConversationStore,'function');
 assert.equal(acquireSubagentConversationStore({sessionId:'session',workspacePath:'/workspace with spaces'}),null);
 assert.equal(acquireSubagentConversationStore({sessionId:'sess_subagent_x',workspacePath:'/workspace with spaces'}),null);
 assert.throws(() => acquireSubagentConversationStore({sessionId:'sess_subagent_x',workspacePath:'/workspace with spaces',remoteSessionId:'remote'}), /scope/);
 const leaseStore = new FixtureStore();
 leaseStore.state = {snapshot:{sessionId:'sess_subagent_c',seq:1,rows:[]},status:'live'};
 leaseStore.listeners = new Set(); leaseStore.liveDeltaListeners = new Set();
 leaseStore.modelTransitionListeners = new Set(); leaseStore.closed = false;
 let released = 0;
 const childEntries = new Map([[hee(scope.sessionId),session]]);
 const childLayer = {entries:childEntries,disposed:false,
   acquire(sid){const le={store:leaseStore,refCount:1,keepWarmTimer:null};childEntries.set(hee(sid),le);le.refCount++;return {sessionId:sid,store:leaseStore,release(){released++;le.refCount--;}};}};
 const childScope = {sessionId:'sess_subagent_c',workspacePath:'/workspace with spaces'};
 const childEntry = {layer:childLayer,stale:false};
 pf.set(Ode(childScope),childEntry);
 const childHandle = acquireSubagentConversationStore(childScope);
 assert(childHandle);
 assert.equal(childHandle.getState().snapshot.sessionId,'sess_subagent_c');
 const childOff = childHandle.subscribe(() => {});
 childOff(); childHandle.off();
 assert.equal(released,1);
 assert.equal(childHandle.getState(),null);
 /* v180 review：fail-closed 变体——stale/disposed/acquire 非函数/store 已闭全走 null */
 childEntry.stale = true;
 assert.equal(acquireSubagentConversationStore(childScope),null);
 childEntry.stale = false;
 childLayer.disposed = true;
 assert.equal(acquireSubagentConversationStore(childScope),null);
 childLayer.disposed = false;
 const savedAcquire = childLayer.acquire;
 childLayer.acquire = null;
 assert.equal(acquireSubagentConversationStore(childScope),null);
 childLayer.acquire = savedAcquire;
 leaseStore.closed = true;
 assert.equal(acquireSubagentConversationStore(childScope),null);
 leaseStore.closed = false;
 const diag2 = globalThis.__zusageConversationDiagnostics();
 assert(diag2.sessions.find(item => item.topic === hee(scope.sessionId)).status === 'live');
 await new Promise(resolve => setTimeout(resolve,0));
 console.log('VM contract passed');
})().catch(error => { throw error; });
'''.replace('setTimeout(resolve,0)', 'Promise.resolve().then(resolve)')


class PlanDeployTests(unittest.TestCase):
    """并入钩子 renderer_bridge.plan_deploy：loader 与桥
    落进同一次重打包，桥在任何不利情形下都只是不并入。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bridge-plan-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.target = self.root / 'app.asar'
        archive(self.target, extra={'/out/main/index.js': b"console.log('official');"})
        self.pin = patch.object(bridge, 'HOST_TARGETS', [synthetic_target(bridge.NEWEST, MINI)])
        self.pin.start()
        self.addCleanup(self.pin.stop)
        # 私有模块实例：不动全局 patch_install 的 ASAR/RUNTIME 状态
        spec = importlib.util.spec_from_file_location(
            'plan_deploy_patch_install', Path(__file__).resolve().parents[1] / 'patch_install.py')
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        runtime = self.root / 'runtime'
        runtime.mkdir()
        (runtime / 'inject-main.cjs').write_text('// fixture', encoding='utf-8')
        self.pi.set_target(self.target)
        self.pi.set_runtime(runtime)
        self.pi._LANG = 'en'
        environment = patch.dict(os.environ, {'ZUSAGE_NO_MONITOR': '1', 'ZUSAGE_MONITOR_QUIET': '1'})
        environment.start()
        self.addCleanup(environment.stop)
        for target, kwargs in (('client_running', {'return_value': False}),
                               ('syntax_check', {'return_value': True}),
                               ('launch_monitor', {'return_value': None})):
            patched = patch.object(self.pi, target, **kwargs)
            patched.start()
            self.addCleanup(patched.stop)
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def rebuild(self):
        """换一份内容不同的归档（mtime 显式前移，身份戳必然变）。"""
        archive(self.target, extra={'/out/main/index.js': b"console.log('official v2');"})
        st = self.target.stat()
        os.utime(self.target, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))

    def install_with_plan(self, repack):
        return self.pi.install(extra_modify=lambda: bridge.plan_deploy(self.target))

    def test_missing_bridge_is_planned_without_touching_the_archive(self):
        before, mtime = self.target.read_bytes(), self.target.stat().st_mtime_ns
        planned = bridge.plan_deploy(self.target)
        self.assertEqual(sorted(planned), ['modify', 'source'])
        self.assertEqual(planned['source'], asar.source_fingerprint(self.target))
        self.assertEqual(list(planned['modify']), [bridge.ASSET])
        self.assertEqual(planned['modify'][bridge.ASSET], patched_module(MINI, bridge.NEWEST))
        self.assertNotIn(bridge.MARKER, read(self.target))
        self.assertEqual((self.target.read_bytes(), self.target.stat().st_mtime_ns), (before, mtime),
                         'plan_deploy 只读')

    def test_present_bridge_is_not_planned(self):
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        self.assertIsNone(bridge.plan_deploy(self.target))

    def test_unknown_host_layout_is_not_planned(self):
        archive(self.target, module=b'console.log("no renderer shape here");')
        self.assertIsNone(bridge.plan_deploy(self.target))

    def test_unreadable_archive_is_not_planned(self):
        self.assertIsNone(bridge.plan_deploy(self.root / 'missing.asar'))

    def test_loader_install_and_bridge_land_in_one_repack(self):
        with patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack:
            self.assertTrue(self.install_with_plan(repack))
            self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'present')
        self.assertEqual(repack.call_count, 1, 'loader 与桥只重打包一次')
        self.assertIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.target))
        self.assertIn(bridge.MARKER, read(self.target))
        self.assertEqual(read(self.target, '/other.txt'), b'third party bytes\0\xff', '第三方资产原样保留')
        self.assertEqual(metadata(self.target)['/alias'], {'link': 'other.txt'}, '链接项原样保留')
        self.assertTrue(metadata(self.target)['/external'].get('unpacked'), '外置项原样保留')

    def test_stale_plan_falls_back_to_the_separate_bridge_pass(self):
        planned = bridge.plan_deploy(self.target)
        self.rebuild()
        with patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack, \
                patch.object(bridge, '_rewrite_to', wraps=bridge._rewrite_to) as bridge_writes:
            self.assertTrue(self.pi.install(extra_modify=lambda: planned))
            self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched',
                             '过期计划没有并入：桥由事后的独立补装落下')
        self.assertEqual(repack.call_count, 1, 'loader 只重打包一次，且这次不带桥')
        self.assertNotIn(bridge.MARKER, self.pi.entry_bytes_of(self.target))
        self.assertEqual(bridge_writes.call_count, 1, '桥走原来的独立写入')

    def test_merged_package_survives_a_pending_swap(self):
        real_replace = os.replace

        def locked(src, dst):
            if Path(dst) == self.target:
                raise PermissionError(13, 'The process cannot access the file')
            return real_replace(src, dst)
        with patch.object(self.pi, 'client_running', return_value=True), \
                patch.object(self.pi.os, 'replace', side_effect=locked), \
                patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack:
            self.assertFalse(self.install_with_plan(repack))
            self.assertEqual(self.pi.pending_tmp('install')['operation'], 'install')
            self.assertIn(bridge.MARKER, read(self.pi.TMP))
        # 客户端退出后收尾（client_running 回到夹具默认的 False）：监控所在的另一进程完整验包
        with patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack:
            self.assertTrue(self.pi.install(finalize=True))
            self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'present')
        self.assertEqual(repack.call_count, 0, '排定与收尾之间没有第二次重打包')
        self.assertIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.target))


class PlanRemoveTests(unittest.TestCase):
    """并入钩子 renderer_bridge.plan_remove：loader 卸载与剥桥落进同一份（待替换）包
    （issue #860——收尾监控完成的卸载与当场成功的结果一致）；桥在任何不利情形下都只是不并入。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bridge-remove-plan-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.target = self.root / 'app.asar'
        archive(self.target)
        self.pin = patch.object(bridge, 'HOST_TARGETS', [synthetic_target(bridge.NEWEST, MINI)])
        self.pin.start()
        self.addCleanup(self.pin.stop)
        spec = importlib.util.spec_from_file_location(
            'plan_remove_patch_install', Path(__file__).resolve().parents[1] / 'patch_install.py')
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        runtime = self.root / 'runtime'
        runtime.mkdir()
        (runtime / 'inject-main.cjs').write_text('// fixture', encoding='utf-8')
        self.pi.set_target(self.target)
        self.pi.set_runtime(runtime)
        self.pi._LANG = 'en'
        environment = patch.dict(os.environ, {'ZUSAGE_NO_MONITOR': '1', 'ZUSAGE_MONITOR_QUIET': ''})
        environment.start()
        self.addCleanup(environment.stop)
        for target, kwargs in (('client_running', {'return_value': False}),
                               ('syntax_check', {'return_value': True}),
                               ('launch_monitor', {'return_value': None})):
            patched = patch.object(self.pi, target, **kwargs)
            patched.start()
            self.addCleanup(patched.stop)
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def install_with_loader_and_bridge(self):
        """「已装好」的归档：带注入行的主入口（指向夹具运行目录）+ 已打上的桥。"""
        archive(self.target, extra={'/out/main/index.js':
                                    b"console.log('official v1');\n" + self.pi.INJECT_LINE.encode()})
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        self.assertIn(bridge.MARKER, read(self.target))

    def remove_with_plan(self):
        return self.pi.remove(extra_modify=lambda: bridge.plan_remove(self.target))

    def test_deployed_bridge_is_planned_without_touching_the_archive(self):
        self.install_with_loader_and_bridge()
        before, mtime = self.target.read_bytes(), self.target.stat().st_mtime_ns
        planned = bridge.plan_remove(self.target)
        self.assertEqual(sorted(planned), ['modify', 'source'])
        self.assertEqual(planned['source'], asar.source_fingerprint(self.target))
        self.assertEqual(list(planned['modify']), [bridge.ASSET])
        self.assertEqual(planned['modify'][bridge.ASSET], MINI, '剥桥后还原成打桥前的模块')
        self.assertEqual((self.target.read_bytes(), self.target.stat().st_mtime_ns), (before, mtime),
                         'plan_remove 只读')

    def test_absent_bridge_is_not_planned(self):
        self.install_with_loader_and_bridge()
        self.assertEqual(bridge.remove_deployed(self.target)['status'], 'removed')
        self.assertIsNone(bridge.plan_remove(self.target))

    def test_unknown_host_layout_and_unreadable_archive_are_not_planned(self):
        archive(self.target, version='9.9.9', module=b'console.log("no renderer shape here");')
        self.assertIsNone(bridge.plan_remove(self.target))
        self.assertIsNone(bridge.plan_remove(self.root / 'missing.asar'))

    def test_loader_removal_and_bridge_strip_land_in_one_repack(self):
        self.install_with_loader_and_bridge()
        with patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack:
            self.assertTrue(self.remove_with_plan())
        self.assertEqual(repack.call_count, 1, 'loader 与桥只重打包一次')
        self.assertIs(self.pi.injected_state(), False)
        self.assertNotIn(bridge.MARKER, read(self.target))
        self.assertEqual(read(self.target), MINI)
        self.assertEqual(read(self.target, '/other.txt'), b'third party bytes\0\xff', '第三方资产原样保留')
        self.assertEqual(bridge.remove_deployed(self.target)['status'], 'absent', '卸载链事后的独立剥离成了空操作')

    def test_merged_package_survives_a_pending_removal(self):
        # issue #860 的场景：客户端运行中卸载 → 待收尾包里已经没有桥 → 监控收尾后桥也没了
        self.install_with_loader_and_bridge()
        real_replace = os.replace

        def locked(src, dst):
            if Path(dst) == self.target:
                raise PermissionError(13, 'The process cannot access the file')
            return real_replace(src, dst)
        with patch.object(self.pi, 'client_running', return_value=True), \
                patch.object(self.pi.os, 'replace', side_effect=locked), \
                patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack:
            self.assertFalse(self.remove_with_plan())
            self.assertEqual(self.pi.pending_tmp('remove')['operation'], 'remove')
            self.assertNotIn(bridge.MARKER, read(self.pi.TMP), '待收尾包里没有桥')
            self.assertNotIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.pi.TMP))
        # 客户端退出后收尾（client_running 回到夹具默认的 False）：监控所在的另一进程完整验包
        with patch.object(self.pi, 'repack', wraps=self.pi.repack) as repack:
            self.assertTrue(self.pi.finalize_tmp(operation='remove'))
        self.assertEqual(repack.call_count, 0, '排定与收尾之间没有第二次重打包')
        self.assertIs(self.pi.injected_state(), False)
        self.assertNotIn(bridge.MARKER, read(self.target))

    def test_stale_plan_is_not_merged_and_the_bridge_outlives_the_loader(self):
        # 计划之后归档变了（身份戳不符）：不并入，只剥 loader；桥留给卸载链事后的独立剥离，绝不写坏归档
        self.install_with_loader_and_bridge()
        planned = bridge.plan_remove(self.target)
        current = self.target.stat()
        os.utime(self.target, ns=(current.st_atime_ns, current.st_mtime_ns + 2_000_000_000))
        self.assertTrue(self.pi.remove(extra_modify=lambda: planned))
        self.assertIs(self.pi.injected_state(), False)
        self.assertIn(bridge.MARKER, read(self.target))
        self.assertEqual(bridge.remove_deployed(self.target)['status'], 'removed')

    def test_without_the_hook_the_bridge_outlives_a_staged_removal(self):
        # 对照：卸载器不接钩子（独立链／旧调用形状）时待收尾包只剥 loader——这正是 #860 里
        # 监控收尾的卸载会留桥的原因，插件链由 overlay_install._remove_overlay 接上钩子。
        self.install_with_loader_and_bridge()
        with patch.object(self.pi, 'client_running', return_value=True), \
                self.locked_target():
            self.assertFalse(self.pi.remove())
            self.assertIn(bridge.MARKER, read(self.pi.TMP))
        self.assertTrue(self.pi.finalize_tmp(operation='remove'))
        self.assertIs(self.pi.injected_state(), False)
        self.assertIn(bridge.MARKER, read(self.target))

    def locked_target(self):
        """客户端占用：只拒绝落到目标 asar 的替换，其余 os.replace 照常。"""
        real_replace = os.replace

        def locked(src, dst):
            if Path(dst) == self.target:
                raise PermissionError(13, 'The process cannot access the file')
            return real_replace(src, dst)
        return patch.object(self.pi.os, 'replace', side_effect=locked)


class BridgeApplicableTests(unittest.TestCase):
    """只读预判 renderer_bridge.bridge_applicable：
    与安装链打桥同一套判定，不算整包摘要、不写盘、不取锁。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bridge-applicable-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.target = self.root / 'app.asar'

    def probe(self, target=None):
        """跑一次预判，并在每条返回路径上钉住：不算整包摘要、不改归档字节与 mtime、不落文件。"""
        target = Path(target) if target is not None else self.target
        before = (target.read_bytes(), target.stat().st_mtime_ns) if target.exists() else None
        listing = sorted(self.root.iterdir())
        with patch.object(asar, 'source_fingerprint',
                          side_effect=AssertionError('预判不得对整包做流式 SHA256')):
            result = bridge.bridge_applicable(target)
        self.assertEqual(sorted(self.root.iterdir()), listing, '不落 stage、不建锁文件')
        if before is not None:
            self.assertEqual((target.read_bytes(), target.stat().st_mtime_ns), before)
        return result

    def test_derivable_host_is_applicable(self):
        archive(self.target, RICH, '9.9.9', RICH_PARTS)
        self.assertIs(self.probe(), True)

    def test_deployed_and_registered_hosts_are_applicable(self):
        archive(self.target, RICH, '9.9.9', RICH_PARTS)
        self.assertEqual(bridge.ensure_deployed(self.target)['status'], 'patched')
        self.assertIs(self.probe(), True)   # 已按推导带桥
        archive(self.target)   # 表内版本：资产与登记条目逐字节一致（合成指纹）
        with patch.object(bridge, 'HOST_TARGETS', [synthetic_target(bridge.NEWEST, MINI)]):
            self.assertIs(self.probe(), True)

    def test_registered_drift_refusing_derivation_is_not_applicable(self):
        # 表内版本但资产哈希漂移、结构又推不出：答案关乎这份归档，不是版本号
        archive(self.target)   # MINI 既不是登记指纹，也推不出
        self.assertIs(self.probe(), False)

    def test_refused_derivation_is_not_applicable(self):
        archive(self.target, b'console.log("no renderer shape here");', '9.9.9')
        self.assertIs(self.probe(), False)

    def test_unreadable_or_foreign_archive_is_undeterminable(self):
        # None＝无法判定：既不冒充「已适配」，也不冒充「推导被拒」，调用方按未适配处理
        self.assertIsNone(self.probe(self.root / 'missing.asar'))
        archive(self.target)
        with patch.object(asar, 'read_header', side_effect=OSError('fixture denied')):
            self.assertIsNone(self.probe())
        foreign = self.root / 'foreign.asar'   # 资产可推导但不是宿主包
        make_asar(foreign, files={
            '/package.json': json.dumps({'name': 'other-desktop', 'version': '9.9.9',
                                         'type': 'module'}).encode(),
            '/out/renderer/assets/styles-TEST.js': RICH})
        self.assertIsNone(self.probe(foreign))

    def test_unforeseen_inspect_status_is_undeterminable(self):
        # _inspect_deploy 现在只返回 present / skipped-unknown；将来若新增 result 状态，或载荷缺了
        # status 键，预判必须落到 None（无法判定），不冒充「推导被拒」
        for payload in ({'status': 'skipped-error', 'version': '9.9.9'}, {'version': '9.9.9'}):
            with self.subTest(payload=payload), \
                    patch.object(bridge, '_inspect_deploy', return_value=('result', payload)):
                self.assertIsNone(bridge.bridge_applicable(self.target))


if __name__ == "__main__":
    unittest.main()
