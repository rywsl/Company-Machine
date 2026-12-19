# Factory 命令发现与分派

## 1. 目的与范围

仓库根使用 `bun run factory` 调用 Bun CLI。根帮助与分组帮助共同列出对外命令。操作示例见[命令速查](../../docs/zh-CN/cli.md)，规则语言命令见[MRL](../mrl/typescript-runtime.md)。

## 2. 依赖

- 实现：`backend/src/cli.ts#factoryCommands`
- 实现：`backend/src/cli.ts#usage`
- 实现：`backend/src/cli.ts#main`
- 实现：`backend/src/cli-messages.ts#cliLocale`
- 实现：`backend/src/cli-messages.ts#cliText`
- 实现：`backend/src/station-cli.ts#stationUsage`
- 实现：`backend/mrl/cli.ts#mrlHelp`
- 实现：`tools/start.ts#prepareFactory`
- 实现：`backend/src/station-cli.ts#stationCommands`
- 实现：`backend/src/archive-cli.ts#archiveCommands`

## 3. 接口

`bun run factory --help` 查看全部命令。命令组后跟 `--help` 可独立查看用法，包括 `web`、`serve`、`platform` 和 `maintenance`。`management discover` 枚举管理能力，`management help OP` 查询单项操作。

## 4. 数据格式

参数按 argv 传递，帮助中的大写单词代表待替换值。`project fetch` 使用 `sha256:` 加 64 位小写十六进制的摘要。`runtime doctor --image` 要求包含仓库名和 SHA-256 摘要。Registry 检查支持 `--json`、`--strict`，叠加同一开关会报错。

## 5. 行为

在执行 `factory management help` 时显式设置 `MAO_LOCALE` 可选择 JSON 内描述和示例文本的语言。未指定该变量时沿用提示词语言。操作名、参数名和其他供脚本使用的协议字段不翻译。

`bun start` 直接使用已构建的 Web 应用。缺少 `frontend/dist/index.html` 时只安装 `@mao/web` 工作区依赖并构建。浏览器驱动由[浏览器宿主](browser-machines.md)按需准备。

启动器、Factory 和 MRL 的帮助与常见参数错误按进程环境选择语言，依次使用 `MAO_LOCALE`、`LC_ALL`、`LC_MESSAGES`、`LANG` 的第一个非空值。支持简体中文、英语、日语、韩语、法语、德语、西班牙语、巴西葡萄牙语和俄语，可使用语言短码、地区标签或 POSIX 名称。缺失、`C` 或不支持的值回退到英语。选择语言不打开工厂，不读取或修改界面和提示词设置。命令名、选项、参数值、JSON 结果、底层诊断及退出码保持原约定。

帮助在打开工厂、连接数据库或启动服务之前返回。业务查询和命令通常通过进程内服务访问本地工厂，派发依赖常驻服务。生产远程状态的常规控制使用异步服务。`business graph` 在未指定文件时查询，提供文件时按图更新。业务产品和转换由 Machine 工具生成，`foreman conversion ls` 读取既有转换请求。

`platform backup`、Registry 的 `backup`、业务包 `business export` 与 `archive` 处理的对象和恢复条件不同，见[备份](backup.md)。

## 6. 错误

参数或未知命令返回 2 并输出用法。Registry 检查未通过返回 1。运行时诊断不可用返回 4。业务拒绝、部分成功和服务状态等其他退出含义以对应操作约定为准。

## 7. 验收测试

- 验收：`backend/tests/bun-runtime.test.ts#Bun runtime starts with prebuilt or missing Web assets without installing the browser driver`
- 验收：`backend/tests/cli.test.ts#startup and CLI messages follow the process locale without changing commands or JSON`

- 验收：`backend/tests/cli.test.ts#all factory help scopes share active commands and never start services`
- 验收：`backend/tests/cli.test.ts#Machine-only production stays rejected while Foreman can list conversions`
- 验收：`backend/tests/cli.test.ts#checks Registry references without creating factory storage`
- 验收：`backend/tests/cli.test.ts#factory web keeps serving the Web App and its JavaScript after launch`

## 8. 错误示范与正确示范

错误示范是靠命令名推断能写入产物。正确做法是运行 `bun run factory business --help` 核对当前支持的操作，通过已授权 Machine 完成生产。

## 9. 风险与注意事项

分组帮助验证入口，不能证明依赖、凭据和业务授权已配置。修改命令时须同时更新分派、命令定义、示例与实际执行测试。
