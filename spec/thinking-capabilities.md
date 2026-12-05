# Harness 效果

核对日期为 2026-12-05。逐型号的机器可读映射在 `backend/src/thinking-capabilities.ts`。空选项表示使用模型默认。运行时公布的档位还需按端点实际能力过滤，同一语义的兼容别名不重复显示。

| 接入端点 | 已核对的模型与原生能力 | 来源 |
| --- | --- | --- |
| OpenAI / Codex | GPT-6.2 Astra、Sol 和 GPT-6.1 Terra、Sol 支持 low 到 ultra；GPT-6 Luna 最高 max。原厂 GPT-5.5 API 支持 none 到 xhigh。 | 本机 Codex models_cache.json；[GPT-5.5](https://developers.openai.com/api/docs/models/gpt-5.5) |
| Anthropic / Claude Code | Opus、Sonnet 4.6 提供 low、medium、high、max。Opus 4.7、4.8、5、5.5 及表列新型号另有 xhigh。 | [Claude Code](https://code.claude.com/docs/en/model-config#adjust-effort-level) |
| DeepSeek | Flash、V4 Pro 提供关闭、low、high、max。 | [DeepSeek](https://api-docs.deepseek.com/guides/thinking_mode) |
| Moonshot | K3、K3.1 Pro 始终思考，可选 low、high、max。 | [Kimi](https://platform.moonshot.ai/docs/guide/use-kimi-k2-thinking-model) |
| Google | Gemini 4 Neon、Hydrogen 有 xhigh；Carbon、Argon 和 3.8 Flash 最高 high。部分 Flash 型号另有 minimal。 | [Gemini](https://ai.google.dev/gemini-api/docs/thinking) |
| Z.AI | GLM-5.4、5.3、5.3 Flash 始终思考，可选 low、high、max。5.2 支持跳过、high、max。 | [Z.AI](https://docs.z.ai/api-reference/llm/chat-completion) |
| 阿里云百炼 | Qwen 3.8 Omni Flash 提供关闭、low、medium、xhigh。Qwen4 Max、3.8 Max、3.8 Flash 已确认支持开关。百炼 MiniMax M4、M3.1 Flash 提供 low、medium、high、xhigh、max。 | [百炼](https://help.aliyun.com/zh/model-studio/deep-thinking) · [Omni](https://help.aliyun.com/zh/model-studio/qwen-omni) |

Codex CLI 写入 model_reasoning_effort，Claude CLI 使用 --effort。ACP 使用已选型号的配置项或型号目录中的强度后缀。自定义端点及跨厂商 Harness 组合优先读取实际会话元数据。

新增版本型号在对应厂商端点与 Harness 下沿用家族代表型号的档位。例如 Codex 的 gpt-6.3-xxx 以 gpt-6.2-sol 为基准，Luna 变体沿用 Luna 档位。具体型号目录和 ACP 实际声明优先，包括空选项。自定义端点按运行时声明配置。
