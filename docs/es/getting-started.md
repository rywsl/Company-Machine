# Primera ejecución

En Windows, macOS o Linux, ejecuta este comando con Bun 1.4.5 desde la raíz del repositorio. Si falta la aplicación web precompilada, MAO instala las dependencias de compilación y la genera. El controlador solo se necesita al iniciar el navegador integrado.

```bash
bun start
```

Mantén el servidor en marcha y abre la [aplicación web](http://127.0.0.1:3000/). Los datos locales se guardan por defecto en `.factory`.

Si MAO se abre en chino simplificado, elige **MAO → 设置 → 界面语言 → Español**. Para usar español en los próximos turnos de Foreman y Operator, selecciona también **Idioma de las instrucciones → Español**.

El idioma de la interfaz que elijas en este navegador tiene prioridad. Si no hay una elección guardada, MAO usa el idioma predeterminado de la plataforma y, en su defecto, el chino simplificado. Cuando un administrador cambia el idioma, también actualiza el valor predeterminado de la plataforma. Sin acceso a los ajustes de la plataforma, el cambio solo se aplica a este navegador.

El idioma de las instrucciones se configura por separado en la plataforma. El cambio afecta a los turnos siguientes y conserva el turno actual y el historial. Las instrucciones de los roles, las habilidades integradas y los contratos técnicos están disponibles en los nueve idiomas. Se conservan el texto del usuario, los nombres de las herramientas, los campos del protocolo y el código.

Las instalaciones nuevas se ejecutan en local, sin contenedores. Usa solo proyectos de confianza, ya que se ejecutan con los permisos de tu cuenta. Para usar contenedores, elige Podman o Kiri en los ajustes. [Operación y recuperación](runtime.md)

1. En el chat, elige **Configurar Foreman** y selecciona el Harness y el modelo. MAO reutiliza Codex CLI o Claude Code si ya están instalados y descarga el adaptador ACP si hace falta. Inicia sesión en la CLI con la misma cuenta del sistema. El uso del modelo puede generar costes.
2. Abre el chat con Foreman. Si vas a trabajar en una unidad de producción existente, abre primero esa unidad. Describe los datos de entrada y el resultado esperado. Puedes incluir un enlace al repositorio.
3. Solo si Foreman necesita un proyecto local aparecerá la tarjeta «Subir proyecto local». Elige una carpeta o varios archivos y pulsa «Subir y continuar». Foreman continuará en la misma conversación. En el modo de planificación, la configuración solo comienza cuando apruebas el plan. Introduce las claves en las solicitudes de recursos.
4. Elige **Depurar** para probar solo la unidad actual con una muestra pequeña. Revisa los detalles, los archivos y su procedencia antes de pulsar **Iniciar** para incluir las unidades posteriores. Comprueba también los registros de entrega.

## Guías detalladas

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guía de la fábrica](README.md) · [Inicio del proyecto](../../README_es.md)
