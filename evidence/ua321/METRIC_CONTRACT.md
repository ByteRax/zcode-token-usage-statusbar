# 全链路统计契约（v321 终态，spec §11.7 的展开）

## 可加指标（Σ，作用域=统一行集）
total=computed_total_tokens（权威）；input/output/reasoning/cache_read/cache_write/tool_call_count/retry_count（model_usage 列，主+子同源）；工具错误=tool_usage status='error' 行数（与主侧 tools.errors 同源）；预估费用=价表现价，分区分别计价 8 位舍入，缺价整块缺键。

## 非可加指标（Σ分子÷Σ分母，绝不平均均值、绝不把缺样本当 0）
速度=Σ有效输出÷Σ有效生成窗；耗时=Σ有效耗时÷有效样本；首字同理；缓存命中=Σcache_read÷Σinput。
ua 统一范围时：统计卡 combined、详情 overview/models/percentiles、图表桶级全部使用**统一 scope 行集**（无 main_turn 过滤）；legacy（无 ua）维持旧口径逐字节不变。

## 轮数
主轮数=基座权威值；子代理内部轮数不并入 combined（combined 无 turns 键）；详情 turns 视图为子会话自身轮（独立语义）。

## coverage（v321/F13）
仅 turn 统一范围有值：分母=本轮归属域（确认子 token + 本轮冲突未确认候选 token）；分母 0 → 省键；查询失败 → null。异轮已确认子不计入分母。

## 归属状态信号（v321/F06）
meta.uaScope ∈ unified / no-children / children-unconfirmed / no-part-evidence（旧 Python 缺信号=真 legacy）。scope 行与导出 attribution 按信号分流；仅真 legacy 提示重启。

## 游标（v321/F05）
指纹=原字段+uaDigest（确认子集合 sha1 前 12 位）；分页/续页期间集合增减 → cursor_stale 回首页。
