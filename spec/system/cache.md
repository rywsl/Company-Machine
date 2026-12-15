# Registry 工位的结果缓存

## 1. 目的与范围

仅 `transform` 和 `converter` 工位可复用已封存的结果。Source 需要重新采集，Sink 使用独立的回执机制保证幂等。

## 2. 依赖

- 实现：`backend/src/legacy/cache.ts#JobCache`
- 实现：`backend/src/legacy/cache.ts#KeyMaterial`
- 实现：`backend/src/legacy/async-cache.ts#AsyncJobCache`

## 3. 接口

`material` 生成可解释的键材料，`key` 取得键，`bind` 绑定 Job，`lookup` 返回可用 Job 或 `null`。`explain` 与 `list` 用于审计，`invalidate(scope, value, {reason, by})` 记录失效边界。

## 4. 数据格式

版本 1 的材料包括 Station、Machine、OperatorRuntime 和 Policy 的引用及规格摘要，另含镜像、配方、模型、按端口分组的 Bean ID、有效参数与 `variant`。端口名排序，单值转为单元素数组，列表不重排。epoch 和纯描述性元数据不单独进入键。

## 5. 行为

- 每个 Job 只能绑定一次。按绑定序号升序查找 `SEALED` 作业，选择第一个仍可复用的结果。
- `key、job、station、bean` 四种失效范围只覆盖失效时 `max_seq` 以内的绑定。Bean 失效同时检查输入和输出。
- 输出必须存在、已封存且未过期。支持隔离记录的仓库还会跳过被隔离的输出。无可用候选时回到正常执行流程。

## 6. 错误

不可缓存角色或无键的作业触发 `CACHE_NOT_CACHEABLE`，重复绑定触发 `CACHE_BIND_CONFLICT`，非法失效请求触发 `CACHE_INVALIDATION_INVALID`。

## 7. 验收测试

- 验收：`backend/tests/legacy-cache.test.ts#uses result-affecting inputs without depending on epoch or descriptive metadata`
- 验收：`backend/tests/legacy-cache.test.ts#selects the oldest usable hit and applies invalidations only to existing bindings`
- 验收：`backend/tests/legacy-async-cache.test.ts#Promise-only async cache binds, looks up and invalidates sealed jobs`

验证描述变更不扰动键，执行条件改变会影响键，失效不会阻断之后的新绑定，同步与异步仓库均能命中并失效。

## 8. 错误示范与正确示范

- 错误示范：把 `[b,a]` 排成 `[a,b]` 后计算列表输入键，可能复用顺序不符的结果。
- 正确示范：保留原始列表顺序。若某个 Bean 已证实有误，按 `bean` 范围记录原因和操作者，使引用它的旧绑定失效。

## 9. 风险与注意事项

缓存命中只说明已有结果符合复用条件，不能认定这次运行实际启动了工位。审计应保留被复用的 Job 标识。
