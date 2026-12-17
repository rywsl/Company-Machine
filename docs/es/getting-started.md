# Primera ejecución

En Windows, macOS o Linux, ejecuta este comando con Bun 1.4.5 desde la raíz del repositorio. Al arrancar por primera vez, MAO descarga las dependencias que faltan y compila la aplicación web si hace falta.

```bash
bun start
```

Mantén el servidor en marcha y abre la [aplicación web](http://127.0.0.1:3000/). Los datos locales se guardan por defecto en `.factory`.

Las instalaciones nuevas se ejecutan en local, sin contenedores. Usa solo proyectos de confianza, ya que se ejecutan con los permisos de tu cuenta. Para usar contenedores, elige Podman o Kiri en los ajustes. [Operación y recuperación](runtime.md)

1. Configura el Harness y el modelo de Foreman. MAO reutiliza Codex CLI o Claude Code si ya están instalados y descarga el adaptador ACP si hace falta. Inicia sesión en la CLI con la misma cuenta del sistema. El uso del modelo puede generar costes.
2. Abre el chat con Foreman. Si vas a trabajar en una unidad de producción existente, abre primero esa unidad. Describe los datos de entrada y el resultado esperado. Puedes incluir un enlace al repositorio.
3. Solo si Foreman necesita un proyecto local aparecerá la tarjeta «上传本地项目». Elige una carpeta o varios archivos y pulsa «上传并继续». Foreman continuará en la misma conversación. En el modo de planificación, la configuración solo comienza cuando apruebas el plan. Introduce las claves en las solicitudes de recursos.
4. Prueba la unidad actual en modo de depuración con una muestra pequeña. Revisa los detalles de la ejecución, los archivos y su procedencia antes de incluir las unidades posteriores. Comprueba también los registros de entrega.

## Guías detalladas

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guía de la fábrica](README.md) · [Inicio del proyecto](../../README_es.md)
