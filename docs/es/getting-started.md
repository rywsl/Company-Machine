# Primera ejecución

Desde la raíz del repositorio ejecuta estos comandos con Bun 1.4.5.

```bash
bun install
bun run build:web
bun run backend:dev
```

Mantén el servidor en marcha y abre la [aplicación web](http://127.0.0.1:3000/). Los datos locales se guardan por defecto en `.factory`.

1. Configura el Harness y el modelo de Foreman. Prepara Podman o Kiri para tareas en contenedores. El uso del modelo puede generar costes.
2. En el panel principal selecciona «导入项目» e importa un repositorio, archivos o una carpeta que tengas permiso para usar. Define las entradas y el resultado esperado. Revisa el plan en el modo de planificación antes de ejecutarlo. Introduce las claves en las solicitudes de recursos.
3. Prueba la unidad actual en modo de depuración con una muestra pequeña. Revisa los detalles de la ejecución, los archivos y su procedencia antes de incluir las unidades posteriores. Comprueba también los registros de entrega.

## Guías detalladas

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guía de la fábrica](README.md) · [Inicio del proyecto](../../README_es.md)
