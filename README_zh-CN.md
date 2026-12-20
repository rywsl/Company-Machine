[English](README.md) · **简体中文** · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

把项目变成可以重复运行的业务流程。你向**厂长**说明目标，核对计划，再运行生产单元。**Operator** 调用 **Machine** 处理输入。交付前可以检查文件、追溯来源、确认送达结果，再决定是否启动下游。

## 打开本地工厂

在仓库根目录操作。[项目清单](package.json)指定 Bun 1.5.0。

```bash
bun start
```

保持服务运行，打开 [Web 工厂](http://127.0.0.1:3000/)。本地数据默认保存在 `.factory`。新工厂默认在本机运行。启动时初始化本地存储。首次使用内置浏览器时，MAO 会按需安装驱动。任务具有当前系统账号的权限，请只运行可信项目。选择 Harness 后可使用本机登录或配置 API Key。如需容器，在「设置 → 运行环境」选择 Podman 或 Kiri。使用模型可能产生费用。

点击 **MAO → 设置 → 界面语言**，可在九种语言间切换。例如，选择 **English** 后，界面会立即切换为英文。若要让厂长和 Operator 的后续轮次也使用英文，再选 **Prompt language → English**。

1. 按[首次运行](docs/zh-CN/getting-started.md)从空工厂开始，也可[导入编排归档](docs/zh-CN/business-archives.md)。
2. 了解[业务流程](docs/zh-CN/concepts.md)，按[运行与维护](docs/zh-CN/runtime.md)配置凭据、网络和恢复方式。
3. 查阅[命令行](docs/zh-CN/cli.md)并[验证改动](docs/zh-CN/development.md)。

[全部指南](docs/zh-CN/README.md) · [架构](docs/architecture.md) · [部署](deploy/README.md) · [规格](spec/README.md)

[AGPL-3.0-only](LICENSE) · [授权与专利](docs/legal/README.md) · [公开技术记录](docs/inventions/README.md) · [参与贡献](docs/CONTRIBUTING.md)
