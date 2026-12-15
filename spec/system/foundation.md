# Registry 内核的序列化、时间与标识

## 1. 目的与范围

定义 Bun 内核生成内容摘要、记录事件时间和分配对象 ID 的公共约定。上层的 Bean、快照和缓存使用相同的规范字节，具体参与摘要的字段由各模块决定。

## 2. 依赖

- 实现：`backend/src/legacy/foundation.ts#canonicalJson`
- 实现：`backend/src/legacy/foundation.ts#digestFile`
- 实现：`backend/src/legacy/foundation.ts#parseDuration`
- 实现：`backend/src/legacy/foundation.ts#FakeClock`
- 实现：`backend/src/legacy/foundation.ts#RandomIds`

## 3. 接口

`canonicalJson(value)` 返回紧凑 JSON，`canonicalBytes` 将其编码成 UTF-8。`digestBytes` 计算给定字节的摘要，`digestFile` 在 Bun 下分块读取文件。`Clock` 提供 `now()`、`monotonic()` 和 `sleep(seconds)`，`IdSource.new(prefix)` 返回字符串。

## 4. 数据格式

- 摘要是 `sha256:` 加 64 位小写十六进制数。时间戳用 `utcIso` 输出带毫秒和 `Z` 的 UTC 时间。
- 时长由非负整数和 `ms/s/m/h/d` 之一组成，解析结果单位为秒。ID 前缀为 1 到 8 个小写英文字母，随机 ID 以连字符连接前缀和 8 字节随机数的十六进制表示。

## 5. 行为

规范化递归处理普通对象和数组。先按键名排序重建对象，再用 `JSON.stringify` 序列化，整数索引键遵循运行时的枚举顺序。数组顺序保留，负零归零。文件摘要直接覆盖原始字节。

业务时间戳读取墙钟，经过时长读取单调时钟。测试可注入 `FakeClock` 和 `CounterIds`，前者在休眠时直接推进时间，后者为每个前缀独立计数。

## 6. 错误

循环引用、稀疏数组、非有限数或不支持的值触发 `JSON_INVALID` 并提供路径。时长格式不合法触发 `DURATION_INVALID`。假时钟拒绝倒退和越出日期范围的推进。

## 7. 验收测试

- 验收：`backend/tests/legacy-core.test.ts#serializes sorted compact UTF-8 JSON and hashes the known empty payload`
- 验收：`backend/tests/legacy-core.test.ts#rejects unsupported canonical JSON values without changing valid encodings`
- 验收：`backend/tests/legacy-core.test.ts#checks duration parsing, UTC formatting, fake time and independent counters`
- 验收：`backend/tests/legacy-core.test.ts#generates unique IDs in the Bun format and validates prefixes`

校验规范字节与已知摘要，覆盖无效值、秒与毫秒换算、前缀约束及独立计数。

## 8. 错误示范与正确示范

- 错误示范：传入 `parseDuration("0.5s")` 或将 `NaN` 放入缓存键。
- 正确示范：`parseDuration("500ms")` 返回 `0.5`，`canonicalJson({b: -0, a: 1})` 返回 `{"a":1,"b":0}`。

## 9. 风险与注意事项

修改规范编码会同时影响持久化的多类身份。变更前必须用固定字节样本验证可重复性。测试计数器可预测，不能用来生成鉴权令牌。
