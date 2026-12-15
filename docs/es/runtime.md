# Operación y recuperación

`/healthz` indica el estado del servicio y `/readyz` comprueba la base de datos y el motor de contenedores. Reanuda una sesión en pausa desde su registro original. Antes de reintentar, revisa el fallo y los efectos externos. El contenedor de Foreman utiliza `bridge` incluso al seleccionar `none`.

## Guías detalladas

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[Guía de la fábrica](README.md) · [Inicio del proyecto](../../README_es.md)
