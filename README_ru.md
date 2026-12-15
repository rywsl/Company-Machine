[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · **Русский**

# Machine Agent Org

Превратите проект в повторяемый рабочий процесс. Опишите цель для Foreman и проверьте план. Operator обрабатывает входные данные с помощью инструментов Machine. Перед передачей результата проверьте файлы и их происхождение.

## Первый запуск

В корне репозитория выполните следующие команды с Bun 1.4.5.

```bash
bun install
bun run build:web
bun run backend:dev
```

Оставьте сервер запущенным и откройте [веб-приложение](http://127.0.0.1:3000/). По умолчанию локальные данные хранятся в `.factory`.

Настройте Harness и модель для Foreman. Для задач в контейнерах подготовьте Podman или Kiri. Обращения к модели могут быть платными.

[Первый запуск](docs/ru/getting-started.md) · [Руководство по фабрике](docs/ru/README.md) · [Эксплуатация и восстановление](docs/ru/runtime.md)
