# -*- coding: utf-8 -*-
"""会话资源中心的匿名合成夹具（零第三方依赖，兼容 Python 3.8+）。

镜像宿主 CLI 用量库的 session / message / part / session_purge 四张表与它们的触发器，以及 artifact 目录布局
（specs/session-assets-host-facts.md §7）：用户附件的 artifact 是 `<会话目录>/<toolCallId>-tool-result-<uuid>.txt`
的 data-URL 文本容器，粘贴图片的 toolCallId 是 `prompt-*`，文件选择上传是 `attachment-<n>`。

全部内容为合成数据：id 由固定命名空间的 uuid5 派生（同一次 build 内确定、跨进程可复现）、路径只落在夹具根目录或
`/synthetic` 之下、图片由本模块按像素程序生成；不含任何真实用户数据。测试经
`tests/helpers/py_test_support.py` 的 `load_module` 载入本模块，不要在测试文件之间裸导入。

**项目归属不是这张库的属性**：会话属于哪个产品项目由宿主索引决定，同一目录下的会话可以分属不同项目；
CLI 库 `session.project_id` 只是宿主写入的目录 slug，数据层不得把它当归属权威。所以本夹具不表达项目归属，
范围隔离类用例由测试显式给出「已授权会话 id 集合」。

    fx = session_assets_fixture.build_default(tempdir)       # 当前代际 schema
    fx = session_assets_fixture.build_legacy_schema(tempdir)  # 旧代际 schema（缺新列）
    fx.db_path        # 合成 CLI 库
    fx.artifacts_dir  # 合成 artifact 根
    fx.sessions       # 名称 -> 会话 id
    fx.caps           # 平台能力：symlink / hardlink 是否可用（不可用时对应负例缺席，测试据此跳过）
"""
import base64
import hashlib
import json
import os
import re
import shutil
import sqlite3
import struct
from pathlib import Path
import time
import uuid
import zlib

NS = uuid.UUID("7d3a1f62-5c48-4e0b-9a17-6f2b4c8e1d05")
CLI_VERSION = "0.18.3"
ALPHA_DIR = "/synthetic/home/projects/alpha"
BETA_DIR = "/synthetic/home/projects/beta"

# 与真库 sqlite_master 逐对象比对过的 DDL（列集与约束一致；触发器原样保留，测试才能复刻宿主约束下的行为）。
# 旧代际 CLI 库没有的列（宿主 v4.0.0 基线 → 4.1.2 之间新增）。`build_legacy_schema` 从 DDL 里去掉它们，
# 用来证明数据层的 `PRAGMA table_info` 能力校验会降级而不是按缺列硬取值。
_LEGACY_ABSENT_COLUMNS = ("owner_project_path",)

_SCHEMA = """
CREATE TABLE session (
        id text primary key,
        project_id text not null,
        workspace_id text,
        parent_id text,
        slug text not null,
        directory text not null,
        path text,
        title text not null,
        version text not null,
        share_url text,
        summary_additions integer,
        summary_deletions integer,
        summary_files integer,
        summary_diffs text,
        revert text,
        permission text,
        time_created integer not null,
        time_updated integer not null,
        time_compacting integer,
        time_archived integer
      , task_type text not null default 'interactive', title_source text not null default 'first_input'
        check(title_source in ('default', 'first_input', 'generated', 'custom')), title_message_id text, time_title_updated integer, trace_id text, time_deleted integer, last_outcome text, owner_project_path text);
CREATE TABLE message (
        id text primary key,
        session_id text not null references session(id) on delete cascade,
        time_created integer not null,
        time_updated integer not null,
        data text not null
      , sequence integer);
CREATE TABLE part (
        id text primary key,
        message_id text not null references message(id) on delete cascade,
        session_id text not null,
        time_created integer not null,
        time_updated integer not null,
        data text not null
      , sequence integer);
CREATE TABLE session_purge (
        session_id text primary key,
        root_id text not null,
        operation_id text not null,
        retained_artifacts text not null,
        workspace_path text not null,
        workspace_identity text,
        state text not null check(state in ('deleting', 'deleted'))
      , owner_project_path text);
CREATE INDEX session_purge_root_idx
        on session_purge(root_id);
CREATE INDEX message_session_sequence_idx
        on message(session_id, sequence, time_created, id);
CREATE INDEX part_message_id_id_idx
        on part(message_id, id);
CREATE INDEX part_session_idx on part(session_id);
CREATE INDEX part_session_message_sequence_idx
        on part(session_id, message_id, sequence);
CREATE INDEX message_session_time_created_id_idx
        on message(session_id, time_created, id);
CREATE INDEX part_message_sequence_idx
        on part(message_id, sequence, time_created, id);
CREATE INDEX session_parent_idx on session(parent_id);
CREATE INDEX session_project_idx on session(project_id);
CREATE INDEX session_task_type_idx on session(task_type);
CREATE INDEX session_trace_idx on session(trace_id);
CREATE INDEX session_workspace_idx on session(workspace_id);
CREATE TRIGGER message_sequence_autofill
      after insert on message
      when new.sequence is null
      begin
        update message
        set sequence = (
          select coalesce(max(sequence), -1) + 1
          from message
          where session_id = new.session_id
        )
        where id = new.id;
      end;
CREATE TRIGGER part_sequence_autofill
      after insert on part
      when new.sequence is null
      begin
        update part
        set sequence = (
          select coalesce(max(sequence), -1) + 1
          from part
          where message_id = new.message_id
        )
        where id = new.id;
      end;
CREATE TRIGGER session_purge_child_guard before insert on session
      when exists(select 1 from session_purge where session_id=new.parent_id)
      begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_insert_guard
      before insert on session
      when exists(select 1 from session_purge where session_id=new.id)
      begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_message_insert before insert on message
        when exists(select 1 from session_purge where session_id=new.session_id)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_message_update before update on message
        when exists(select 1 from session_purge where session_id=new.session_id)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_part_insert before insert on part
        when exists(select 1 from session_purge where session_id=new.session_id)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_part_update before update on part
        when exists(select 1 from session_purge where session_id=new.session_id)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_reference_part_data_insert before insert on part
        when exists(select 1 from session_purge where state='deleting'
          and instr(new.data, 'zcode-artifact://' || session_id || '/')>0)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_reference_message_data_insert before insert on message
        when exists(select 1 from session_purge where state='deleting'
          and instr(new.data, 'zcode-artifact://' || session_id || '/')>0)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_reference_message_data_update before update of data on message
        when exists(select 1 from session_purge where state='deleting'
          and instr(new.data, 'zcode-artifact://' || session_id || '/')>0)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_reference_part_data_update before update of data on part
        when exists(select 1 from session_purge where state='deleting'
          and instr(new.data, 'zcode-artifact://' || session_id || '/')>0)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_reference_session_revert_insert before insert on session
        when exists(select 1 from session_purge where state='deleting'
          and instr(new.revert, 'zcode-artifact://' || session_id || '/')>0)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_reference_session_revert_update before update of revert on session
        when exists(select 1 from session_purge where state='deleting'
          and instr(new.revert, 'zcode-artifact://' || session_id || '/')>0)
        begin select raise(abort, 'session-data.deleting'); end;
CREATE TRIGGER session_purge_update_guard before update on session
      when exists(select 1 from session_purge where session_id=new.id or (new.parent_id is not old.parent_id and session_id=new.parent_id))
      begin select raise(abort, 'session-data.deleting'); end;
"""

def _legacy_schema():
    """去掉 `_LEGACY_ABSENT_COLUMNS` 之后的 DDL（只改列定义，不动触发器与索引）。

    列定义有三种排版：独占一行且逗号在后、跟在上一行行尾、以及尾段的换行前置逗号，三种都处理；
    删完再核对列名确实不在 DDL 里——排版认不出时直接报错，不静默保留该列。"""
    legacy = _SCHEMA
    for column in _LEGACY_ABSENT_COLUMNS:
        legacy = re.sub(r"(?m)^[ \t]+%s[ \t]+[a-z]+,[ \t]*\n" % re.escape(column), "", legacy)
        legacy = legacy.replace(", %s text" % column, "")
        legacy = legacy.replace("\n      , %s text" % column, "")
    left = [c for c in _LEGACY_ABSENT_COLUMNS if re.search(r"\b%s\b" % re.escape(c), legacy)]
    if left:
        raise ValueError("legacy schema still defines column(s): %s" % ", ".join(left))
    return legacy


# 最小合法 JPEG（1x1 灰度），用于魔数校验类用例；内容无意义。
_MINIMAL_JPEG = bytes([
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
    0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B, 0x0C, 0x19, 0x12,
    0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20, 0x24, 0x2E, 0x27,
    0x20, 0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29, 0x2C, 0x30, 0x31, 0x34, 0x34, 0x34,
    0x1F, 0x27, 0x39, 0x3D, 0x38, 0x32, 0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF, 0xC0, 0x00, 0x0B,
    0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00, 0x1F, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0xFF, 0xC4, 0x00,
    0xB5, 0x10, 0x00, 0x02, 0x01, 0x03, 0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00,
    0x00, 0x01, 0x7D, 0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06,
    0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xA1, 0x08, 0x23, 0x42, 0xB1,
    0xC1, 0x15, 0x52, 0xD1, 0xF0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0A, 0x16, 0x17, 0x18,
    0x19, 0x1A, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2A, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3A,
    0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4A, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
    0x5A, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6A, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78,
    0x79, 0x7A, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8A, 0x92, 0x93, 0x94, 0x95, 0x96,
    0x97, 0x98, 0x99, 0x9A, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xB2, 0xB3,
    0xB4, 0xB5, 0xB6, 0xB7, 0xB8, 0xB9, 0xBA, 0xC2, 0xC3, 0xC4, 0xC5, 0xC6, 0xC7, 0xC8, 0xC9,
    0xCA, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8, 0xD9, 0xDA, 0xE1, 0xE2, 0xE3, 0xE4, 0xE5,
    0xE6, 0xE7, 0xE8, 0xE9, 0xEA, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xF8, 0xF9, 0xFA,
    0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0xFB, 0xF5, 0x7E, 0xFF, 0xD9,
])


def _uuid(*parts):
    return str(uuid.uuid5(NS, "\u0000".join(str(p) for p in parts)))


def tiny_png(width=4, height=3, rgb=(73, 143, 225)):
    """按像素程序生成的合法 PNG（8 位 RGB，无依赖）。"""
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def tiny_jpeg():
    return _MINIMAL_JPEG


def data_url(mime, payload):
    return "data:%s;base64,%s" % (mime, base64.b64encode(payload).decode("ascii"))


def sanitize_path_segment(value):
    """宿主 artifact 目录的段清洗规则（specs/session-assets-host-facts.md §7）：与 JS 的
    `value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "unknown"` 逐 UTF-16 码元等值——
    正则与 `slice` 都按码元计，增补平面字符占两个码元、各替换一次。"""
    encoded = value.encode("utf-16-be", "surrogatepass")
    units = [chr((encoded[i] << 8) | encoded[i + 1]) for i in range(0, len(encoded), 2)]
    out = "".join(u if (u.isascii() and u.isalnum()) or u in "._-" else "_" for u in units)
    return out[:120] or "unknown"


def _gif_lzw(indices):
    """GIF 图像数据的 LZW 流（最小码长 2：索引 0–3、清空码 4、结束码 5）。
    码长在「下一个要分配的码放不进当前码长」时加一位（发完当前码之后、分配新码之前），与解码端同拍。"""
    clear, end = 4, 5
    code_size, next_code = 3, 6
    table = {(i,): i for i in range(4)}
    out, acc, bits = [], 0, 0

    def emit(code):
        nonlocal acc, bits
        acc |= code << bits
        bits += code_size
        while bits >= 8:
            out.append(acc & 0xFF)
            acc >>= 8
            bits -= 8

    emit(clear)
    current = ()
    for index in indices:
        candidate = current + (index,)
        if candidate in table:
            current = candidate
            continue
        if current:
            emit(table[current])
        if next_code < 4096:
            if next_code >= (1 << code_size) and code_size < 12:
                code_size += 1          # 先发码、后加位：下一个要分配的码放不进当前码长时才加一位
            table[candidate] = next_code
            next_code += 1
        current = (index,)
    if current:
        emit(table[current])
    emit(end)
    if bits:
        out.append(acc & 0xFF)
    return bytes(out)


def tiny_gif(width, height, color=(0, 0, 0)):
    """最小合法 GIF（单帧、双色全局色表、LZW 全零索引流），内容无意义。"""
    header = b"GIF89a" + struct.pack("<HHBBB", width, height, 0x80, 0, 0) + bytes(color) + b"\xFF\xFF\xFF"
    data = _gif_lzw([0] * (width * height))
    chunks = [data[at:at + 255] for at in range(0, len(data), 255)]
    image = b"\x2C" + struct.pack("<HHHHB", 0, 0, width, height, 0) + b"\x02"
    image += b"".join(bytes((len(chunk),)) + chunk for chunk in chunks) + b"\x00"
    return header + image + b"\x3B"


def sniff_magic(payload):
    """按魔数给出 mime；认不出返回 None。"""
    if payload.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if payload.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if payload[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if payload[:4] == b"RIFF" and payload[8:12] == b"WEBP":
        return "image/webp"
    if payload.startswith(b"PK\x03\x04"):
        return "application/zip"
    if payload.startswith(b"%PDF-"):
        return "application/pdf"
    return None


def _dimensions(payload):
    """从文件头读像素尺寸：PNG 读 IHDR、JPEG 读 SOF、GIF 读逻辑屏幕描述；认不出返回 None。"""
    if payload[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", payload[16:24])
    if payload[:6] in (b"GIF87a", b"GIF89a"):
        return struct.unpack("<HH", payload[6:10])      # 逻辑屏幕描述：宽在前、高在后（小端）
    if payload[:3] == b"\xff\xd8\xff":
        i = 2
        while i + 9 <= len(payload) and payload[i] == 0xFF:
            marker = payload[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            if marker in (0xC0, 0xC1, 0xC2):      # SOF0 / SOF1 / SOF2：精度、高、宽
                height, width = struct.unpack(">HH", payload[i + 5:i + 9])
                return (width, height)
            if marker == 0xDA:
                break
            i += 2 + struct.unpack(">H", payload[i + 2:i + 4])[0]
    return None


def _image_size(payload, resized):
    """宿主 `metadata.image` 的尺寸位，取自图片自身的文件头。`resized` 为真时模拟宿主缩放后的保存副本：
    尺寸是原尺寸的一半，`originalWidth` / `originalHeight` 仍是原尺寸（真库里粘贴与上传图片两种值都有）。"""
    width, height = _dimensions(payload) or (1, 1)
    stored = (max(1, width // 2), max(1, height // 2)) if resized else (width, height)
    return {"width": stored[0], "height": stored[1], "originalWidth": width, "originalHeight": height,
            "maxDimension": 1568, "resized": resized, "transformedSizeBytes": len(payload)}


class Fixture(object):
    """一个合成 HOME：CLI 库 + artifact 根 + 少量真实文件（供文件引用类用例）。"""

    def __init__(self, root, legacy=False):
        self.legacy = bool(legacy)
        self.root = Path(root)
        self.home = self.root / "home"
        self.db_path = self.home / ".zcode" / "cli" / "db" / "db.sqlite"
        self.artifacts_dir = self.home / ".zcode" / "cli" / "artifacts"
        self.work = self.root / "work"
        self.sessions = {}
        self.files = {}      # 标签 -> 夹具根下的真实文件路径（str）
        self.uris = {}       # 标签 -> artifact URI
        self.links = {}      # 标签 -> 指向外部的符号链接条目（POSIX 且平台允许时才有）
        self.dups = {}       # 标签 -> 被「多命中」污染的 artifact 条目（硬链接可用时才有）
        self.caps = {"symlink": False, "hardlink": False}
        self._clock = 1790000000000
        self._attachments = {}
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.artifacts_dir.mkdir(parents=True, exist_ok=True)
        self.work.mkdir(parents=True, exist_ok=True)
        self._con = sqlite3.connect(str(self.db_path))
        self._con.executescript(_legacy_schema() if self.legacy else _SCHEMA)
        self._con.commit()

    # —— 基础设施 ——
    def _now(self):
        self._clock += 1000
        return self._clock

    def close(self):
        self._con.commit()
        self._con.close()

    def session(self, name, directory=ALPHA_DIR, task_type="interactive", parent=None, title=None,
                time_deleted=None, version=CLI_VERSION, time_archived=None, cli_project_id=None, id_form="sess"):
        """登记一个会话。`cli_project_id` 缺省写目录 slug；传 `""` 造一个该列为空的防御性负例。
        `id_form="session"` 写旧版 CLI 的会话 id 形态 `session_<32 位十六进制>`，`id_form="subagent"` 写子代理会话的
        `sess_subagent_agent_<uuid>`（真库里三种形态并存）。"""
        if id_form == "session":
            sid = "session_" + _uuid("session", name).replace("-", "")
        elif id_form == "sess":
            sid = "sess_" + _uuid("session", name)
        elif id_form == "subagent":
            # 宿主给子代理会话生成的 id 是 createSessionId("subagent_" + agentId)，内置 agent 的 id 就是 "agent"
            sid = "sess_subagent_agent_" + _uuid("session", name)
        else:
            raise ValueError("unknown id_form: %r" % (id_form,))
        now = self._now()
        # project_id 是宿主写入的目录 slug（只随目录变），不是产品项目归属——数据层不得消费它（见模块说明）。
        project_id = "prj_" + _uuid("cli-project-slug", directory) if cli_project_id is None else cli_project_id
        self._con.execute(
            "insert into session (id, project_id, parent_id, slug, directory, title, version, time_created,"
            " time_updated, task_type, time_deleted, time_archived) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (sid, project_id, parent, "slug-" + name, directory,
             title if title is not None else "Synthetic " + name, version, now, now, task_type, time_deleted, time_archived))
        self.sessions[name] = sid
        return sid

    def message(self, session_name, parts, fork_origin=None):
        """写一条用户提示消息（text part + 调用方给的 file part）。返回 message id。"""
        sid = self.sessions[session_name]
        mid = "msg_" + _uuid("message", session_name, self._now())
        now = self._clock
        metadata = {"inputIntent": {"inputOrigin": "desktop", "sourceCommandId": _uuid("command", mid)}}
        if fork_origin:
            metadata["forkOrigin"] = dict(fork_origin)
        data = {"role": "user", "time": {"created": now}, "agent": "build",
                "semantics": {"origin": "real_user", "kind": "user_prompt", "uiVisibility": "visible"},
                "metadata": metadata, "tools": {}, "model": {}, "modelSelection": {}}
        self._con.execute("insert into message (id, session_id, time_created, time_updated, data) values (?, ?, ?, ?, ?)",
                          (mid, sid, now, now, json.dumps(data, ensure_ascii=False)))
        rows = [("text", {"type": "text", "text": "synthetic prompt"})] + list(parts)
        for i, (_kind, body) in enumerate(rows):
            self._con.execute(
                "insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)"
                " values (?, ?, ?, ?, ?, ?, ?)",
                ("part_" + _uuid("part", mid, i), mid, sid, now, now, json.dumps(body, ensure_ascii=False), i))
        return mid

    def purge(self, session_name):
        """清理进行中：写 session_purge(state='deleting') 并删掉会话行。关闭外键级联，让 message / part 行
        留成孤儿——数据层不得把清理中的会话或孤儿 part 当成可用资源。"""
        sid = self.sessions[session_name]
        directory = self._con.execute("select directory from session where id = ?", (sid,)).fetchone()[0]
        self._con.execute(
            "insert into session_purge (session_id, root_id, operation_id, retained_artifacts, workspace_path,"
            " workspace_identity, state) values (?, ?, ?, '[]', ?, null, 'deleting')",
            (sid, sid, _uuid("purge-op", session_name), directory))
        self._con.execute("pragma foreign_keys = off")
        self._con.execute("delete from session where id = ?", (sid,))
        self._con.execute("pragma foreign_keys = on")
        return sid

    def raw_message(self, session_name, role, raw_part_json):
        """任意角色的消息 + 原样写入的 part.data（畸形 JSON 等负例用）。"""
        sid = self.sessions[session_name]
        mid = "msg_" + _uuid("raw-message", session_name, self._now())
        now = self._now()
        self._con.execute("insert into message (id, session_id, time_created, time_updated, data) values (?, ?, ?, ?, ?)",
                          (mid, sid, now, now, json.dumps({"role": role, "time": {"created": now}})))
        self._con.execute(
            "insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)"
            " values (?, ?, ?, ?, ?, ?, 0)",
            ("part_" + _uuid("raw-part", mid), mid, sid, now, now, raw_part_json))
        return mid

    def artifact(self, session_name, label, tool_call_id, payload, declared_mime=None, write=True, container=True):
        """落一个 artifact 文件并返回 URI。

        `container=True` 写 data-URL 文本容器（用户附件的真实形态，声明类型以 `declared_mime` 写进 data URL）；
        `container=False` 直接写原始字节（工具结果文件的形态）。`write=False` 只返回 URI、不落文件（缺失用例）。
        """
        sid = self.sessions[session_name]
        artifact_id = "tool-result-" + _uuid("artifact", session_name, label)
        segment = sanitize_path_segment(sid)
        directory = self.artifacts_dir / segment
        name = "%s-%s.txt" % (sanitize_path_segment(tool_call_id), artifact_id)
        if write:
            directory.mkdir(parents=True, exist_ok=True)
            body = data_url(declared_mime or sniff_magic(payload) or "application/octet-stream", payload) if container else payload
            (directory / name).write_bytes(body.encode("ascii") if isinstance(body, str) else body)
        uri = "zcode-artifact://%s/%s" % (sid, artifact_id)
        self.uris[label] = uri
        return uri

    def artifact_path(self, session_name, label):
        sid = self.sessions[session_name]
        artifact_id = "tool-result-" + _uuid("artifact", session_name, label)
        directory = self.artifacts_dir / sanitize_path_segment(sid)
        if not directory.is_dir():
            return None
        return next((p for p in sorted(directory.iterdir()) if artifact_id in p.name), None)

    def real_file(self, label, rel, payload):
        """在夹具根下落一个真实文件（文件引用类用例），返回绝对路径。"""
        path = self.work / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload if isinstance(payload, bytes) else payload.encode("utf-8"))
        self.files[label] = str(path)
        return str(path)

    # —— 七类 FilePart 签名 ——
    def paste_image(self, session_name, label, image=None, declared_mime=None, resized=False):
        """签名 1：artifact 图片，无 filename / source（粘贴）。`resized=True` 模拟被宿主缩放后保存。
        返回 (message_id, uri)。"""
        payload = image if image is not None else tiny_png()
        mime = declared_mime or "image/png"
        uri = self.artifact(session_name, label, "prompt-" + _uuid("prompt", session_name, label), payload, mime)
        mid = self.message(session_name, [("file", {
            "type": "file", "mime": mime, "url": uri,
            "metadata": {"image": _image_size(payload, resized=resized),
                         "recoverability": "provider_ready", "sizeBytes": len(payload),
                         "storageKind": "artifact", "artifactUri": uri}})])
        return mid, uri

    def upload(self, session_name, label, filename, payload, source_path=None, mime=None, content_hash=None):
        """签名 2：artifact 附件，带 filename / source / sha256（文件选择上传）。返回 (message_id, uri)。"""
        digest = content_hash or ("sha256:" + hashlib.sha256(payload).hexdigest())
        declared = mime or sniff_magic(payload) or "text/plain"
        uri = self.artifact(session_name, label, "attachment-%d" % (self._attachments.get(session_name, 0) + 1), payload, declared)
        self._attachments[session_name] = self._attachments.get(session_name, 0) + 1
        src = source_path or (ALPHA_DIR + "/" + filename)
        metadata = {"originalUrl": src, "recoverability": "provider_ready", "sha256": digest,
                    "sizeBytes": len(payload), "storageKind": "artifact", "artifactUri": uri}
        if sniff_magic(payload) in ("image/png", "image/jpeg", "image/gif", "image/webp"):
            # 真库里的图片上传带尺寸位；解码不出尺寸时按 1x1 记（夹具图片都极小，未触发宿主缩放）
            metadata["image"] = _image_size(payload, resized=False)
        mid = self.message(session_name, [("file", {
            "type": "file", "mime": declared, "filename": filename, "url": uri,
            "source": {"type": "file", "path": src, "text": {"value": "@" + filename, "start": 0, "end": len(filename) + 1}},
            "metadata": metadata})])
        return mid, uri

    def mention(self, session_name, path, text, start_line=1, total_lines=None, truncated=False, relative=False):
        """签名 3 / 5：提示词里的文件引用（inline + `source`，预览文本在内）。`relative=True` 是签名 6：
        小文本全文内嵌（`resolvedInlineTextAttachment`，没有 `source`）。返回 (message_id, url)。"""
        url = path
        metadata = {"originalUrl": path, "sizeBytes": len(text.encode("utf-8")), "storageKind": "inline"}
        if relative:
            # `url` 是宿主的占位符 `attachment.path`：用户给的是相对路径时它就是相对路径
            metadata["recoverability"] = "provider_ready"
            metadata["preview"] = {"text": text, "truncated": truncated, "originalBytes": len(text.encode("utf-8"))}
            body = {"type": "file", "mime": "text/plain", "filename": os.path.basename(path), "url": url, "metadata": metadata}
        else:
            metadata["preview"] = {"text": text, "truncated": truncated, "originalBytes": len(text.encode("utf-8")),
                                   "startLine": start_line, "totalLines": total_lines or text.count("\n") + 1}
            metadata["recoverability"] = "preview_only" if truncated else "provider_ready"
            if truncated:
                metadata["preview"]["truncatedByTokenCap"] = True
                metadata["preview"]["partialViewNotice"] = "File content was truncated."
            body = {"type": "file", "mime": "text/plain", "filename": os.path.basename(path), "url": url,
                    "source": {"type": "file", "path": path, "text": {"value": "@" + os.path.basename(path), "start": 0,
                                                                       "end": len(os.path.basename(path)) + 1}},
                    "metadata": metadata}
        return self.message(session_name, [("file", body)]), url

    def inline_data_attachment(self, session_name, filename, payload, mime):
        """内嵌附件（无 artifact 存储）：`storageKind:"inline"` 且 `url` 就是 data URL，没有 artifactUri。返回 (message_id, url)。"""
        url = data_url(mime, payload)
        mid = self.message(session_name, [("file", {
            "type": "file", "mime": mime, "filename": filename, "url": url,
            "metadata": {"recoverability": "provider_ready", "sizeBytes": len(payload), "storageKind": "inline"}})])
        return mid, url

    def inline_text_attachment(self, session_name, path, text):
        """小文本附件（全文内嵌、没有 `source`）：`resolvedInlineTextAttachment` 的形态。返回 (message_id, url)。"""
        size = len(text.encode("utf-8"))
        mid = self.message(session_name, [("file", {
            "type": "file", "mime": "text/plain", "filename": os.path.basename(path), "url": path,
            "metadata": {"originalUrl": path, "sizeBytes": size, "storageKind": "inline",
                         "recoverability": "provider_ready",
                         "preview": {"text": text, "truncated": False, "originalBytes": size}}})])
        return mid, path

    def local_ref(self, session_name, path, size_bytes, mime="application/zip"):
        """签名 4：local_ref（仅元数据）。返回 (message_id, url)。"""
        body = {"type": "file", "mime": mime, "filename": os.path.basename(path), "url": path,
                "source": {"type": "file", "path": path, "text": {"value": "@" + os.path.basename(path), "start": 0,
                                                                   "end": len(os.path.basename(path)) + 1}},
                "metadata": {"originalUrl": path, "recoverability": "metadata_only",
                             "sizeBytes": size_bytes, "storageKind": "local_ref"}}
        return self.message(session_name, [("file", body)]), path

    def tool_image_with_source(self, session_name, label, filename, payload, mime="image/png"):
        """签名 7：artifact 图片 + source + sha256，`metadata.image` **没有宽高**（真库样本如此）——
        数据层不得据此取尺寸，尺寸只能从解码后的图片得。返回 (message_id, uri)。"""
        uri = self.artifact(session_name, label, "attachment-" + _uuid("tool-image", label), payload, mime)
        src = "%s/%s" % (ALPHA_DIR, filename)
        body = {"type": "file", "mime": mime, "filename": filename, "url": uri,
                "source": {"type": "file", "path": src, "text": {"value": "@" + filename, "start": 0, "end": len(filename) + 1}},
                "metadata": {"image": {"maxDimension": 1568, "resized": False, "transformedSizeBytes": len(payload)},
                             "originalUrl": src, "recoverability": "provider_ready",
                             "sha256": "sha256:" + hashlib.sha256(payload).hexdigest(),
                             "sizeBytes": len(payload), "storageKind": "artifact", "artifactUri": uri}}
        return self.message(session_name, [("file", body)]), uri

    # —— 负例 ——
    def broken_artifact(self, session_name, label, image=None):
        """声明 image/png 但容器里是别的字节（类型与魔数不符）。"""
        return self.paste_image(session_name, label, image=image if image is not None else b"not an image at all",
                                declared_mime="image/png")

    def missing_artifact(self, session_name, label):
        """URI 指向不存在的 artifact。"""
        uri = self.artifact(session_name, label, "prompt-" + _uuid("prompt", session_name, label), b"", write=False)
        mid = self.message(session_name, [("file", {
            "type": "file", "mime": "image/png", "url": uri,
            "metadata": {"recoverability": "provider_ready", "sizeBytes": 0, "storageKind": "artifact", "artifactUri": uri}})])
        return mid, uri

    def symlink_artifact(self, session_name, label, target):
        """artifact 条目是指向外部的符号链接（解析必须拒绝）。平台不允许建链接时返回 None、不登记，
        `fx.caps["symlink"]` 保持 False——测试据此跳过。"""
        call_id = "prompt-" + _uuid("prompt", session_name, label)
        uri = self.artifact(session_name, label, call_id, b"", write=False)
        sid = self.sessions[session_name]
        directory = self.artifacts_dir / sanitize_path_segment(sid)
        directory.mkdir(parents=True, exist_ok=True)
        link = directory / ("%s-%s.txt" % (sanitize_path_segment(call_id), uri.rsplit("/", 1)[1]))
        try:
            os.symlink(target, str(link))
        except (AttributeError, OSError, NotImplementedError, ValueError):
            self.uris.pop(label, None)
            return None
        self.caps["symlink"] = True
        self.links[label] = str(link)
        return uri

    def duplicate_artifact_entry(self, session_name, label, payload=b"x"):
        """同一个 artifact id 在目录里有两个条目（解析必须拒绝多命中）。文件系统不支持硬链接时返回 None、不登记。"""
        call_id = "prompt-" + _uuid("prompt", session_name, label)
        uri = self.artifact(session_name, label, call_id, payload)
        path = self.artifact_path(session_name, label)
        if path is None:
            return None
        try:
            os.link(str(path), str(path.with_name("call_x-" + path.name)))
        except (AttributeError, OSError):
            self.uris.pop(label, None)
            return None
        self.caps["hardlink"] = True
        self.dups[label] = str(path)
        return uri


def build_default(root, legacy=False):
    """默认场景：覆盖七类签名、内嵌附件与主要负例。`legacy=True` 用旧代际 schema 建库。
    返回 Fixture（调用方负责 `close()`）。"""
    fx = Fixture(root, legacy=legacy)
    # alpha 项目：主会话、fork（继承）、子代理
    fx.session("alpha-main")
    fx.paste_image("alpha-main", "paste-a", tiny_png(8, 6))
    fx.paste_image("alpha-main", "paste-b", tiny_png(8, 6))
    fx.paste_image("alpha-main", "paste-resized", tiny_png(8, 6), resized=True)   # 被宿主缩放过的保存副本
    fx.upload("alpha-main", "upload-report", "report.md", b"# synthetic report\n", mime="text/markdown")
    shared = tiny_png(5, 5, (200, 10, 10))
    fx.upload("alpha-main", "upload-shared", "shared.png", shared, mime="image/png")
    fx.upload("alpha-main", "upload-same-name-1", "notes.txt", b"first version\n", mime="text/plain")
    fx.upload("alpha-main", "upload-same-name-2", "notes.txt", b"second version with other bytes\n", mime="text/plain")
    fx.mention("alpha-main", fx.real_file("alpha-notes", "alpha/notes.txt", "line one\nline two\n"), "line one\nline two\n", total_lines=2)
    fx.mention("alpha-main", fx.real_file("alpha-big", "alpha/big.py", "x = 1\n" * 50), "x = 1\n" * 10, total_lines=50, truncated=True)
    fx.local_ref("alpha-main", fx.real_file("alpha-archive", "alpha/archive.zip", b"PK\x03\x04synthetic"), 18)
    fx.mention("alpha-main", "docs/readme.md", "# synthetic readme\n", relative=True)   # 签名 6：全文内嵌，url 是相对路径
    fx.tool_image_with_source("alpha-main", "diagram", "diagram.png", tiny_png(4, 4))
    fx.session("alpha-fork", task_type="fork", parent=fx.sessions["alpha-main"])
    parent_msg = fx._con.execute("select id from message where session_id = ? order by sequence limit 1",
                                 (fx.sessions["alpha-main"],)).fetchone()[0]
    uri = fx.uris["paste-a"]
    fx.message("alpha-fork", [("file", {
        "type": "file", "mime": "image/png", "url": uri,
        "metadata": {"recoverability": "provider_ready", "sizeBytes": 90, "storageKind": "artifact", "artifactUri": uri}})],
        fork_origin={"messageId": parent_msg, "sessionId": fx.sessions["alpha-main"]})
    fx.session("alpha-child", task_type="subagent_child", parent=fx.sessions["alpha-main"], id_form="subagent")
    fx.upload("alpha-child", "child-upload", "child.png", tiny_jpeg(), mime="image/jpeg")
    fx.session("alpha-no-usage")                      # 没有任何 part，也没有用量行
    fx.session("alpha-legacy", version="0.14.8")      # 旧版写入
    fx.paste_image("alpha-legacy", "legacy-paste", tiny_jpeg(), declared_mime="image/jpeg")
    # 应当被排除的会话：已删除、清理中
    fx.session("alpha-deleted", time_deleted=1790000500000)
    fx.paste_image("alpha-deleted", "deleted-paste")
    fx.session("alpha-purging")
    fx.paste_image("alpha-purging", "purging-paste")
    fx.purge("alpha-purging")
    fx.session("alpha-broken")
    fx.broken_artifact("alpha-broken", "broken")
    fx.missing_artifact("alpha-broken", "gone")
    fx.message("alpha-broken", [("file", {"type": "file", "mime": "image/png", "url": "file:///etc/passwd"})])
    fx.raw_message("alpha-broken", "user", "{not json")
    # 内嵌附件的两种生产者分支
    fx.inline_data_attachment("alpha-main", "pasted-note.txt", b"inline data url attachment\n", "text/plain")
    fx.inline_text_attachment("alpha-main", ALPHA_DIR + "/small.txt", "small text attachment\n")
    # 旧版 CLI 的会话 id 形态：资源照常挂在它名下，数据层不得因为 id 前缀不同而漏掉它
    fx.session("alpha-legacy-id", id_form="session")
    fx.upload("alpha-legacy-id", "legacy-id-upload", "legacy.png", tiny_png(3, 2), mime="image/png")
    # 第三种图片文件头：GIF（逻辑屏幕描述的宽高次序与 PNG / JPEG 不同，最容易读反）
    fx.session("alpha-formats")
    fx.paste_image("alpha-formats", "gif-paste", tiny_gif(3, 7), declared_mime="image/gif")
    # 其它会话类型：工作流父会话、侧边对话（都以 parent_id 挂在主会话上）
    fx.session("alpha-workflow", task_type="workflow_parent")
    fx.upload("alpha-workflow", "workflow-upload", "workflow.png", tiny_png(3, 3), mime="image/png")
    fx.session("alpha-sidechat", task_type="selection_side_chat", parent=fx.sessions["alpha-main"])
    # 防御性负例：CLI 库的 project_id 为空。数据层不消费这一列，空值不得让范围失败或被当成「未归属」而剔除。
    fx.session("alpha-empty-project-id", cli_project_id="")
    fx.upload("alpha-empty-project-id", "empty-project-id-upload", "unassigned.png", tiny_png(2, 2), mime="image/png")
    # 解析必须拒绝的两种条目形态（平台不支持时缺席，见 fx.caps）
    fx.session("alpha-links")
    link = fx.symlink_artifact("alpha-links", "link-out", str(fx.home / "outside.txt"))
    if link:
        fx.home.joinpath("outside.txt").write_bytes(b"outside the artifact store")
        fx.message("alpha-links", [("file", {
            "type": "file", "mime": "image/png", "url": link,
            "metadata": {"recoverability": "provider_ready", "sizeBytes": 28, "storageKind": "artifact", "artifactUri": link}})])
    dup = fx.duplicate_artifact_entry("alpha-links", "dup-entry", tiny_png(2, 2))
    if dup:
        fx.message("alpha-links", [("file", {
            "type": "file", "mime": "image/png", "url": dup,
            "metadata": {"recoverability": "provider_ready", "sizeBytes": 70, "storageKind": "artifact", "artifactUri": dup}})])
    # 另一个目录：范围隔离用
    fx.session("beta-main", directory=BETA_DIR)
    fx.upload("beta-main", "beta-upload", "shared.png", shared, mime="image/png")
    fx.session("beta-same-name", directory=BETA_DIR, title="Synthetic alpha-main")
    fx.paste_image("beta-same-name", "beta-paste")
    fx._con.commit()
    return fx


def build_legacy_schema(root):
    """与 `build_default` 同一场景，但库按旧代际 schema 建（缺 `_LEGACY_ABSENT_COLUMNS`）。"""
    return build_default(root, legacy=True)


def tear_down(fx):
    """关闭连接并删除夹具根下的合成 HOME（不动 root 之外的任何路径）。"""
    fx.close()
    shutil.rmtree(str(fx.root), ignore_errors=True)
