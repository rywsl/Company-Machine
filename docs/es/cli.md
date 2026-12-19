# Línea de comandos

Para usar español, configura la variable de entorno `MAO_LOCALE=es-ES` y ejecuta `bun run factory status --help`. Los mensajes de inicio, la ayuda y los errores de argumentos habituales usan el primer valor no vacío de `MAO_LOCALE`, `LC_ALL`, `LC_MESSAGES` y `LANG`, en ese orden. Si falta el valor o el idioma no es compatible, se usa el inglés. Los comandos, los campos JSON, los diagnósticos originales y los códigos de salida no cambian.

Inicia MAO con `bun start`. En una instalación nueva, `MAO_CONTAINER_RUNTIME` admite `local` (predeterminado), `podman` o `kiri`. `runtime doctor` comprueba el entorno elegido. Usa `--image` solo con contenedores.

Usa `MAO_CHROME_EXECUTABLE` para indicar la ruta al navegador. Define `MAO_CHROME_MAJOR` solo si necesitas una versión principal concreta.

Usa el mismo directorio de trabajo y el mismo `FACTORY_ROOT`. Estos comandos muestran el estado local y las opciones disponibles.

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## Guías detalladas

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[Guía de la fábrica](README.md) · [Inicio del proyecto](../../README_es.md)
