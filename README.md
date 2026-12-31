# Kiosco Checkpoint — Tienda online

La tienda de **kioscocheckpoint.com.ar** es una sola página, en negro y verde, con un panel de administración escondido. Tiene:

- carrito en 3 pasos: carrito, tus datos y pago;
- pago por transferencia o con Mercado Pago (se confirma solo) para retiro en el local y envío por moto en AMBA;
- envío por correo al resto del país, que se cierra por WhatsApp con el pedido ya armado;
- número de orden y mails en cada estado del pedido;
- stock en vivo y zonas de envío con precio aproximado (el envío nunca se cobra en la página);
- fotos y videos subidos desde el panel;
- captcha contra bots;
- botón de arrepentimiento y textos legales;
- copias de seguridad.

Todo vive en dos lugares:

| Dónde | Qué hay |
|---|---|
| **GitHub Pages** (`docs/`) | La página: `kioscocheckpoint.com.ar` |
| **Cloudflare Worker** (`src/index.js`) | El "cerebro" en `api.kioscocheckpoint.com.ar`: pedidos, stock, productos, fotos, cobros y mails |

## Qué hay en este repositorio

| Archivo | Para qué sirve |
|---|---|
| `docs/index.html` | La página que ven tus clientes, con el panel escondido. Ya sabe que el Worker está en `api.kioscocheckpoint.com.ar` |
| `docs/logo.webp` | El logo de la página |
| `docs/logo.png` | El logo de los mails |
| `docs/og.jpg` | La imagen que aparece cuando compartís el link por WhatsApp o redes |
| `docs/favicon.png`, `docs/apple-touch-icon.png` | El ícono de la pestaña y el del celular |
| `docs/CNAME` | Le dice a GitHub Pages que la página va en `kioscocheckpoint.com.ar` |
| `docs/robots.txt`, `docs/.nojekyll` | Ajustes de GitHub Pages y buscadores |
| `src/index.js` | El Worker de Cloudflare |
| `wrangler.toml` | La configuración del Worker: base de datos, bucket de fotos, limpieza automática y la dirección `api.kioscocheckpoint.com.ar`. Cloudflare la lee cada vez que publica |
| `CHECKLIST.md` | Lo legal e impositivo que tenés que revisar antes de vender |
| `README.md` | Esta guía |

> **El repositorio es público: nunca subas claves.** Todas van en Cloudflare, en *Variables and Secrets*.
> **El Worker se publica solo desde este repo:** cada vez que cambiás un archivo en GitHub, Cloudflare lo vuelve a publicar en uno o dos minutos. La página también se actualiza sola con GitHub Pages.
> La base de datos crea y actualiza sus tablas sola: actualizar el Worker no borra pedidos.

---

## Cómo funciona un pedido

1. **Carrito:** el cliente elige productos, colores y cantidades. Los precios por cantidad se aplican solos. Puede cambiar el color y la cantidad, o quitar cosas, **en cualquiera de los tres pasos** sin perder lo que ya escribió.
2. **Tus datos:** email, casilla opcional de novedades, cómo lo recibe, nombre, apellido, empresa (opcional), teléfono, aclaraciones y datos de facturación (los mismos u otros, con DNI o CUIT).
   - **Retiro en el local (gratis):** muestra el plazo que cargaste en Envíos.
   - **Envío por moto (AMBA):** zona con precio **aproximado**, dirección, piso o depto, localidad y código postal.
   - **Envío por correo (resto del país):** a domicilio o a una sucursal, con DNI de quien recibe, localidad, provincia y código postal.
   - **Guardar mis datos en este dispositivo:** opcional; quedan en el navegador del cliente, no en la tienda.
3. **Pago:** elige el medio, ve el total de los productos, acepta los términos y pasa el captcha. **Sin pago online (botón Finalizar por WhatsApp):** envío por correo y, si activás **«En zonas sin precio, acordar el envío ANTES de cobrar»**, también las zonas de moto sin precio.
4. Se crea el **N° de orden** (CP-0001…) y se **reserva el stock**. Al cliente le llega un **mail tipo comprobante** con el logo, sus datos, la entrega, el detalle con precios y el total; a vos te llega el mismo comprobante como aviso de pedido nuevo.
5. **Transferencia:** el cliente transfiere y te manda el comprobante por WhatsApp (la página le da el botón). **Tocá Confirmar pago solo cuando veas la plata en tu cuenta.** Si no paga en 24 horas, la reserva vence y el stock vuelve solo.
6. **Mercado Pago:** cuando MP aprueba el pago, el pedido se confirma solo. Si no paga en 2 horas, el stock vuelve. El cobro va directo a tu cuenta de MP.
7. **Correo (y moto a acordar):** el pedido queda registrado con su N° y el stock reservado 24 horas, y al cliente se le abre WhatsApp con un mensaje armado (productos, colores, cantidades, precios, total, dirección completa, nombre, email y teléfono). Cotizás el envío, le pasás cómo pagar y, cuando cobrás, tocás **Confirmar pago**.
8. Desde el panel avanzás el pedido y al cliente le llega **un mail en cada cambio**:

| Estado | Botón | Mail al cliente |
|---|---|---|
| Pendiente | **Confirmar pago** | "Confirmamos tu pedido" |
| Confirmado | **Marcar Armado** | "Estamos armando tu pedido" |
| Armado | **Marcar Listo para retirar** o **Despachado** | "Listo para retirar", con la fecha límite, o "Despachamos tu pedido" |
| Correo, ya pagado | **Despachar con este número** (cargás el N° de seguimiento) | "Despachamos tu pedido", con el seguimiento. Pasa solo a Despachado |
| Listo o Despachado | **Marcar Entregado** | "¡Gracias por tu compra!", con la factura si la cargaste |
| Cualquiera antes de Entregado | **Cancelar y liberar stock** | "Cancelamos tu pedido", con el motivo que escribas. **No devuelve plata** |
| Pagado con Mercado Pago | **Cancelar y devolver por MP** | Cancela, devuelve el total por Mercado Pago al instante y el mail le avisa al cliente cuánto se le devolvió |

Arriba de **Pedidos** ves cuántos esperan pago, cuántos hay para armar, armados, esperando retiro, demorados (3 días o más pagados sin salir) y a revisar. Los pedidos con productos a pedido no cuentan como demorados.

El panel te avisa en verde si el mail salió, y en rojo con el motivo si no salió.

**Retiro en el kiosco.** El cliente tiene **72 horas hábiles** para retirar; se cuentan de lunes a sábado y el domingo no suma. Ejemplo: si lo marcás listo el viernes a las 15:00, puede retirar hasta el martes a las 15:00. Si se pasa, el pedido figura como **PLAZO DE RETIRO VENCIDO**, pero no se cancela solo: lo decidís vos.

**Envíos.** La pestaña **Envíos** tiene tres cajas: **1. Retiro en el local**, **2. Envío por moto (AMBA)** y **3. Envío por correo**. **El envío nunca se suma a lo que paga el cliente en la página**: se arregla y se paga aparte por WhatsApp.

En la caja de moto cargás una zona por renglón con su precio **aproximado**:
```
CABA: 3000
1er cordón Oeste: 4500
1er cordón Sur: 4500
2do cordón:
```
- **Con precio:** el cliente ve «aprox. $3.000 · se confirma por WhatsApp». Paga los productos con transferencia o Mercado Pago.
- **Sin precio** (como "2do cordón:"): figura «a confirmar».
- **«Otra zona de AMBA»:** acepta direcciones fuera de la lista, a confirmar. Si no llegás, cancelás con el motivo.
- Cuando acordás el costo, lo escribís en el pedido y tocás **Confirmar costo de envío**: al cliente le llega un mail con el costo. Lo cobrado no cambia.

En la caja de correo podés poner otro WhatsApp para esas compras (vacío = el del kiosco).

**Productos a pedido.** En **Editar producto → 3. Precio → Disponibilidad** elegís «En mano» o «A pedido» y cargás el plazo (ej: «llega en 5 a 7 días hábiles»). El cliente lo ve en la tarjeta, en el carrito y antes de pagar, y queda escrito en el mail y en el pedido. Poné un plazo que cumplas siempre.

**Cartel «Retiro GRATIS».** Se edita y se ubica en **Portada & Promos**, tocándolo. El plazo sale de **Envíos → 1**. Muestra el domicilio y el horario del kiosco, que salen de Ajustes → Datos legales.

**Devoluciones.**
- **Mercado Pago:** con **Cancelar y devolver por MP** el Worker le pide a MP la devolución total. Si MP la rechaza (por ejemplo, porque no tenés saldo), el pedido **no** se cancela y ves el motivo. Con tarjeta, al cliente le puede tardar unos días hábiles en verse en el resumen; con dinero en cuenta vuelve enseguida. Para devolver una parte, hacelo desde la app de MP (Actividad → el pago → Devolver).
- **Transferencia:** la devolvés vos por transferencia y después cancelás el pedido.
- No hay forma de «rechazar» un pago aprobado: se devuelve. Los pagos que MP rechaza nunca confirman el pedido, y la reserva vence sola.
- Si el cliente reclama o hace un contracargo en MP, el pedido pasa a **REVISAR** y te llega un aviso.

**Factura.** La emitís aparte. Pegás el N° o el link en **Guardar factura**: al cliente le llega por mail y también va en el mail de "Entregado".

**Arrepentimiento (10 días corridos).** El link está solo en el pie de página. El cliente escribe su N° de orden y el email de la compra; le llega un código de constancia (AR-0001…) y a vos un aviso. Lo gestionás en el panel, en **Arrepentimientos**. Los gastos de devolución los paga el vendedor.

**Efectivo.** No se pide online: solo en el local, sujeto a stock y sin reservas.

---

## Puesta en marcha

Hacé las partes en orden. Necesitás cuentas en Cloudflare, GitHub, Resend y Mercado Pago Developers, y la clave fiscal del titular para NIC Argentina y ARCA.

### PARTE 1 — El Worker en Cloudflare (conectado a GitHub)
1. **Base de datos:** **Storage & Databases** → **D1 SQL Database** → **Create** → `checkpoint`. Su *Database ID* va en `wrangler.toml`, y ya está cargado: `368bea7e-536b-4855-b5de-f3aed1d75fb4`. No corras nada en la consola: las tablas se crean solas.
2. **Fotos y videos (R2):** **R2 Object Storage**. Te pide una tarjeta, pero no cobra dentro del plan gratis (10 GB). **Create bucket** → `checkpoint-media`. No actives el acceso público.
3. **Conectar el repo:** **Workers & Pages** → **Create** → **Import a repository** → conectá GitHub con acceso **solo** al repo `checkpoint` → elegí el repo → nombre `checkpoint`, comando `npx wrangler deploy` → **Deploy**.
4. **No agregues bindings a mano** (Settings → Bindings): la base, el bucket y la limpieza automática de cada 15 minutos vienen en `wrangler.toml`.

**Control:** `https://checkpoint.ewielcrack.workers.dev/stock` tiene que responder `{"ok":true,"stock":{}}`.

### PARTE 2 — La página y el dominio
`docs/CNAME` dice `kioscocheckpoint.com.ar`, así que GitHub manda todas las visitas al dominio. La página se ve recién cuando el dominio apunta a GitHub.

1. **Subí el repo:** **Add file** → **Upload files** → arrastrá todo lo que hay adentro de la carpeta `checkpoint` del zip → **Commit changes**. Para actualizar un archivo suelto, entrá a su carpeta (`docs` o `src`) y subilo ahí: reemplaza al anterior.
2. **GitHub Pages:** **Settings** → **Pages** → *Deploy from a branch* → branch `main`, carpeta **`/docs`** → **Save**.
3. **Dominio en Cloudflare:** **Add a domain** → `kioscocheckpoint.com.ar` → plan **Free**. En [nic.ar](https://nic.ar), con la clave fiscal del titular, delegá el dominio a los dos *nameservers* que te da Cloudflare.
4. **DNS en Cloudflare**, todos con la nube gris (**DNS only**):
   - cuatro registros `A` para `@`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153` y `185.199.111.153`;
   - un `CNAME` de `www` a `losangelitos25.github.io`.
5. Cuando Cloudflare diga **Active** y GitHub verifique el dominio, tildá **Enforce HTTPS** en *Pages*. GitHub primero tiene que emitir el certificado, y eso puede tardar hasta 24 horas: si la casilla no te deja, esperá. Si al día siguiente sigue igual, borrá el dominio en *Custom domain*, guardá y volvé a escribirlo.
6. **Dirección del Worker:** en GitHub, editá `wrangler.toml` y sacale el `# ` a las tres líneas de `[[routes]]` (`pattern = "api.kioscocheckpoint.com.ar"`, `custom_domain = true`) → **Commit changes**. Cloudflare vuelve a publicar y crea solo el registro DNS de `api`: no lo cargues a mano. Si ya existe un registro `api` en el DNS, borralo antes. La página ya trae esta dirección escrita. ✓ Hecho.

**Control:** abrí `https://api.kioscocheckpoint.com.ar/salud`. Tenés que ver `"db":true` y `"media":true`.

### PARTE 3 — Mails y captcha
1. **Resend:** **Domains** → **Add Domain** → `kioscocheckpoint.com.ar` → cargá en Cloudflare los registros que te pide → esperá a que diga **Verified**. Después, **API Keys** → **Create API Key** (*Sending access*).
2. **Turnstile:** en Cloudflare → **Turnstile** → **Add widget**. Nombre `Checkpoint`, hostnames `kioscocheckpoint.com.ar` y `www.kioscocheckpoint.com.ar`, modo **Managed**. Guardá la **Site Key** para el panel; la **Secret Key** va en la Parte 5.

### PARTE 4 — Mercado Pago (producción)
1. [mercadopago.com.ar/developers](https://www.mercadopago.com.ar/developers) → **Tus integraciones** → **Crear aplicación** → *Pagos online* → **Checkout Pro**. Usá la cuenta del kiosco: es la que cobra.
2. **Credenciales de producción.** Si te pide activarlas, completá el rubro y el sitio `https://kioscocheckpoint.com.ar`. Copiá el **Access Token** (`APP_USR-…`).
3. **Configuración de la aplicación:** producto **Checkout Pro**, API **de Preferencias**. Dejá vacía la URL de OAuth. Si la aplicación venía de una página anterior, en **Webhooks** borrá la dirección vieja o cambiala por `https://api.kioscocheckpoint.com.ar/webhook` (evento *Pagos*).

No hace falta configurar webhooks ni direcciones de vuelta: el Worker se los manda a Mercado Pago en cada pago.

### PARTE 5 — Variables del Worker
Worker → **Settings** → **Variables and Secrets** → **Add**:

| Nombre | Tipo | Valor |
|---|---|---|
| `ADMIN_PASSWORD` | Secret | Contraseña del panel: 16 caracteres o más, que no uses en otro lado |
| `MP_ACCESS_TOKEN` | Secret | El Access Token de Mercado Pago |
| `RESEND_API_KEY` | Secret | La API key de Resend |
| `TURNSTILE_SECRET` | Secret | La Secret Key de Turnstile |
| `ALLOWED_ORIGIN` | Text | `https://kioscocheckpoint.com.ar,https://www.kioscocheckpoint.com.ar` |
| `MAIL_FROM` | Text | `Kiosco Checkpoint <pedidos@kioscocheckpoint.com.ar>` |
| `MAIL_OWNER` | Text | Tu mail, donde te llegan los avisos |
| `ALIAS` | Text | Opcional. Si lo cargás, manda sobre el alias del panel en los mails |
| `RETIRO_TEXTO` | Text | `Víctor Martínez 53, Caballito. Lunes a sábado de 10 a 21 hs` |

**Control:** en `https://api.kioscocheckpoint.com.ar/salud`, todos los valores tienen que dar `true`.

### PARTE 6 — Primer ingreso al panel
1. Abrí `https://kioscocheckpoint.com.ar` y tocá **5 veces seguidas** la zona vacía debajo de «© Kiosco Checkpoint».
2. Escribí tu `ADMIN_PASSWORD`.
3. En **Ajustes → Seguridad**, pegá la **Site Key** de Turnstile. En **Mercado Pago**, tocá **Probar Mercado Pago y el Worker** (todos los ítems con ✓).
4. En **Emails**, tocá **Enviarme** en cualquiera de los mails: te tiene que llegar a `MAIL_OWNER`.
5. Completá lo que el panel marca como faltante. El **alias** va en **Ajustes → Tu comercio**: sale en un recuadro con botón para copiar al elegir Transferencia, en la pantalla de pedido recibido y en los mails. No hace falta escribirlo en el texto del medio de pago. Después, el email de contacto y el link de Data Fiscal. Cargá también zonas, productos, precios, fotos y videos.
6. Tocá **Guardar y publicar**. **Hasta que lo hagas, la tienda no acepta pedidos**: es a propósito, para que los precios salgan siempre de Cloudflare.
7. En **Precios & Stock**, cargá las cantidades y tocá **Guardar stock**.

Desde ahí, cada cambio se publica con **Guardar y publicar**, sin tocar GitHub. El botón está fijo abajo a la derecha del panel, así no tenés que bajar hasta el final.

Las pestañas del panel están explicadas más abajo, en **El panel: pestañas**.

### PARTE 7 — Prueba con plata real
1. Creá un producto `Prueba` con un precio bajo y publicá.
2. Otra persona lo compra desde su cuenta de Mercado Pago, con retiro en el kiosco (MP no te deja pagarte a vos mismo). En el panel tiene que quedar **Confirmado** solo.
3. Devolvé el pago desde tu cuenta de Mercado Pago. El pedido pasa a **REVISAR** y te llega un aviso. Cancelalo.
4. Hacé un pedido por transferencia y cancelalo: el stock tiene que volver.
5. Borrá el producto `Prueba` y publicá.

### PARTE 8 — Data Fiscal
En ARCA, con clave fiscal → **Formulario 960/D** → generación para sitios web → `https://kioscocheckpoint.com.ar`. Pegá el link del QR en el panel, caja **Datos legales**, y tocá **Guardar y publicar**. En el pie de la página aparece el botón «Data Fiscal (ARCA)».

---

## El panel: pestañas
Entrás tocando 5 veces la zona vacía debajo de «© Kiosco Checkpoint» y escribiendo tu `ADMIN_PASSWORD`. En la compu las pestañas están a la izquierda; en el celular, en una barra arriba que se desliza de costado. Los botones **↑** y **↓** de la derecha te llevan arriba o al fondo de la pestaña. **Guardar y publicar** aparece fijo en las pestañas que cambian la tienda: Precios & Stock, Portada & Promos, Envíos, Mercado Pago y Ajustes.

| Pestaña | Para qué |
|---|---|
| **Precios & Stock** | Cada producto es una tarjeta con su foto, precio, cantidad de fotos y videos, colores y el stock disponible ahora (vacío = sin límite; se guarda con **Guardar stock**). **Editar producto** abre cuatro pasos: **1. Fotos y videos** (hasta 8 fotos y 3 videos o links de YouTube; se ordenan **arrastrando desde ⠿** o con ◀ ★ ▶; el primero es el que se ve grande; cada foto tiene **Ajustar** para encuadrarla y un **Color** para asociarla), **2. Nombre y descripción**, **3. Precio** (y precios por cantidad) y **4. Colores**. Abajo: **Hacer artículo principal**, **Duplicar** y **Borrar** |
| **Portada & Promos** | Lo primero que ve el cliente, en este orden: **portada** (foto grande con título, texto y botón opcionales), **promos** (productos marcados como promo, con el precio de antes tachado y el % de descuento) y **artículo principal** (el producto grande). Cada foto se encuadra arrastrándola dentro del recuadro y con el zoom, y la vista previa muestra cómo queda en el celular, en la compu y en el catálogo |
| **Diseño** | La apariencia general: letra de los títulos (6 opciones), cómo se ven las fotos y brillo neón. Tiene atajos a lo que se edita en la página: logo, franja de avisos, catálogo y categorías |
| **Cupones** | Crear, editar, pausar y borrar cupones, copiar su link y ver usos y ventas de cada uno |
| **Dashboard** | Ventas de hoy, de los últimos 7 días y del mes, ticket promedio, gastos y resultado del mes (ventas − gastos), lo que hay para hacer, ventas de los últimos 14 días, lo más vendido y lo cobrado por medio de pago |
| **Historial** | **Pedidos cerrados** (entregados, cancelados y vencidos), con buscador por N°, nombre, email o teléfono. **Movimientos de stock**: cada entrada y salida, con motivo, pedido y lo que quedó |
| **Pedidos** | Los pedidos activos, con 🏪 retiro, 🛵 moto o 📦 correo. El número en amarillo al lado de la pestaña es la cantidad de pendientes y a revisar. Desde acá cambiás el estado, confirmás el costo del envío, guardás la factura o cancelás |
| **Arrepentimientos** | Las solicitudes, con su código y si están dentro de los 10 días |
| **Envíos** | Tres cajas: retiro en el local, moto AMBA (zonas con precio aproximado y «Otra zona») y correo (texto y WhatsApp donde llegan esas compras) |
| **Mercado Pago** | Cobro automático, cuotas, **Probar Mercado Pago y el Worker** (revisa todo, pide un link de prueba sin cobrar y, si falla, te muestra el motivo exacto) y las formas de pago con su descuento |
| **Emails** | **Ver y probar cada mail**: los 14 mails (pedido recibido por transferencia, por MP, por correo, confirmado, armado, listo, despachado, envío confirmado, entregado, cancelado, factura, arrepentimiento y el aviso para vos) con un pedido de ejemplo. **Ver** lo muestra en el panel y **Enviarme** te lo manda a tu mail con [PRUEBA]. No se crea ningún pedido. **Mensajes de WhatsApp**: cómo le queda escrito el mensaje al cliente (compra por correo, comprobante de transferencia y burbuja de consultas), con **Abrir en WhatsApp**. Abajo, los mails que salieron y si fallaron |
| **Notif. Push** | Aviso al celular con la app gratis **ntfy** (ver abajo). 🔕 en la pestaña quiere decir que está apagado |
| **Gastos** | Cargás gastos (fecha, monto, categoría, detalle) y ves el total del mes por categoría. Se descuentan en el Dashboard |
| **Ajustes** | Tu comercio (con el **alias**), burbuja de WhatsApp, carrito, datos legales, captcha y copias de seguridad |

Arriba de todas las pestañas aparece en naranja lo que falta completar, con un toque que te lleva a Ajustes.

**Notificaciones al celular:**
1. En **Notif. Push** tocá **Activar notificaciones**. Se genera un tema privado (`checkpoint-…`).
2. Instalá la app **ntfy** (App Store o Google Play), tocá **+** y escribí ese tema exacto.
3. Tocá **Mandar aviso de prueba**: te tiene que sonar el celular.
4. Elegí qué querés que te avise: pedido nuevo, pago aprobado, pedido para revisar o arrepentimiento.

El tema funciona como una contraseña: no lo compartas. Si se filtra, tocá **Cambiar tema** y volvé a suscribirte. Los avisos no llevan los datos completos del cliente.

**Burbuja de WhatsApp:** la tienda muestra una nube verde flotando abajo a la derecha («¿Consultas?») que abre un chat al `5491158534555` con el mensaje «¡Hola Kiosco Checkpoint! 👋 Tengo una consulta:». Cuando aparece la barra del carrito, la burbuja sube para no taparla. El número, el mensaje y si se muestra o no se cambian en **Ajustes → Burbuja de WhatsApp**.

**Menú de la tienda:** arriba están **Promos**, **Productos ▾** (todos los productos con foto y precio; tocás uno y te lleva) y **Ayuda ▾** (cómo comprar, envíos y retiro, términos, privacidad y datos del vendedor). En el celular se abre con ☰. Abajo a la izquierda aparecen **↑** (ir arriba de todo) y **↓** (ir al fondo).

**Ver el producto en grande:** al pasar el mouse por una foto aparece la siguiente (y cuántas hay), y el cursor cambia a «tocable». Al tocarla se abre el visor: todas las fotos y videos en el orden que elegiste en el panel, con flechas, miniaturas, deslizar con el dedo en el celu, descripción, precio, colores y el **− 1 +**. En el panel, cada producto tiene **👁 Ver cómo lo ve el cliente** para revisar el orden antes de publicar.

**Edición de a uno:** solo un panel por vez puede cambiar cosas. Si abrís el panel en otra compu, celular o perfil mientras alguien está editando, entra en **solo lectura** (aviso violeta): podés mirar todo pero no publicar ni guardar stock. Si el otro se olvidó el panel abierto, tocás **Tomar el control** y el otro pasa a solo lectura en menos de 20 segundos. Al tocar **Salir del panel** o cerrar la pestaña, el lugar se libera; si una compu se apaga, se libera solo a los 75 segundos.

**Borrador automático:** cada 15 segundos, si cambiaste algo, se guarda un borrador en el Worker (y en el navegador) sin publicar. Arriba del panel ves el estado: «✓ Todo publicado», «💾 Borrador guardado 20:41 · falta publicar». Si abrís el panel en otro lado y hay un borrador sin publicar, te aparece **Recuperar y seguir editando** o **Descartar**. Lo que se ve en la tienda sigue siendo solo lo que publicás.

**Vista previa:** el botón **👁 Vista previa** de arriba del panel muestra la tienda con tus cambios sin publicar, en compu o en celu, y se actualiza sola mientras editás. Desde ahí también podés publicar.

**Tamaño de cada producto y fotos:** en **Portada & Promos**, tocá el producto y elegí el tamaño (1 lugar, 2 a lo ancho, 4 lugares o 3 a lo alto), o estirá su esquina. En **Diseño** elegís cómo se ven las fotos: **cuadradas y enteras** (sin recortar, viene así), cuadradas llenando el recuadro, o como antes.

**Dos paneles abiertos a la vez:** nunca se pisa nada. Cada publicación lleva la versión sobre la que editaste; si mientras tanto otro panel publicó, el Worker la rechaza y el panel te muestra un aviso naranja con **Recargar con lo último**. Si los dos paneles están en la misma compu, el aviso llega al instante; si están en otro dispositivo, en menos de 20 segundos. El stock funciona igual: si un producto cambió mientras editabas (otra pestaña o una venta), no lo toca y te muestra el valor actual.

**Carga rápida:** el navegador de cada cliente guarda lo último publicado y lo muestra al instante; después lo confirma con el Worker. En la primera visita, la página espera lo publicado en lugar de mostrar los productos de ejemplo del index.

**Cantidad en cada producto:** apenas el cliente agrega un producto, el botón se convierte en **− 1 +** para sumar o restar sin abrir el carrito (con 1, el − es un 🗑). Si el producto tiene colores, la cantidad es la del color elegido, y abajo dice cuántos lleva de cada color.

**Video destacado:** en **Portada & Promos → 4. Video destacado** subís un video (o pegás un link de YouTube) que aparece entre los productos del catálogo, por defecto al 75%. Elegís el tamaño: **1 lugar**, **2 a lo ancho**, **4 lugares (2×2)** o **3 a lo alto**; los productos se corren para hacerle lugar. Arranca solo, sin sonido y en loop cuando el cliente llega ahí. Opcional: un texto encima y un botón que lleva a un producto.

**Foto por color:** si a una foto le ponés un color (por ejemplo, Azul), cuando el cliente toca ese color se muestra esa foto, y en el carrito aparece esa foto con «Color: Azul».

**Otros datos útiles:**
- Videos: hasta 60 MB, mejor en MP4 (los `.mov` del iPhone pueden no verse en Android), o un link de YouTube.
- Precios por cantidad: `3:4000, 6:3600` significa desde 3 unidades a $4.000 c/u y desde 6 a $3.600 c/u.
- **Promos:** los productos en promo aparecen solo en esa sección. Se cobra el «precio ahora», y el «precio antes» es solo visual: tiene que ser un precio anterior real, porque inflarlo puede ser publicidad engañosa.
- **REVISAR** (en rojo): el monto no coincide, hubo devolución, contracargo o reclamo en Mercado Pago, o el pago llegó con la reserva vencida. No entregues sin mirarlo en MP.
- Copias: **Ajustes → Guardar y copias**. **Descargar pedidos (Excel)** es para tu contador; la **Copia de seguridad completa** incluye pedidos, stock, movimientos, gastos y configuración, y conviene guardarla una vez por semana fuera de la compu.

## Acomodar la página (Portada & Promos)

- Se ve la página real, con su diseño, adentro de un marco de celular o de compu. Los bloques y los productos se mueven como las apps del celular: con el mouse, arrastrando; con el dedo, manteniendo apretado.
- **⤡** cambia el tamaño, **−** saca un bloque (queda arriba con un **+** para volver a ponerlo) y tocar una parte muestra solo sus opciones.
- Soltar un producto sobre el artículo grande lo hace principal; sobre Promos, lo pasa a promo; desde Promos al catálogo, lo saca.
- **↶ Deshacer** vuelve atrás los movimientos. El orden y los tamaños son los mismos en celular y compu. Nada cambia en la tienda hasta **Guardar y publicar**.

## Bloques: agregar lo que quieras, donde quieras

En **Portada & Promos → Secciones** están los carteles, videos, textos, burbujas, filas de productos, categorías y preguntas. No hay límite de cantidad.

- **Tocar una sección no agrega nada:** muestra la lista de los que ya tenés, con su foto, su nombre y en qué parte de la página están. Cada tipo tiene un color.
- **En la vista de la página** se marcan con ese color y el mismo número de la lista, y el resto se atenúa.
- **Desde la lista:** tocá uno para editarlo, 👁 para ocultarlo o mostrarlo y 🗑 para borrarlo.
- **Agregar:** elegís «Dónde va el nuevo» y tocás **+ Agregar**.
- **Partes fijas** (portada, promos, retiro…): las que están ocultas se muestran con **+ Mostrar en la página**, no al tocarlas.

- **Varios juntos:** al subir fotos o videos se pueden elegir varios; se crea un bloque por archivo. Cada video hasta 60 MB, mejor MP4.
- **Dónde van:** se arrastran a cualquier parte, también entre los productos.
- **Tamaño:** desde la esquina **⤡**. En la página: entero, mitad o un tercio. Entre productos: 1, 2, 3 o 4 lugares.
- **Botones:** pueden llevar a un producto, una categoría, el catálogo, WhatsApp, la info de envíos o un link.
- **Categorías:** se crean, renombran y ordenan ahí mismo, y se tildan los productos de cada una.
- **Textos fijos:** el título del catálogo, las etiquetas y la burbuja de precio por cantidad se apagan en **Catálogo**.
- Se guardan en la configuración (`bloques`); los de la página, además, en `diseno.orden` como `b:id`; los que van entre productos llevan `en: 'grid'` e `idx`.

## Etiquetas, avisos y links

- **NUEVO** dura 30 días desde que se carga el producto. **MÁS VENDIDO** sale de las ventas pagadas de los últimos 90 días (3 unidades o más, los 3 primeros; lo recalcula el cron). **ÚLTIMAS** aparece con 4 unidades o menos. **OFERTA**, al cargar un «Precio antes» más alto. Se configura en Catálogo.
- **Queda poco stock:** aviso al celular cuando un producto baja al límite (4), si las notificaciones están activadas.
- **Aviso importante** por producto (por ejemplo, «No incluye pilas AA»): se ve en la ficha y en el carrito.
- **Precios raros:** el panel avisa antes de publicar si un precio por cantidad es menor a la mitad del normal, si no hay precio o si se vende por debajo del costo.
- **Carrito:** queda guardado 30 días en el navegador del cliente.
- **Compartir:** cada ficha tiene su link (`api…/p/ID`), que en WhatsApp muestra foto y precio y lleva a la tienda.

## Cómo está ordenado el panel

| Menú | Adentro |
| --- | --- |
| Inicio | Dashboard · Gastos |
| Productos | Precios & Stock · Cupones |
| Pedidos | Pedidos (activos e historial) · Arrepentimientos |
| Mi página | Portada & Promos · Diseño |
| Cobros y envíos | Mercado Pago · Envíos |
| Avisos | Emails · Notif. Push |
| Historial y reportes | Todos los cambios · Reportes de problemas |
| Ajustes | Comercio, burbuja de WhatsApp, carrito, legales y copias |

## Precios & Stock

Cada producto ocupa una línea, con precio y stock para cambiar ahí mismo. Al tocarlo se abre lo demás en menús: fotos, descripción, costo y margen, colores y relacionados. Se abre de a uno.

- **+ Agregar productos:** elegís varias fotos juntas y se arma una fila por cada una. Completás nombre y precio y los agregás todos. Las filas sin terminar no se pierden si se recarga.
- **Varios a la vez:** tildá productos para subir o bajar precios en %, cargar stock, ponerles categoría, ocultarlos o volver a mostrarlos. Se puede deshacer antes de publicar.
- **Categorías:** se crean, renombran, ordenan y borran desde el recuadro **Categorías**, o desde cada producto.
- **Sin stock cargado:** el producto figura **agotado** (también lo controla el Worker). Se cambia en «Si no cargo el stock». Los «A pedido» se venden igual.
- **Oculto:** no se ve ni se puede comprar, pero no se borra.

## Pedidos

**Activos** e **Historial de pedidos** (entregados, cancelados y vencidos), con buscador. Cada uno tiene las fotos de lo que compró, WhatsApp con el mensaje escrito según el estado, Imprimir y su propio historial.

## Historial y reportes

**Todos los cambios:** precios, fotos, textos, colores, stock, categorías, diseño, ajustes, cupones, costos, gastos, ventas y estados de cada pedido, con fecha, versión y el valor anterior. Los nombres son enlaces: un producto lleva a su lugar en Precios & Stock y `#CP-0004` lleva al pedido. Se filtra, se busca y se baja en Excel.

- **Volver atrás** recupera el valor anterior: queda en el borrador hasta **Guardar y publicar**. Costos, cupones y gastos vuelven al instante. El stock y los pedidos no se vuelven atrás desde acá.
- Las ventas y los movimientos de stock figuran desde siempre; el resto, desde que se actualizó el Worker. Se guarda 2 años.

**Reportes de problemas:** mails que no salieron, pagos con problemas, compras frenadas por falta de stock, errores de la página en el celular de un cliente (sin datos personales) y contraseñas mal puestas. Si algo se repite, suma en la misma línea.

## Para revisar en tu tienda

En **Dashboard**, arriba de todo, el panel avisa lo que se contradice o falta: carteles que prometen envíos con los envíos apagados, dos WhatsApp distintos, nombres repetidos, productos sin foto, descripción, stock o categoría, y stocks muy altos. Cada aviso tiene un botón que te lleva a corregirlo; la ✕ lo descarta en ese navegador.

**Comodidad para el cliente:**

- El color del kiosco (Ajustes) puede ser oscuro: las letras se aclaran solas para que se lean, y el texto del botón pasa a blanco o negro según convenga.
- La burbuja de WhatsApp se achica a un ícono al bajar (Ajustes → Burbuja de WhatsApp).
- Las fotos que no son cuadradas se completan con la misma foto difuminada (Diseño → Fotos de los productos).
- Si un producto tiene un solo color, ya viene elegido.

## Carrusel 3D

**Mi página → Portada & Promos → Carruseles 3D.** El panel se divide en cinco menús y se puede minimizar entero.

- **Productos:** arriba están los que ya muestra (se ordenan con ▲ ▼ y se sacan con ✕) y abajo todos los demás. Al tocar **+ Agregar**, el 3D **se hace solo con la foto que ya tiene el producto**: se le saca el fondo y se le da volumen. También puede mostrar todos los que tienen 3D o una categoría entera. Máximo 16 por carrusel.
- **Crear uno por cada categoría:** arma un carrusel por categoría, con el estilo del primero, y hace el 3D de lo que falte.
- **Estilo:** ocho estilos listos (abanico, anillo, vitrina, plataforma, cinta, degradado, atardecer y blanco).
- **Fondo y luz**, **Título, datos y botón** y **Movimiento y tamaño:** los ajustes finos.

En **✏️ Editar 3D**, de cada producto:

- **Borrar partes:** una goma para sacar la mano o restos del fondo.
- **Usar otra de sus fotos** o **Subir otra foto**.
- **Es redondo:** para vasos, botellas y pelotas (se marca solo por el nombre).
- **Colores:** se elige qué foto es cada color. El cliente toca el color en el carrusel, cambia el objeto y lo agrega al carrito.

El recorte lo hace un modelo chico que corre en tu navegador (carpeta `docs/ia/`, unos 20 MB; solo la baja el panel, nunca los clientes). Las fotos con fondo blanco o liso salen casi perfectas; con la mano, puede quedar un pedazo para borrar. El dorso es el espejo del frente. En un equipo sin 3D se ven las fotos en fila.

Licencias: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT) y [U²-Net](https://github.com/xuebinqin/U-2-Net) (Apache 2.0).

## Fotos de los productos

- En la ficha, la foto se ve siempre **entera**. En la lista se puede mover, achicar o agrandar con **Ajustar → Tamaño**.
- Si la foto tiene fondo blanco o liso, el recuadro toma ese color y no se nota el borde.

## Cupones de descuento

Pestaña **Cupones** del panel. Se guardan al instante, sin publicar.

- **Qué elegís en cada uno:** código, porcentaje o monto fijo, compra mínima, vencimiento, usos totales, una sola vez por cliente (según su email) y si se suma al descuento por transferencia.
- **Editar, pausar o borrar** cuando quieras. Los pedidos que ya lo usaron no cambian.
- **Copiar link:** da un link como `kioscocheckpoint.com.ar/?cupon=INSTA10`. Quien entra por ahí ya tiene el descuento puesto. Con un código distinto por publicidad (`INSTA10`, `TIKTOK10`), en cada tarjeta ves cuántas ventas pagadas trajo cada una.
- **Aviso de pérdida:** en los cupones de porcentaje, si el producto tiene costo cargado, avisa cuando el descuento lo deja por debajo del costo. Compara con el precio por unidad, no con los precios por cantidad.
- El cliente ve «¿Tenés un cupón?» en el carrito solo si hay alguno activo. Entra uno por pedido.
- El descuento aparece en el carrito, el resumen, WhatsApp, los mails, el pedido del panel y la planilla.
- Un pedido cancelado o vencido devuelve el uso. El tope es 90% de los productos.
- Los códigos no están en la configuración pública y el descuento se calcula en el Worker. «Una vez por cliente» se controla por email: alguien con otro email puede volver a usarlo.

## También te puede gustar

Aparece en la ficha de cada producto y en el carrito, con un botón para sumarlo. Sale solo según el nombre, la categoría, las ventas y el precio. Nunca muestra agotados ni lo que ya está en el carrito. Para elegirlos vos: **Precios & Stock → Editar → 5**. Se apaga en **Portada & Promos → Catálogo**.

## Avisame cuando haya

- En los productos **agotados** el cliente deja su email y recibe **un solo mail** cuando se puede comprar.
- **Próximo lanzamiento:** en **Editar → 3 → Disponibilidad**. Se ve con «🚀 Próximamente», no se puede comprar y junta interesados. Cuando llegue, cargá el stock y pasalo a «En mano».
- El aviso sale al cargar stock, al publicar y cada 15 minutos. Va por orden de anotación, a 3 personas por unidad disponible en cada vuelta, con un máximo de 60 mails por día. No reserva unidades.
- Los interesados se ven arriba de todo en **Precios & Stock**. Los emails se borran 30 días después del aviso, o al año.
- El mail se puede ver y probar en **Emails**.

## Cuándo se descuenta el stock

- Tener algo en el carrito **no** lo reserva. Se descuenta cuando el cliente elige el pago y toca confirmar.
- Si dos personas quieren la última unidad, se la lleva la que confirma primero. La otra ve un aviso. El stock nunca baja de 0.
- Si el pedido vence sin pago o se cancela, las unidades vuelven solas.
- Casillero vacío = sin límite. Para marcarlo agotado, poné 0.
- Lo que escribís en Stock queda anotado en ese navegador hasta que se guarda. Si recargás sin publicar, vuelve a aparecer al abrir el panel. En la tienda cambia recién con **Guardar y publicar**.

## Buscador

Ignora acentos y mayúsculas, acepta las palabras en cualquier orden y perdona errores («burvujero», «pitsola»). También busca en categoría, etiqueta, colores y descripción. Mientras escriben, muestra hasta 5 productos con foto y precio, y las categorías que coinciden. Se prende o apaga en **Portada & Promos → Catálogo**.

## Dónde se edita cada cosa

Cada cosa tiene un solo lugar:

| Qué | Dónde |
|---|---|
| Orden, tamaños, portada, promos, videos, carteles, franja de avisos, cartel de retiro, logo, título y columnas del catálogo, categorías | **Portada & Promos** (tocando la parte) |
| Letra, estilo de las fotos y neón | **Diseño** |
| Nombre, fotos, colores, costo, precio, stock y precio por cantidad | **Precios & Stock** |
| Qué entregas ofrecés (retiro, moto, correo), zonas, precios de envío y plazos | **Envíos** |
| Descuento por forma de pago | **Mercado Pago** |
| Códigos de descuento | **Cupones** |

- Para mover algo sin arrastrar: tocalo y usá **▲ Subir / ▼ Bajar**.
- El antiguo «video destacado» ahora es un bloque de video más. Si tenías uno, se convierte solo y queda en el mismo lugar.
- **Guardar y publicar** también guarda el stock. **Guardar solo el stock** sirve para corregir cantidades sin publicar otros cambios que estés preparando.

## Guardar y publicar

- La barra de arriba está siempre a la vista: número de versión, fecha de la última publicación, si falta publicar algo, vista previa y **Guardar y publicar**.
- Un solo toque guarda todo, incluido el stock que hayas cambiado. Los toques repetidos no hacen nada, y si se corta internet justo al publicar, el panel revisa si llegó a publicarse.

## Zonas de entrega

- Envíos → 2. Cuatro zonas, cada una con su precio aproximado y sus partidos con códigos postales (`Partido: 1870, 1871-1875`). Todo se edita ahí.
- El cliente escribe su código postal y la zona sale sola. Si el código es de dos partidos (por ejemplo 1623: Tigre y Maschwitz), elige cuál.
- Códigos: anexo de ANSES para el AMBA y listados públicos de CPA. Los partidos que el mapa divide en norte/sur/centro dentro de una misma zona (La Matanza, La Plata) van juntos.

## Velocidad y seguridad de los datos

- Los mails y avisos al celular salen después de contestarle al cliente. El Worker hace menos viajes a la base en cada pedido.
- Webhook: si Mercado Pago no responde, el Worker contesta 500 a propósito para que MP reintente. Los avisos repetidos del mismo pago se procesan una sola vez.
- Cancelar con devolución: primero se devuelve la plata; si MP la rechaza, el pedido y el stock quedan como estaban.
- Reintentar una compra después de un corte devuelve el mismo pedido (columna `clave`).

## Costos, margen y ganancia (privado)

- Se cargan en **Precios & Stock → Editar producto → 3**. El margen se calcula **sobre el costo**: `precio = costo × (1 + margen / 100)`.
- Precio y margen están siempre vinculados: si cambiás uno, cambia el otro. El margen no se guarda en ningún lado, se calcula; por eso no se pueden desvincular.
- Si cambia el costo, el precio queda igual y se recalcula el margen. Un botón permite mover el precio para mantener el margen anterior.
- Los costos se guardan solos en D1 (clave privada `costos`), **fuera de la configuración publicada**, que es pública. El precio, en cambio, necesita **Guardar y publicar**.
- Cada pedido guarda el costo del día de la venta. El Dashboard muestra la ganancia estimada del mes: cobrado − costo − comisión de Mercado Pago (el % lo cargás vos). No descuenta los Gastos.

## Sin moto

**Solo retiro en el local:** en **Envíos**, arriba de todo, apagá «Envío por moto» y «Envío por correo» y publicá. Desaparecen del menú, la compra, la información y los términos. Se vuelven a prender desde ahí; al prender la moto, las zonas sin precio quedan en «acordar antes de cobrar».

Envíos → 2 → apagar «Activado». Quedan retiro y correo, y el correo pasa a decir «todo el país». En Envíos → retiro se puede aceptar que retire otra persona o un cadete con el N° de orden.

## Logística: cómo arrancar con pocos pedidos

**Regla de oro: nadie paga sin saber cuánto sale el envío y cuándo llega.**

1. **Retiro en el kiosco** como opción principal: no cuesta nada y el cliente ve el producto.
2. **Moto con días fijos.** Muchas mensajerías piden un mínimo por día (vimos 3 y 5 en diciembre de 2026). Juntá los pedidos y despachá, por ejemplo, martes y viernes. Avisalo en el texto de Envíos → 2. El urgente va por app, pagado por el cliente; fijate el límite de valor y que el contenido suele no estar asegurado.
3. **Precio por zona fijo, con margen.** Tarifa de la mensajería + recargo por bulto grande, redondeado para arriba. Una zona con precio cargado se paga online; una zona sin precio conviene dejarla con «acordar el envío ANTES de cobrar» activado.
4. **Correo de a un paquete.** Se paga por etiqueta. Cotizá con peso y medidas reales de cada caja, pasale el precio al cliente por WhatsApp, cobrá todo junto y despachá.

**Rutina de cada pedido:**

| Momento | Qué hacer |
|---|---|
| Entra | Revisar que haya stock real. Si no hay, avisar en el día y ofrecer cambio o devolución |
| Pago acreditado | Confirmar pago (mirando la cuenta, no el comprobante) |
| Armado | Probar que funcione, foto o video del producto y de la caja cerrada, marcar Armado |
| Sale | Guardar el comprobante de la mensajería o cargar el N° de seguimiento |
| Llega | Marcar Entregado y cargar la factura |

**Si el cliente se arrepiente:** tiene 10 días corridos desde que lo recibe y la devolución la pagás vos. No importa el motivo. Guardá una parte de cada venta para esto.

**Si llega fallado:** la tienda dice que se cambia por otro igual y, si no hay, se devuelve la plata. La garantía legal de un producto nuevo es de 6 meses (Ley 24.240, art. 11) y no se puede achicar.

**Ojo:** el −10% de transferencia se aplica solo a los pedidos que se pagan por la página. En los que se cierran por WhatsApp, si querés darlo, lo descontás a mano.

## Los mails
Todos los mails salen del Worker por Resend, con el logo y el diseño negro y verde. Resend solo los entrega; no se configura nada ahí, salvo verificar el dominio.

| Cuándo | Al cliente | A vos (`MAIL_OWNER`) |
|---|---|---|
| Hace el pedido | Comprobante completo y cómo seguir (alias, MP, o WhatsApp si es por correo) | Comprobante y aclaraciones del cliente |
| Mercado Pago aprueba | "Pago confirmado" con comprobante | "Pago aprobado" (o ⚠️ REVISAR) |
| Confirmar pago / Armado / Listo / Despachado / Entregado | Un mail por cada estado (el de "listo" trae la fecha límite de retiro) | — |
| Confirmás el costo del envío o cargás la factura | Costo del envío (se paga aparte) o la factura | — |
| Cancelás | Aviso con el motivo | — |
| Arrepentimiento | Código de constancia AR-0001 | Aviso |
| Devolución o contracargo en MP | — | ⚠️ Revisar |

Todos aclaran: «Este mail es un comprobante de tu pedido, no una factura».

## Tus datos en la página
El pie muestra solo «© Kiosco Checkpoint», el WhatsApp y el horario. El cartel de retiro muestra la dirección del kiosco (se puede apagar). El nombre del titular, el CUIT y el domicilio aparecen en **Datos del vendedor**, **Términos** y **Privacidad**, cada uno a un toque. No se pueden esconder del todo: la Res. 270/2020 exige que el cliente pueda verlos antes de comprar, y ARCA pide el link de Data Fiscal en la página principal.

## Seguridad
**Lo cubre el sistema (probado):**
- **Precios:** los calcula Cloudflare con la tienda publicada, no el navegador. Si cambiaste un precio mientras alguien tenía el carrito armado, no se crea el pedido: se le muestra el total nuevo.
- **Mercado Pago:**
  - cada pago se verifica con tu token;
  - un pago no puede confirmar otro pedido;
  - si el monto no coincide, el pedido queda en REVISAR;
  - las devoluciones y los contracargos lo vuelven a REVISAR;
  - no hay Rapipago ni Pago Fácil, que se acreditan días después;
  - el link de pago vence a las 2 horas.
- **Bots y acaparamiento:** captcha, hasta 30 unidades por producto, hasta 2 pedidos sin pagar por email y hasta 6 pedidos por hora por conexión.
- **Panel:** 8 contraseñas mal desde la misma conexión la bloquean 15 minutos.
- **Archivos:** solo fotos y videos; no se puede subir HTML ni SVG.
- **Página:** tiene una política de seguridad (CSP) que limita desde dónde puede cargar cosas.
- **Claves:** viven solo en Cloudflare.

**Depende de vos:**
- Confirmá las transferencias viendo la plata en tu cuenta, nunca por una captura.
- Usá una contraseña de panel larga y única. Si se filtra, cambiala en Cloudflare.
- Si se filtra el token de Mercado Pago, renová las credenciales en MP y pegá el nuevo.
- Revisá el `CHECKLIST.md`, sobre todo el sello "S" de los juguetes y la facturación.

## Próximos pasos

- **Publicidad en Instagram y TikTok:** Google Analytics, Meta Pixel y TikTok Pixel. Hacen falta los ID de cada cuenta, abrir esos dominios en la CSP, un aviso de consentimiento y actualizar la política de privacidad.
- **Cuando haya ventas:** opiniones verificadas de compradores reales, recordatorio de carrito abandonado (con permiso del cliente) y suscripción por mail con baja en un clic.
- **Más adelante:** combos de productos distintos.
- **Descartado por ahora:** cambiar los colores (la identidad es el verde neón del logo) y lista de deseos.

## Si algo falla

| Síntoma | Qué mirar |
|---|---|
| La página no abre o da error de certificado | El dominio todavía no apunta a GitHub, o falta **Enforce HTTPS** (Parte 2) |
| El panel dice que entrás en modo local | El Worker no responde en `api.kioscocheckpoint.com.ar`: revisá las líneas `[[routes]]` de `wrangler.toml` (Parte 2, paso 6). Tocá **Cancelar** en la contraseña local: lo que cargues en modo local queda solo en tu navegador |
| "No se pudo conectar" | `ALLOWED_ORIGIN` no coincide con la dirección de la página |
| "La tienda todavía no está publicada" | Entrá al panel y tocá **Guardar y publicar** |
| "Falta la base (DB)" | El binding de D1 tiene que llamarse exactamente `DB` |
| No deja subir videos pesados | Falta el binding R2 `MEDIA` |
| "domain is not verified" en el mail de prueba | Verificá el dominio en Resend y revisá que `MAIL_FROM` lo use |
| "No pudimos verificar que no seas un robot" | La Site Key del panel y `TURNSTILE_SECRET` tienen que ser del mismo widget, y el widget tiene que tener tu dominio |
| "Demasiadas contraseñas incorrectas" | Esperá 15 minutos |
| Un pago llegó y el pedido no se confirmó | Cloudflare → Worker → **Logs**: buscá las líneas que empiezan con `PAGO` |
| "No pudimos abrir Mercado Pago" | En el panel, **Mercado Pago → Probar Mercado Pago y el Worker**: muestra el motivo exacto. El cliente también ve el detalle abajo del error y puede reintentar sin que se cree otro pedido. En Cloudflare → **Logs** está como `MP PREFERENCIA ERROR`. Causas comunes: el token pegado con un espacio de más, las credenciales de producción sin activar o un dato faltante en la cuenta de MP. El pedido queda reservado 2 horas y después libera el stock solo |
| La publicación del Worker falla | Cloudflare → Worker → **Deployments** → la última → **View build log** |
| Un video no se ve en Android | Es `.mov`: exportalo como MP4 y volvé a subirlo |

**Estado al 22/12/2026 (última versión subida a GitHub al 29/12):**

- **Andando:** Worker, base, R2, captcha, dominio, `api` y Mercado Pago (prueba de conexión OK con credenciales de producción).
- **Nuevo en esta versión:** formulario de compra completo, carrito editable en los tres pasos, cartel de retiro gratis, productos a pedido con plazo, datos de facturación, envío a sucursal, N° de seguimiento, tablero de tareas en Pedidos, opción de acordar el envío antes de cobrar y guía de logística.
- **Pendiente:** cargar precios en las zonas de moto, borrar los productos de ejemplo, diferenciar los dos productos con el mismo nombre, una compra real de prueba, verificar el dominio en Resend si todavía no se hizo, Enforce HTTPS y Data Fiscal.

**Si alguna vez cambia la dirección del Worker:** cargá la nueva en el panel (caja **Mercado Pago**) y tocá **Descargar index.html nuevo**. Después reemplazá `docs/index.html` en GitHub.
