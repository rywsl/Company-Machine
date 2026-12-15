# Командная строка

Запустите MAO командой `bun start`. Для новой установки переменная `MAO_CONTAINER_RUNTIME` принимает значения `local` (по умолчанию), `podman` или `kiri`. Команда `runtime doctor` проверяет выбранную среду. Параметр `--image` предназначен только для контейнеров.

Путь к браузеру можно задать в `MAO_CHROME_EXECUTABLE`. Задавайте `MAO_CHROME_MAJOR`, только если нужно зафиксировать основную версию.

Используйте тот же рабочий каталог и значение `FACTORY_ROOT`. Эти команды показывают состояние локальной фабрики и доступные параметры.

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## Подробные руководства

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[Руководство по фабрике](README.md) · [На главную страницу проекта](../../README_ru.md)
