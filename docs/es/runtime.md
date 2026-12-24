# Operación y recuperación

En los ajustes de «运行模式», elige «本机» para ejecutar en local, «容器 · Podman» o «容器 · Kiri» y guarda el cambio. En local, los procesos tienen los permisos de tu cuenta sobre los archivos y la red. Ejecuta solo código de confianza.

Si no has configurado un endpoint personalizado, MAO puede usar la sesión local de Codex CLI o Claude Code. Si falta el adaptador ACP, descarga el adaptador y sus dependencias cuando los necesita.

Al iniciar el navegador integrado por primera vez, MAO reutiliza la versión fijada de `rebrowser-puppeteer-core` si está disponible. Si falta, la instala con Bun. MAO detecta la versión instalada de Chrome o Chromium y usa perfiles propios. Si falta el navegador, descarga Chrome for Testing cuando se necesita y hay un paquete compatible. En Linux, el sistema debe proporcionar las bibliotecas necesarias y admitir el aislamiento de seguridad del navegador.

Como alternativa, `MAO_BROWSER_DRIVER=cloakbrowser` selecciona una instalación externa indicada por `MAO_CLOAKBROWSER_ROOT`. El operador debe proporcionar el paquete, el binario y una licencia válida. `MAO_CHROME_CDP_URL` puede conectar con Chrome en `http://127.0.0.1:<port>` si se inició con depuración remota y un directorio de datos propio. CDP solo acepta `127.0.0.1`, permite una cuenta de navegador integrada por instancia de MAO y se desconecta sin cerrar Chrome. No se puede combinar con CloakBrowser.

`/healthz` indica el estado del servicio y `/readyz` comprueba la base de datos y el entorno de ejecución seleccionado. Reanuda una sesión en pausa desde su registro original. Antes de reintentar, revisa el fallo y los efectos externos. El contenedor de Foreman utiliza `bridge` incluso al seleccionar `none`.

## Guías detalladas

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[Guía de la fábrica](README.md) · [Inicio del proyecto](../README_es.md)
