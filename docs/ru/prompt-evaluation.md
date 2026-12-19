[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · [日本語](../ja/prompt-evaluation.md) · [한국어](../ko/prompt-evaluation.md) · [Français](../fr/prompt-evaluation.md) · [Deutsch](../de/prompt-evaluation.md) · [Español](../es/prompt-evaluation.md) · [Português (BR)](../pt-BR/prompt-evaluation.md) · **Русский**

# Оценка инструкций

## Автономная проверка

Выполните команды в корне проекта. Учётные данные не требуются, запросы к моделям не отправляются.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

Сравните входные данные на девяти языках, переменные, роли, разрешённые операции и условия остановки. Для проверки только русского языка замените `--all-locales` на `--locale ru-RU`. Язык инструкций независим от интерфейса и применяется к следующим ходам.

Для всех шаблонов, включая инструкции ролей, навыки и технические контракты, нужны тексты на девяти языках с одинаковыми переменными и ссылками. При отсутствии перевода проверка завершается ошибкой. Если в сценарии нет примера на выбранном языке, система проверяет инструкции на этом языке с английским примером. Редактируйте исходные YAML. После добавления или перемещения файлов обновите индекс и навыки командой `bun run prompt:index`.

## Как читать результаты

Пример проверяет, передаёт ли Operator контрольную точку и время возобновления Foreman после исчерпания повторных попыток. Фильтр ролей сохраняет всех участников совместного сценария. Для проверки программ уровня L4 нужны Docker или Podman и указанный образ.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

Для проверки на реальной модели нужен явный параметр `--live`. Возможны расходы. Проверьте бюджет, отправляемые данные, модель ACP и разрешения. Передавайте учётные данные процессу через диспетчер секретов, не сохраняйте ключи в репозитории. Harness работает на хосте с имитацией почтового ящика.

Начните с файла `summary.json` в каталоге запуска внутри `output/prompt-evals/`. `pass` означает прохождение заданных проверок, `fail` указывает на расхождение, а `unavailable` на нехватку данных или недоступность среды. Успех автономной проверки не подтверждает поведение реальной модели.

[Руководства](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
