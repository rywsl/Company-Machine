[简体中文](../zh-CN/business-archives.md) · [English](../en/business-archives.md) · [日本語](../ja/business-archives.md) · [한국어](../ko/business-archives.md) · [Français](../fr/business-archives.md) · [Deutsch](../de/business-archives.md) · **Español** · [Português (BR)](../pt-BR/business-archives.md) · [Русский](../ru/business-archives.md)

# Archivos de orquestación

## Exportar

Selecciona unidades de producción en el lienzo para exportarlas juntas en un ZIP. También puedes exportar un solo proceso como TAR. El archivo web conserva definiciones portátiles, registros de negocio, adjuntos y datos de recursos configurados. Omite el enmascaramiento general y la revisión del modelo. El destino usa sus propias conexiones y empieza con sesiones y colas nuevas.

Se eliminan las credenciales del Vault. En los textos, archivos y registros compatibles se sustituyen los valores y referencias conocidos por marcadores. Se conservan las solicitudes y los identificadores aleatorios de sus ubicaciones. **El archivo no está cifrado.** Puede contener información confidencial ajena al Vault. Entrégalo solo a destinatarios autorizados.

## Importar y validar

1. Sube el ZIP o TAR a la aplicación web de destino. Se comprueban la estructura, los archivos y sus sumas de verificación. Si la subida se divide en partes, se verifica cada parte y el SHA-256 del archivo reconstruido.
2. Si la restauración necesita credenciales, la importación se pausa. Rellena la tarjeta solo si confías en el origen. Tras validar y guardar las credenciales en el Vault de destino, se insertan en los datos restaurados. El archivo original permanece intacto. Las credenciales necesarias solo durante la ejecución se pueden indicar más tarde.
3. Si aparecen claves JSON duplicadas, corrige el valor en la tarjeta que se vuelve a abrir. Para reanudar una importación interrumpida, selecciona el mismo archivo. Si ha caducado, vuelve a subirlo e introduce de nuevo las credenciales.
4. Vincula los recursos y configura el entorno. Abre la aceptación desde una unidad, indica parámetros y materiales e inicia la prueba. El panel abierto consulta el resultado con los valores iniciales. Tras cerrarlo o recargar, vuelve a indicar los mismos datos y vínculos de Registry.

Reiniciar el servicio o consultar el resultado reanuda el trabajo pendiente. Todos los miembros del ZIP deben aprobar para habilitar el paquete y restablecer las conexiones de entrada y entrega activas anteriormente. Si un miembro solo tiene una copia de una credencial de otro, se conserva un vínculo independiente al Vault para futuras exportaciones sin otorgar acceso al Operator.

Antes de la aceptación, un administrador puede revertir la importación. Se archivan y ocultan las unidades, se cancelan las pruebas activas o pendientes y se desactivan los conectores. Repite la reversión si se interrumpe la parada. Los efectos externos ya producidos se mantienen. Una instalación aceptada no puede revertirse.

## Límites

Git admite sustituciones en el contenido de archivos y los mensajes de confirmación. Una credencial conocida en el nombre de una rama o archivo o en una identidad de Git bloquea la exportación. PostgreSQL comprueba una firma de confianza o un resumen fijado localmente. Las Machines administradas requieren firma. Se admiten campos COPY de texto. Retira antes las credenciales de definiciones SQL y objetos grandes. Para obtener una instantánea coherente, bloquea las escrituras y restaura en una base vacía o un área aislada.

[Guías](README.md) · [CLI y copias de seguridad](cli.md) · [Recursos de datos](business-data-resources.md)
