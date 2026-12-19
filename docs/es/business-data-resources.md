# Archivar los datos necesarios para una actividad

[Guías](README.md) · [Archivos de orquestación](business-archives.md) · [Implementación](../../backend/src/external-archive.ts)

## Declarar recursos por línea

En la raíz de Registry, indica los recursos de cada línea en `business-resources.json`. La exportación usa la versión fijada del archivo y verifica su SHA-256. También puedes declararlos en `businessResources` (`metadata`) dentro de los metadatos del sistema de negocio. Si usas ambas declaraciones, deben coincidir.

~~~json
{
  "format": "mao.business-resource-registry/1",
  "lines": {
    "hotspot-video@1": [
      {"id": "operations", "adapter": "postgresql", "required": true},
      {"id": "knowledge", "adapter": "wikibase", "required": true, "dependsOn": ["operations"]}
    ]
  }
}
~~~

## Vincular origen y destino

En los equipos que ejecutan el servicio y la CLI, configura `MAO_BUSINESS_RESOURCE_CONFIG` con la ruta del JSON del administrador. En `bindings` usa primero el ID del sistema de origen y después el del recurso. Adapta los nombres de las variables de entorno al despliegue.

~~~json
{
  "format": "mao.business-resource-config/1",
  "bindings": {
    "source-system-id": {
      "operations": {
        "adapter": "postgresql",
        "source": {
          "dsnEnv": "OPERATIONS_SOURCE_DSN",
          "schema": "production",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a", "redact": ["notes"]}
          ],
          "sequences": ["topics_id_seq"]
        },
        "target": {
          "dsnEnv": "OPERATIONS_TARGET_DSN",
          "schema": "restored_video",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a"}
          ],
          "sequences": ["topics_id_seq"]
        }
      },
      "knowledge": {
        "adapter": "wikibase",
        "source": {"apiUrl": "https://old-wiki.example/w/api.php", "entities": ["P1", "Q1", "Q2"]},
        "target": {
          "apiUrl": "https://new-wiki.example/w/api.php",
          "entities": ["P1", "Q1", "Q2"],
          "userEnv": "RESTORE_WIKI_BOT",
          "passwordEnv": "RESTORE_WIKI_BOT_PASSWORD"
        }
      }
    }
  },
  "barriers": {
    "source-system-id": {
      "acquire": ["/srv/hotspot/ops/pause-and-drain", "video-a"],
      "release": ["/srv/hotspot/ops/resume", "video-a"]
    }
  }
}
~~~

## Obtener una copia coherente

Para archivar varios recursos externos, configura una barrera de escritura en el host. Antes de indicar que terminó correctamente, `acquire` debe detener las escrituras de la aplicación, la base de datos y la Wiki, incluida la recopilación y la publicación, y esperar a que concluyan las pendientes. `release` reanuda las escrituras. Los comandos y argumentos proceden del host. El archivo importado solo contiene datos. Sin barrera, los recursos externos múltiples quedan pendientes de vinculación y falla el archivo completo que incluye recursos obligatorios.

### PostgreSQL

- El modo predeterminado `rows` usa una transacción de solo lectura con lectura repetible. Crea tablas vacías en destino con el comando de inicialización del esquema de la aplicación. En `tables` coloca las tablas padre antes que las hijas según las claves externas. Para `identity` usa una clave primaria o una clave única que no admita nulos. Declara `scopeColumn` y `scopeValue` en cada tabla compartida. Son opcionales en tablas exclusivas. PostgreSQL exporta los valores como texto. Al restaurar se comprueban tipos, recuentos de filas y resúmenes del contenido. En `redact` del paquete compartido de la CLI indica solo columnas de texto sustituibles. El adaptador protege la clave primaria y las columnas de ámbito.
- Usa `native-database` para una base dedicada o `native-schema` para un esquema dedicado. El archivo completo usa `pg_dump`. Puedes especificar listas de argumentos en `dumpCommand` (`argv`) del origen y `restoreCommand` del destino. El DSN de destino debe apuntar a una base vacía. En `native-schema` usa el mismo nombre de esquema en ambos lados. `pg_restore` crea el esquema y las tablas. Los volcados contienen definiciones ejecutables. Para verificar el HMAC automáticamente, configura en ambos extremos la misma clave de al menos 32 bytes codificada en Base64 mediante `signingKeyEnv`. En una importación puntual, `trustedDumpDigest` admite un resumen obtenido por un canal fiable.
- Al comprobar credenciales conocidas, la web procesa campos de texto y cadenas JSON de los datos `COPY` del volcado TAR de solo lectura de PostgreSQL. Preserva el resto de los datos y la estructura. Si encuentra credenciales en definiciones SQL, información del catálogo, objetos binarios grandes o `bytea` hexadecimal, la exportación falla. Retíralas de ahí y vuelve a exportar. La importación verifica el original y los vínculos antes de insertar los valores del comprador en una copia temporal para `pg_restore`. Si faltan credenciales, el recurso queda pendiente de vinculación y se evita restaurar marcadores como datos reales.

### Archivos y Wikibase

Los archivos registrados en el CAS de la actividad se exportan con la plataforma. Para archivos externos referenciados desde la base, añade un recurso `files` a su `dependsOn`. En origen indica `key`, `path` absoluto y, opcionalmente, `text`. En destino configura un `directory` exclusivo y las mismas claves en `files`. El adaptador verifica los resúmenes de los bytes y publica el directorio de forma atómica. El Harness de negocio puede revisar y ocultar datos en texto. Los archivos completos pueden incluir binarios.

Wikibase usa la API de revisiones de MediaWiki. Incluye todas las dependencias Q/P locales y ajusta `itemPrefix`, `itemNamespace`, `propertyPrefix` y `propertyNamespace` al despliegue. En una Wiki dedicada de destino activa `allowEntityImport` y da a la cuenta de archivo permisos de edición e `importupload`. La restauración XML conserva títulos, contenido histórico y fechas originales. La identidad de archivo figura como importador y MediaWiki añade una revisión del registro de importación. Incluye las cargas locales en `media` para guardar sus bytes en el archivo completo. La cuenta de destino necesita `upload`. Reconstruye la búsqueda en la Wiki de destino.

## Validar y volver a exportar

El paquete compartido predeterminado de la CLI revisa el contenido estructurado con el Harness de negocio configurado. La web omite esa revisión. Solo se confirma la restauración tras verificar los datos. Si falta un recurso externo, prepara sus datos en destino, activa `adoptExisting: true` en el `target` de confianza y vuelve a vincularlo. El adaptador verifica acceso y ámbito. La aceptación queda pendiente hasta reunir los recursos obligatorios. Si falta un elemento `platform/`, exporta de nuevo desde una fábrica que tenga ese estado e importa el archivo. La revinculación solo cubre recursos externos.

Al volver a exportar se prioriza `source` bajo el nuevo ID local. Tras comprobar el resumen de configuración se puede reutilizar el `target` verificado para leer los datos actuales del comprador. Si cambia la configuración, registra el `source` actual bajo el nuevo ID. Usa ese ID también para la barrera. En paquetes compartidos de `files`, indica las claves revisables en `textFiles` del destino.

El host registra módulos locales de confianza por ruta absoluta en `adapterModules`. Exporta por defecto un `ExternalResourceAdapter` con `version`, `capture`, `restore` y opcionalmente `verifyBinding`. Usa `captureBinding` para convertir configuraciones de destino si difieren. Escribe en el directorio temporal suministrado y llama a `review` por cada elemento compartido antes de devolver la lista. Verifica y publica en un recurso aislado y usa `restoreKey` para reintentar la misma instalación.

## Usar PostgreSQL en una Machine

Tras la aprobación de Foreman, solo la Machine autorizada recibe `DATABASE_URL`. La plataforma comprueba cuenta y base a través de un puerto privado de bucle local de la instancia. Usa un controlador estándar para tablas y transacciones. En una Machine Bun por llamada declara `usesPostgres: true` en `business.machine.publish`. Se valida la autorización de esa Machine al ejecutar. Si se interrumpe la llamada antes del resultado, MAO conserva el ID de solicitud y devuelve `AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN`. Consulta la clave de negocio en SQL para saber si se confirmó la transacción.

- **Asignación automática.** Usa `postgres: { mode: "managed", resourceId: "orders" }`. En `MAO_MACHINE_POSTGRES_ADMIN_DSN` indica un servidor dedicado y una cuenta capaz de crear usuarios, bases y asignar propietarios. Configura `MAO_MACHINE_POSTGRES_KEY` con una clave aleatoria fija de la fábrica de al menos 32 bytes en Base64. De ella se derivan nombres de bases, usuarios y contraseñas. Haz copias de seguridad de la clave y del servidor. Si desaparece un recurso existente, la vinculación se marca como no disponible para evitar arrancar con una base vacía. Se admiten `sslmode=verify-full` por defecto, `require` y `disable`.
- **Vinculación previa.** Usa `postgres: { mode: "binding", resourceId: "orders" }`. En `bindings` para `orders` conserva `source` y `target` y añade `runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }`. Para la primera migración añade `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }`. Concede a la cuenta de ejecución independiente solo permisos necesarios de creación y uso de tablas. Al restaurar conserva el ID del recurso y vuelve a autorizar el acceso local en destino.

Las bases administradas migran completas mediante volcados nativos en archivos completos. La web captura los recursos configurados de los negocios elegidos y la CLI permite elegir el ámbito. MAO suspende solo las bases participantes, rechaza conexiones nuevas, cierra sesiones inactivas y espera a que las transacciones terminen o se reviertan. Si hay Wikibase, otros escritores o varios hosts, usa la barrera común durante el mismo intervalo. Las sesiones y transacciones activas no se migran.

Comparte `MAO_MACHINE_POSTGRES_ARCHIVE_KEY` entre ambos extremos para verificar firmas y conserva claves de asignación separadas. Instala `pg_dump` y `pg_restore` o usa listas JSON de argumentos en `MAO_MACHINE_POSTGRES_DUMP_COMMAND` y `MAO_MACHINE_POSTGRES_RESTORE_COMMAND`. El destino verifica el archivo antes de asignar una base exclusiva. Se requiere restauración y verificación antes de ejecutar. Si falla la instalación, se eliminan las bases y roles nuevos aún sin asignar.

Si el paquete compartido omite la base nativa, registra `adapter: "machine-postgresql"` bajo los ID archivados del negocio de origen y del recurso. En `target` indica `mode: "native-database"`, `adoptExisting: true` y el `dsnEnv` de la cuenta de archivo. En `targetRuntime` indica el de la cuenta de ejecución independiente con privilegios mínimos. Ambas deben usar el mismo host, puerto y base. Cuando existan las tablas del negocio, vuelve a vincular. La Machine podrá usar la base tras la verificación.
