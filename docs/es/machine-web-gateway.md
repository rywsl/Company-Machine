# Desplegar la pasarela Web Machine

[Guías](README.md) · [Acceso y autenticación de administración](runtime.md) · [Código de la pasarela](../../backend/src/machine-web-gateway.ts)

## Publicar una aplicación

Abre **Configuración → Entorno de ejecución → Pasarela de aplicaciones Machine**. La pasarela de Bun recibe y reenvía las solicitudes en el equipo de MAO. Las Web Machine nuevas usan el entorno de ejecución guardado. Cambiarlo mantiene las aplicaciones ya iniciadas en su entorno actual.

1. Vincula el servicio HTTP del contenedor a `0.0.0.0` y configura `internalPort` en `machine.web.json`.
2. Usa **Asignación de puerto** para asignar un puerto dedicado que sirva la aplicación desde `/`. En **Asignación de ruta**, configura el puerto compartido y monta una ruta como `/orders` en el puerto de gestión, en el compartido o en ambos. Los dos métodos pueden coexistir. Cada vista muestra las direcciones correspondientes.
3. Envía la solicitud a Foreman o a un administrador para su aprobación. La aplicación publicada cambia cuando la nueva configuración está lista. En un turno de ejecución, Foreman puede usar `machine.dev.request` y `machine.dev.decide`. Cambiar el puerto compartido con `machine.gateway.settings.configure` requiere un turno de toda la fábrica. Consulta las direcciones y el estado efectivos con `machine.gateway.settings.get`.

Si el puerto de gestión es 3000, el compartido 8080 y el dedicado 9101, las direcciones locales son las siguientes.

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## Navegador y API

Cada Machine tiene un origen de navegador independiente, como `http://m-<digest>.localhost:3000`. Puedes referenciar scripts, estilos y API desde `/`. Los enlaces profundos de gestión y compartidos conservan la ruta pública en el navegador. La aplicación recibe la ruta sin el prefijo y mantiene los parámetros de consulta. El puerto dedicado redirige el navegador al origen aislado.

Las llamadas directas a la API mediante una ruta incluyen `X-Forwarded-Prefix`, `X-Forwarded-Host` y `X-Forwarded-Proto`. Las rutas de gestión y compartidas solo muestran directamente tipos de contenido seguros. El resto se entrega como adjunto. Las páginas ejecutables y las cookies de la aplicación usan el origen aislado. Se admiten solicitudes y respuestas HTTP en streaming, SSE y WebSocket.

- **Autenticación de la Machine.** En rutas de gestión y compartidas, envía el token emitido por la Machine mediante `X-Machine-Authorization: Bearer <token>`. La pasarela lo reenvía como `Authorization`. El origen aislado acepta el encabezado `Authorization` habitual y las cookies.
- **Token de plataforma.** Genera el token del visitante en Configuración. El navegador lo pide en el primer acceso. Los clientes API envían `Authorization: Bearer <token>` o `X-Machine-Token`. La rotación invalida al instante el token anterior y sus sesiones.

## Nginx en producción

Activa la autenticación de administración antes de exponer el proxy. Vincula Bun a la interfaz de bucle local. Utiliza nombres de host distintos para la administración, el acceso compartido y cada Machine. Aloja el dominio comodín de las aplicaciones en un sitio separado con DNS y TLS. Si las aplicaciones no confían entre sí, utiliza un dominio con aislamiento por sufijo público para limitar el uso compartido de cookies de dominio y almacenamiento.

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

Coloca esta configuración en el bloque `http` de Nginx. Sustituye los dominios, las direcciones de escucha y las rutas de certificados y claves. Ambos servidores reenvían al puerto de gestión de Bun. Conserva `Host` para respetar las rutas aprobadas. Para exponer un puerto dedicado, reutiliza el dominio, TLS y los ajustes del proxy de aplicaciones. Escucha en el puerto aprobado de la IP pública y reenvía al mismo puerto de la interfaz local.

~~~nginx
map $http_upgrade $machine_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name work.example.com;
    ssl_certificate     /etc/nginx/tls/work.pem;
    ssl_certificate_key /etc/nginx/tls/work.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}

server {
    listen 443 ssl;
    server_name apps.example.net *.apps.example.net;
    ssl_certificate     /etc/nginx/tls/apps.pem;
    ssl_certificate_key /etc/nginx/tls/apps.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}
~~~

Ejecuta `nginx -t` antes de recargar Nginx. Puedes activar, cambiar o desactivar el puerto compartido en Configuración. Los conflictos mantienen la configuración de escucha anterior. Al desactivar el puerto se interrumpen las rutas compartidas y los orígenes que dependen exclusivamente de ellas. Los orígenes montados en el puerto de gestión siguen disponibles.

Si el puerto guardado está ocupado al iniciar, Configuración muestra el puerto pendiente y la causa del fallo. La pasarela reintenta la conexión a intervalos de hasta 60 segundos. Las rutas aprobadas devuelven HTTP 503 hasta que la aplicación se recupera.
