# Kiosco Checkpoint — Tienda online

La tienda de **kioscocheckpoint.com.ar** es una sola página, en negro y verde, con un panel de administración escondido. Tiene:

- carrito en 3 pasos: carrito, tus datos y pago;
- pago por transferencia o con Mercado Pago (se confirma solo);
- número de orden y mails en cada estado del pedido;
- stock en vivo y zonas de envío con precio;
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
| `wrangler.toml` | Solo si desplegás con wrangler o conectás el repo a Cloudflare. Si pegás el código a mano, se ignora |
| `CHECKLIST.md` | Lo legal e impositivo que tenés que revisar antes de vender |
| `README.md` | Esta guía |

> **El repositorio es público: nunca subas claves.** Todas van en Cloudflare, en *Variables and Secrets*.
> La base de datos crea y actualiza sus tablas sola. Si actualizás el Worker, pegá la versión nueva encima: no perdés pedidos.

---

## Cómo funciona un pedido

1. **Carrito:** el cliente elige productos, colores y cantidades. Los precios por cantidad se aplican solos.
2. **Tus datos:** nombre, email, teléfono y cómo lo recibe. Si es envío, elige la zona y escribe la dirección.
3. **Pago:** elige el medio, ve el total, acepta los términos y pasa el captcha.
4. Se crea el **N° de orden** (CP-0001…) y se **reserva el stock**. Al cliente le llega un mail con el resumen y a vos un aviso de pedido nuevo.
5. **Transferencia:** el cliente transfiere y te manda el comprobante por WhatsApp (la página le da el botón). **Tocá Confirmar pago solo cuando veas la plata en tu cuenta.** Si no paga en 24 horas, la reserva vence y el stock vuelve solo.
6. **Mercado Pago:** cuando MP aprueba el pago, el pedido se confirma solo. Si no paga en 2 horas, el stock vuelve.
7. Desde el panel avanzás el pedido y al cliente le llega **un mail en cada cambio**:

| Estado | Botón | Mail al cliente |
|---|---|---|
| Pendiente | **Confirmar pago** | "Confirmamos tu pedido" |
| Confirmado | **Marcar Armado** | "Estamos armando tu pedido" |
| Armado | **Marcar Listo para retirar** o **Despachado** | "Listo para retirar", con la fecha límite, o "Despachamos tu pedido" |
| Listo o Despachado | **Marcar Entregado** | "¡Gracias por tu compra!", con la factura si la cargaste |
| Cualquiera antes de Entregado | **Cancelar y liberar stock** | "Cancelamos tu pedido", con el motivo que escribas |

El panel te avisa en verde si el mail salió, y en rojo con el motivo si no salió.

**Retiro en el kiosco.** El cliente tiene **72 horas hábiles** para retirar; se cuentan de lunes a sábado y el domingo no suma. Ejemplo: si lo marcás listo el viernes a las 15:00, puede retirar hasta el martes a las 15:00. Si se pasa, el pedido figura como **PLAZO DE RETIRO VENCIDO**, pero no se cancela solo: lo decidís vos.

**Envíos y zonas.** En el panel, caja **Envíos**, cargás una zona por renglón:
```
CABA: 3000
1er cordón Oeste: 4500
1er cordón Sur: 4500
2do cordón:
```
- **Con precio:** se suma al total. El cliente puede pagar por transferencia o con Mercado Pago.
- **Sin precio** (como "2do cordón:"): queda a cotizar. Solo se paga por transferencia, después de que cargás el costo con **Cargar envío** y al cliente le llega el total final.
- **«Otra zona»** está activada: acepta direcciones fuera de la lista, siempre a cotizar. Si no llegás, cancelás con el motivo.
- Si no cargás zonas, todos los envíos quedan a cotizar.

**Factura.** La emitís aparte. Pegás el N° o el link en **Guardar factura**: al cliente le llega por mail y también va en el mail de "Entregado".

**Arrepentimiento (10 días corridos).** El botón está debajo del logo y en el pie. El cliente escribe su N° de orden y el email de la compra; le llega un código de constancia (AR-0001…) y a vos un aviso. Lo gestionás en el panel, en **Arrepentimientos**. Los gastos de devolución los paga el vendedor.

**Efectivo.** No se pide online: solo en el local, sujeto a stock y sin reservas.

---

## Puesta en marcha

Hacé las partes en orden. Necesitás cuentas en Cloudflare, GitHub, Resend y Mercado Pago Developers, y la clave fiscal del titular para NIC Argentina y ARCA.

### PARTE 1 — El Worker en Cloudflare
1. En [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** → **Create** → **Hello World** → nombre `checkpoint` → **Deploy**.
2. **Edit code** → borrá todo → pegá el contenido de `src/index.js` → **Deploy**.
3. **Base de datos:** **Storage & Databases** → **D1 SQL Database** → **Create** → `checkpoint`. Después, en el Worker → **Settings** → **Bindings** → **Add** → **D1 database** → *Variable name* `DB` → base `checkpoint`.
4. **Fotos y videos (R2):** **R2 Object Storage**. Te pide una tarjeta, pero no cobra dentro del plan gratis (10 GB). **Create bucket** → `checkpoint-media`. Después, en el Worker → **Bindings** → **Add** → **R2 bucket** → *Variable name* `MEDIA`.
5. **Limpieza automática:** Worker → **Settings** → **Triggers** → **Cron Triggers** → `*/15 * * * *`.

### PARTE 2 — La página y el dominio
`docs/CNAME` dice `kioscocheckpoint.com.ar`, así que GitHub manda todas las visitas al dominio. La página se ve recién cuando el dominio apunta a GitHub.

1. **Subí el repo:** en GitHub, borrá los archivos viejos que ya no se usan (`schema.sql` y `upgrade-v1.sql`). Después **Add file** → **Upload files** → arrastrá todo lo que hay adentro de la carpeta `checkpoint` del zip → **Commit changes**.
2. **GitHub Pages:** **Settings** → **Pages** → *Deploy from a branch* → branch `main`, carpeta **`/docs`** → **Save**.
3. **Dominio en Cloudflare:** **Add a domain** → `kioscocheckpoint.com.ar` → plan **Free**. En [nic.ar](https://nic.ar), con la clave fiscal del titular, delegá el dominio a los dos *nameservers* que te da Cloudflare.
4. **DNS en Cloudflare**, todos con la nube gris (**DNS only**):
   - cuatro registros `A` para `@`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153` y `185.199.111.153`;
   - un `CNAME` de `www` a `losangelitos25.github.io`.
5. Cuando Cloudflare diga **Active** y GitHub verifique el dominio, tildá **Enforce HTTPS** en *Pages*.
6. **Dirección del Worker:** Worker → **Settings** → **Domains & Routes** → **Add** → **Custom Domain** → `api.kioscocheckpoint.com.ar`. Cloudflare crea solo el registro DNS: no lo cargues a mano. La página ya trae esta dirección escrita.

**Control:** abrí `https://api.kioscocheckpoint.com.ar/salud`. Tenés que ver `"db":true` y `"media":true`.

### PARTE 3 — Mails y captcha
1. **Resend:** **Domains** → **Add Domain** → `kioscocheckpoint.com.ar` → cargá en Cloudflare los registros que te pide → esperá a que diga **Verified**. Después, **API Keys** → **Create API Key** (*Sending access*).
2. **Turnstile:** en Cloudflare → **Turnstile** → **Add widget**. Nombre `Checkpoint`, hostnames `kioscocheckpoint.com.ar` y `www.kioscocheckpoint.com.ar`, modo **Managed**. Guardá la **Site Key** para el panel; la **Secret Key** va en la Parte 5.

### PARTE 4 — Mercado Pago (producción)
1. [mercadopago.com.ar/developers](https://www.mercadopago.com.ar/developers) → **Tus integraciones** → **Crear aplicación** → *Pagos online* → **Checkout Pro**. Usá la cuenta del kiosco: es la que cobra.
2. **Credenciales de producción.** Si te pide activarlas, completá el rubro y el sitio `https://kioscocheckpoint.com.ar`. Copiá el **Access Token** (`APP_USR-…`).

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
| `ALIAS` | Text | Tu alias para transferencias (sale en los mails) |
| `RETIRO_TEXTO` | Text | `Víctor Martínez 53, Caballito. Lunes a sábado de 10 a 21 hs` |

**Control:** en `https://api.kioscocheckpoint.com.ar/salud`, todos los valores tienen que dar `true`.

### PARTE 6 — Primer ingreso al panel
1. Abrí `https://kioscocheckpoint.com.ar` y tocá **5 veces seguidas** la zona vacía debajo de «© Kiosco Checkpoint».
2. Escribí tu `ADMIN_PASSWORD`.
3. En la caja **Mercado Pago**, pegá la **Site Key** de Turnstile en *Captcha anti-bots*. Tocá **Probar conexión**: todos los ítems tienen que tener ✓.
4. Tocá **Enviar mail de prueba**: te tiene que llegar a `MAIL_OWNER`.
5. Completá lo que el panel marca como faltante: email de contacto, alias en **Formas de pago → Transferencia** y link de Data Fiscal. Cargá también zonas, productos, precios, fotos y videos.
6. Tocá **Guardar y publicar**. **Hasta que lo hagas, la tienda no acepta pedidos**: es a propósito, para que los precios salgan siempre de Cloudflare.
7. En la caja **Stock**, cargá las cantidades y tocá **Guardar stock**.

Desde ahí, cada cambio se publica con **Guardar y publicar**, sin tocar GitHub.

### PARTE 7 — Prueba con plata real
1. Creá un producto `Prueba` con un precio bajo y publicá.
2. Otra persona lo compra desde su cuenta de Mercado Pago, con retiro en el kiosco (MP no te deja pagarte a vos mismo). En el panel tiene que quedar **Confirmado** solo.
3. Devolvé el pago desde tu cuenta de Mercado Pago. El pedido pasa a **REVISAR** y te llega un aviso. Cancelalo.
4. Hacé un pedido por transferencia y cancelalo: el stock tiene que volver.
5. Borrá el producto `Prueba` y publicá.

### PARTE 8 — Data Fiscal
En ARCA, con clave fiscal → **Formulario 960/D** → generación para sitios web → `https://kioscocheckpoint.com.ar`. Pegá el link del QR en el panel, caja **Datos legales**, y tocá **Guardar y publicar**. En el pie de la página aparece el botón «Data Fiscal (ARCA)».

---

## Uso de todos los días
- **Pedidos:** arriba aparecen los que dicen REVISAR y los pendientes. **REVISAR** (en rojo) significa que el monto no coincide, que hubo devolución, contracargo o reclamo en Mercado Pago, o que el pago llegó con la reserva vencida. No entregues sin mirarlo en MP.
- **Stock:** lo que hay disponible ahora. Si lo dejás vacío, es sin límite.
- **Fotos:** hasta 6 por producto. Se achican solas.
- **Videos:** hasta 60 MB, mejor en MP4 (los `.mov` del iPhone pueden no verse en Android), o un link de YouTube.
- **Precios por cantidad:** `3:4000, 6:3600` significa desde 3 unidades a $4.000 c/u y desde 6 a $3.600 c/u.
- **Producto principal:** es el primero de la lista. Se cambia con **Hacer principal**.
- **Copias:** en la caja **Guardar** están **Descargar pedidos (Excel)**, para tu contador, y **Copia de seguridad completa**. Guardá la copia una vez por semana fuera de la compu.

## Tus datos en la página
El pie muestra solo «© Kiosco Checkpoint», el WhatsApp y el horario. El nombre del titular, el CUIT y el domicilio aparecen en **Datos del vendedor**, **Términos** y **Privacidad**, cada uno a un toque. No se pueden esconder del todo: la Res. 270/2020 exige que el cliente pueda verlos antes de comprar, y ARCA pide el link de Data Fiscal en la página principal.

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

## Si algo falla

| Síntoma | Qué mirar |
|---|---|
| La página no abre o da error de certificado | El dominio todavía no apunta a GitHub, o falta **Enforce HTTPS** (Parte 2) |
| El panel dice que entrás en modo local | El Worker no responde en `api.kioscocheckpoint.com.ar`: revisá el Custom Domain (Parte 2, paso 6) |
| "No se pudo conectar" | `ALLOWED_ORIGIN` no coincide con la dirección de la página |
| "La tienda todavía no está publicada" | Entrá al panel y tocá **Guardar y publicar** |
| "Falta la base (DB)" | El binding de D1 tiene que llamarse exactamente `DB` |
| No deja subir videos pesados | Falta el binding R2 `MEDIA` |
| "domain is not verified" en el mail de prueba | Verificá el dominio en Resend y revisá que `MAIL_FROM` lo use |
| "No pudimos verificar que no seas un robot" | La Site Key del panel y `TURNSTILE_SECRET` tienen que ser del mismo widget, y el widget tiene que tener tu dominio |
| "Demasiadas contraseñas incorrectas" | Esperá 15 minutos |
| Un pago llegó y el pedido no se confirmó | Cloudflare → Worker → **Logs**: buscá las líneas que empiezan con `PAGO` |
| Un video no se ve en Android | Es `.mov`: exportalo como MP4 y volvé a subirlo |

**Si alguna vez cambia la dirección del Worker:** cargá la nueva en el panel (caja **Mercado Pago**) y tocá **Descargar index.html nuevo**. Después reemplazá `docs/index.html` en GitHub.
