# Checkpoint: documento de traspaso

El Worker sigue el contrato escrito al principio del `index.html` final. **El index no se modifica**: si algo no coincide, se corrige el Worker.

## El proyecto

- Tienda online de pistolitas de agua (hay además tienda física).
- Página en GitHub Pages. API en Cloudflare Worker con base D1 y fotos en R2.
- Pagos: Mercado Pago y transferencia. Entrega: retiro, moto o interior (el envío se cotiza por WhatsApp, no se cobra en la web).
- Stock por artículo. Colores, precios por cantidad y ajustes se editan en el panel (5 toques al pie de la página).
- Un solo usuario admin. El Apps Script y Google Sheets **ya no se usan**.

## Reglas de negocio

- Precios y total se recalculan en el Worker (ignora `u` y `total` del navegador), con precios por cantidad.
- Compra mínima: `config.min` (por defecto $20.000). Menor responde **422**.
- **Transferencia:** reserva stock 24 hs (`pendiente`). El admin la pasa a `confirmado`. Si vence, vuelve el stock (`vencido`).
- **Mercado Pago:** reserva stock 30 min (`esperando_pago`) y devuelve `init_point`. Al aprobarse pasa a `confirmado` sin descontar de nuevo. Si vence, se libera. Si el pago llega después del vencimiento, se vuelve a descontar; si ya no hay stock queda en `revisar` (pagó sin stock: hay que devolver la plata).
- Máximo 2 pedidos `pendiente` por mail o teléfono (responde **429**). Se cambia con `MAX_PENDING` en `wrangler.toml`.
- Sin stock suficiente responde **409** (la página recarga el stock). Si dos compran la última unidad a la vez, se la lleva uno.
- Límites por IP: login 5 fallos cada 15 min; pedidos por hora (`ORDERS_PER_HOUR`, por defecto 20); 10 arrepentimientos por hora (**429**).
- Las reservas (24 hs y 30 min) coinciden con los textos legales del index: no se cambian.
- Cada alta, baja, ajuste, reserva, venta y devolución queda en un historial; su suma siempre da el stock actual.
- Mails (opcional, con Resend): resumen al cliente al crear el pedido (transferencia) o al aprobarse el pago (MP), y código de arrepentimiento si el contacto es un mail. Si no están configurados, se omiten sin error.
- `back_urls` de MP: `SITE_URL?pago=ok | ?pago=pendiente | ?pago=error`.

## Contrato de la API

Errores: `{ "error": "mensaje" }` con el código HTTP. Las rutas `/api/admin/*` (menos login) piden `Authorization: Bearer <token>`.

| Ruta | Uso |
|---|---|
| GET /api/store | `{config, products}`; cada producto trae `base` (stock visto) |
| POST /api/order | `{items:[{id,color,q}], customer:{name,tel,email,addr}, delivery:'retiro'\|'moto'\|'interior', pay:'transferencia'\|'mp'}` → `{orderId, init_point?}` |
| POST /api/regret | `{name, contact, order, reason}` → `{code}` |
| POST /api/admin/login | `{pass}` → `{token}` (vence a las 2 hs) |
| GET /api/admin/orders | `pendiente`, `confirmado`, `revisar`; `?all=1` = historial completo |
| POST /api/admin/orders/:id/confirm | solo si está `pendiente` |
| POST /api/admin/orders/:id/cancel | cancela y devuelve el stock |
| PUT /api/admin/store | `{config, products}` |
| GET /api/admin/regrets | `[{code,date,name,contact,order,reason}]` |
| POST /api/admin/upload?p=ID | cuerpo = JPEG (máx. 3 MB) → `{url}` (se sirve en `/img/...`) |
| POST /api/admin/stock | `{id, delta, note}` alta o baja manual (409 si no alcanza) |
| GET /api/admin/stock | `[{id,name,stock,reserved}]` |
| GET /api/admin/stock/history | `?product=p1&limit=100` |
| POST /api/mp/webhook | aviso de Mercado Pago (se verifica consultando el pago a MP) |

Nota sobre el panel: al guardar, el index manda todos los productos. El stock solo se pisa si el admin lo cambió (compara con `base` y con lo último guardado), así que guardar no borra las ventas que entraron mientras tanto.

## Lo que el index no usa todavía

El Worker ya lo tiene, pero el panel del index no tiene pantalla para: botones de sumar/sacar stock, historial de stock, stock reservado, cancelar pedidos, historial completo. Se pueden usar llamando a la API.

## Pendiente

- Mensaje del límite de 2 pedidos: el index muestra un aviso genérico para cualquier error que no sea 422 o 409.
- Mails: necesitan un dominio verificado en Resend.
- Factura electrónica por cada venta (hoy manual desde ARCA).
- Verificar el producto y los trámites legales antes de abrir: ver `CHECKLIST.md`.
- Turnstile (captcha) en `/api/order` y `/api/regret`, si hay abuso.

## Puesta en marcha

```bash
npx wrangler login
npx wrangler d1 create checkpoint        # copiar el database_id en wrangler.toml
npx wrangler r2 bucket create checkpoint-img
npx wrangler d1 execute checkpoint --remote --file=schema.sql
npx wrangler deploy
npx wrangler secret put ADMIN_KEY        # la clave del panel (larga)
npx wrangler secret put MP_ACCESS_TOKEN  # primero el de prueba
```

1. En `wrangler.toml`: `ALLOWED_ORIGIN` (dominio de la página, sin ruta) y `SITE_URL` (dirección completa de la página).
2. En el index: `const API='<URL del Worker>';`
3. Si ya habías creado la base con la versión anterior: correr además `upgrade-v1.sql` una vez.
4. Mails (opcional): `npx wrangler secret put RESEND_API_KEY` y la variable `MAIL_FROM`.
5. GitHub: `git add -A && git commit -m "Worker" && git push`. Deploy automático: Cloudflare > Worker > Settings > Builds.

Las claves y tokens **nunca** van al repo.

## Código

Estructura: `src/index.js`, `schema.sql`, `upgrade-v1.sql`, `wrangler.toml`, `.gitignore`, `CHECKLIST.md`, más el index de la página.

### `src/index.js`

```js
// Worker de Checkpoint: stock, pedidos, Mercado Pago, panel y fotos.
// Sigue el contrato documentado al principio del index.html.

const DEFAULT_CONFIG = {
  nombre: 'Checkpoint', titular: '', cuit: '', domicilio: 'Víctor Martínez 53', mail: '', tel: '11 2254-3989',
  area: 'Atención al cliente', horario: 'Lunes a viernes de 9 a 18 h', wa: '5491122543989', retiro: '',
  alias: '', cbu: '', cuenta: '', min: 20000, iva: 0, fiscal: '',
};
const DELIVERY = ['retiro', 'moto', 'interior'];
const HOLD_TRANSFER = 24 * 36e5; // reserva por transferencia
const HOLD_MP = 30 * 6e4; // reserva mientras se paga con Mercado Pago
const TOKEN_TTL = 2 * 36e5;

class Fail extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const num = v => Math.max(0, Number(v) || 0);
const isMail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const newId = prefix => prefix + crypto.randomUUID().slice(0, 8).toUpperCase();
const money = n => '$' + Number(n).toLocaleString('es-AR');

/* ---------- clave y token del panel ---------- */
const enc = new TextEncoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const hmacKey = (env, usage) => crypto.subtle.importKey('raw', enc.encode('ck:' + env.ADMIN_KEY),
  { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map(v => crypto.subtle.digest('SHA-256', enc.encode(v))));
  return crypto.subtle.timingSafeEqual(x, y);
}
async function makeToken(env) {
  const payload = b64(enc.encode(JSON.stringify({ exp: Date.now() + TOKEN_TTL })));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env, 'sign'), enc.encode(payload));
  return `${payload}.${b64(sig)}`;
}
async function validToken(env, token) {
  try {
    const [payload, sig] = String(token).split('.');
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(env, 'verify'), unb64(sig), enc.encode(payload));
    return ok && JSON.parse(new TextDecoder().decode(unb64(payload))).exp > Date.now();
  } catch { return false; }
}

/* ---------- límites por IP ---------- */
async function overLimit(db, kind, ip, max, windowMs) {
  const r = await db.prepare('SELECT COUNT(*) AS n FROM hits WHERE kind = ?1 AND ip = ?2 AND ts > ?3')
    .bind(kind, ip, Date.now() - windowMs).first();
  return r.n >= max;
}
const addHit = (db, kind, ip) => db.prepare('INSERT INTO hits (kind, ip, ts) VALUES (?1, ?2, ?3)').bind(kind, ip, Date.now()).run();

/* ---------- mails (opcional: Resend) ---------- */
function sendMail(env, ctx, to, subject, body) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || !isMail(to)) return;
  ctx.waitUntil(fetch((env.MAIL_API || 'https://api.resend.com') + '/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text: body }),
  }).then(async r => { if (!r.ok) console.error('mail', r.status, await r.text()); })
    .catch(e => console.error('mail', e)));
}
const DN = { retiro: 'Retiro en el kiosco', moto: 'Moto', interior: 'Envío al interior' };
function orderMail(o, items, config, paid) {
  return [`Hola ${o.name}! Recibimos tu pedido ${o.id}.`, '',
    ...items.map(i => `• ${i.q} x ${i.name}${i.color ? ` (${i.color})` : ''}: ${money(i.u * i.q)}`), '',
    `Total productos: ${money(o.total)}`, `Entrega: ${DN[o.delivery]}${o.addr ? ' - ' + o.addr : ''}`,
    o.delivery === 'retiro' ? '' : 'El envío no está incluido: te lo cotizamos por WhatsApp.',
    paid ? 'Pago aprobado: tu pedido está confirmado.'
      : `Reservamos tu stock por 24 horas. Transferí a: ${config.alias || '[alias]'}${config.cbu ? ' (CBU/CVU ' + config.cbu + ')' : ''}${config.cuenta ? ', titular ' + config.cuenta : ''} y mandanos el comprobante por WhatsApp.`,
    '', config.nombre || 'Checkpoint'].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

/* ---------- stock ---------- */
// Resta (-) o suma (+) al stock las cantidades de los pedidos que cumplen "where".
// Devuelve dos sentencias (historial y stock) para usar juntas dentro de un batch.
const moveStock = (db, sign, type, where, ...args) => {
  const pid = "json_extract(j.value, '$.id')";
  return [
    db.prepare(`
      INSERT INTO stock_moves (date, product_id, delta, type, order_id)
      SELECT ${Date.now()}, ${pid}, ${sign}SUM(json_extract(j.value, '$.q')), '${type}', o.id
      FROM orders o, json_each(o.items) j
      WHERE ${where} AND ${pid} IN (SELECT id FROM products)
      GROUP BY o.id, ${pid}`).bind(...args),
    db.prepare(`
      UPDATE products SET stock = stock ${sign} (
        SELECT COALESCE(SUM(json_extract(j.value, '$.q')), 0) FROM orders o, json_each(o.items) j
        WHERE ${where} AND ${pid} = products.id)
      WHERE id IN (SELECT ${pid} FROM orders o, json_each(o.items) j WHERE ${where})`).bind(...args),
  ];
};

async function expire(db) {
  const now = Date.now();
  await db.batch([
    ...moveStock(db, '+', 'liberacion', "o.status IN ('pendiente', 'esperando_pago') AND o.exp < ?1", now),
    db.prepare("UPDATE orders SET status = 'vencido' WHERE status IN ('pendiente', 'esperando_pago') AND exp < ?1").bind(now),
  ]);
}

async function getConfig(db) {
  const row = await db.prepare('SELECT data FROM config WHERE id = 1').first();
  return { ...DEFAULT_CONFIG, ...JSON.parse(row?.data || '{}') };
}

async function getProducts(db) {
  const { results } = await db.prepare('SELECT * FROM products ORDER BY pos').all();
  return results.map(p => ({
    id: p.id, name: p.name, price: p.price, stock: p.stock, on: !!p.active, img: p.img, video: p.video,
    tiers: JSON.parse(p.tiers), colors: JSON.parse(p.colors),
    base: p.stock, // stock que vio el panel al cargar
  }));
}

async function saveStore(db, body) {
  const list = body?.products;
  if (!body?.config || !Array.isArray(list) || list.length > 500) throw new Fail('datos inválidos');
  const current = await getProducts(db);
  if (current.length && !list.some(p => p.base !== undefined)) throw new Fail('recargá el panel antes de guardar', 409);

  const ids = list.map(p => text(p.id, 40));
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Fail('productos inválidos');

  const config = {};
  for (const k of Object.keys(DEFAULT_CONFIG)) config[k] = text(body.config[k], 300);

  // El stock solo se pisa si el admin lo cambió: si coincide con lo que vio al cargar (base)
  // o con lo último que guardó (synced), se respetan las ventas que entraron mientras tanto.
  const changed = '?5 <> ?11 AND ?5 <> COALESCE((SELECT synced FROM products WHERE id = ?1), -1)';
  await db.batch([
    db.prepare('DELETE FROM products WHERE id NOT IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids)),
    ...list.flatMap((p, i) => {
      const stock = Math.floor(num(p.stock));
      const base = p.base ?? -1;
      return [
        db.prepare(`
          INSERT INTO stock_moves (date, product_id, delta, type, note)
          SELECT ${Date.now()}, ?1, ?5 - COALESCE((SELECT stock FROM products WHERE id = ?1), 0), 'ajuste', ''
          WHERE ${changed} AND ?5 <> COALESCE((SELECT stock FROM products WHERE id = ?1), 0)`)
          .bind(ids[i], 0, '', 0, stock, 0, '', '', '', '', base),
        db.prepare(`
          INSERT INTO products (id, pos, name, price, stock, active, img, video, tiers, colors, synced)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?5)
          ON CONFLICT(id) DO UPDATE SET pos = ?2, name = ?3, price = ?4,
            stock = CASE WHEN ${changed} THEN ?5 ELSE stock END, synced = ?5,
            active = ?6, img = ?7, video = ?8, tiers = ?9, colors = ?10`)
          .bind(ids[i], i, text(p.name, 120), num(p.price), stock, p.on === false ? 0 : 1,
            text(p.img, 2000), text(p.video, 500),
            JSON.stringify((p.tiers || []).filter(t => t.min > 0 && t.price > 0)),
            JSON.stringify((p.colors || []).slice(0, 30)), base),
      ];
    }),
    db.prepare('UPDATE config SET data = ?1 WHERE id = 1').bind(JSON.stringify(config)),
  ]);
}

// alta (delta > 0) o baja (delta < 0) manual; nunca deja el stock en negativo
async function adjustStock(db, d) {
  const id = text(d?.id, 40), delta = d?.delta;
  if (!id || !Number.isInteger(delta) || !delta || Math.abs(delta) > 100000) throw new Fail('cantidad inválida');
  let res;
  try {
    res = await db.batch([
      db.prepare('UPDATE products SET stock = stock + ?2 WHERE id = ?1').bind(id, delta),
      db.prepare(`INSERT INTO stock_moves (date, product_id, delta, type, note)
        SELECT ?3, ?1, ?2, ?4, ?5 WHERE EXISTS (SELECT 1 FROM products WHERE id = ?1)`)
        .bind(id, delta, Date.now(), delta > 0 ? 'alta' : 'baja', text(d.note, 200)),
      db.prepare('SELECT stock FROM products WHERE id = ?1').bind(id),
    ]);
  } catch (e) {
    if (String(e.message).includes('CHECK')) throw new Fail('No hay tanto stock para dar de baja', 409);
    throw e;
  }
  const row = res[2].results[0];
  if (!row) throw new Fail('producto inexistente', 404);
  return { id, stock: row.stock };
}

// stock disponible y cantidad reservada en pedidos sin confirmar
async function inventory(db) {
  const { results } = await db.prepare(`
    SELECT p.id, p.name, p.stock, COALESCE((
      SELECT SUM(json_extract(j.value, '$.q')) FROM orders o, json_each(o.items) j
      WHERE o.status IN ('pendiente', 'esperando_pago') AND json_extract(j.value, '$.id') = p.id), 0) AS reserved
    FROM products p ORDER BY p.pos`).all();
  return results;
}

async function stockHistory(db, productId, limit) {
  const n = Math.min(Math.max(parseInt(limit) || 100, 1), 500);
  const q = db.prepare(`SELECT m.id, m.date, m.product_id, p.name AS product, m.delta, m.type, m.order_id, m.note
    FROM stock_moves m LEFT JOIN products p ON p.id = m.product_id
    ${productId ? 'WHERE m.product_id = ?1' : ''} ORDER BY m.id DESC LIMIT ${n}`);
  return (await (productId ? q.bind(productId) : q).all()).results;
}

/* ---------- Mercado Pago ---------- */
async function mercadoPago(env, path, body) {
  const r = await fetch((env.MP_API || 'https://api.mercadopago.com') + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${await r.text()}`);
  return r.json();
}

// hora argentina con offset explícito, como pide Mercado Pago
const argTime = ms => new Date(ms - 3 * 36e5).toISOString().replace('Z', '-03:00');
const backUrl = (site, r) => { const u = new URL(site); u.searchParams.set('pago', r); return u.toString(); };

/* ---------- pedidos ---------- */
async function createOrder(env, ctx, d, origin) {
  const db = env.DB;
  const c = d?.customer || {};
  const { pay, delivery } = d || {};
  const name = text(c.name, 80), tel = text(c.tel, 40), addr = text(c.addr);
  const mail = text(c.email, 120).toLowerCase();
  const phoneKey = tel.replace(/\D/g, '').slice(-8);

  if (pay !== 'mp' && pay !== 'transferencia') throw new Fail('forma de pago inválida');
  if (!DELIVERY.includes(delivery)) throw new Fail('entrega inválida');
  if (!name || phoneKey.length < 8 || (delivery !== 'retiro' && !addr)) throw new Fail('Completá tus datos');
  if (!isMail(mail)) throw new Fail('Ingresá un mail válido');
  if (!Array.isArray(d.items) || !d.items.length || d.items.length > 50) throw new Fail('pedido vacío');

  // los precios salen de la base, nunca del navegador
  const products = await getProducts(db);
  const qty = {};
  for (const i of d.items) {
    if (!Number.isInteger(i.q) || i.q < 1 || i.q > 1000) throw new Fail('cantidad inválida');
    qty[i.id] = (qty[i.id] || 0) + i.q;
  }
  const items = d.items.map(i => {
    const p = products.find(x => x.id === i.id && x.on);
    if (!p || !p.price) throw new Fail('producto no disponible', 409);
    if (p.stock < qty[i.id]) throw new Fail(`No hay stock suficiente de ${p.name}`, 409);
    const tier = [...p.tiers].sort((a, b) => b.min - a.min).find(t => qty[i.id] >= t.min);
    return { id: p.id, name: p.name, color: i.color ? text(i.color, 30) : null, q: i.q, u: tier ? tier.price : p.price };
  });
  const total = items.reduce((a, i) => a + i.u * i.q, 0);
  const config = await getConfig(db);
  if (total < (Number(config.min) || 0)) throw new Fail('No llegás a la compra mínima', 422);

  const id = newId('CP'), now = Date.now(), isMp = pay === 'mp';
  const row = { id, name, delivery, addr, total };
  // El pedido solo se crea si no hay ya MAX_PENDING sin confirmar para ese mail o teléfono.
  const maxPending = Number(env.MAX_PENDING) || 2;
  const insert = db.prepare(`INSERT INTO orders
    (id, date, status, total, pay, delivery, shipping, name, tel, phone_key, mail, addr, items, exp)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10, ?11, ?12, ?13
    WHERE ?3 <> 'pendiente' OR (SELECT COUNT(*) FROM orders
      WHERE status = 'pendiente' AND (mail = ?10 OR phone_key = ?9)) < ?14`)
    .bind(id, now, isMp ? 'esperando_pago' : 'pendiente', total, pay, delivery, name, tel, phoneKey, mail, addr,
      JSON.stringify(items), now + (isMp ? HOLD_MP : HOLD_TRANSFER), maxPending);

  let res;
  try {
    // en una sola transacción: si no alcanza el stock, no se crea el pedido ni se reserva nada
    res = await db.batch([insert, ...moveStock(db, '-', 'reserva', 'o.id = ?1', id)]);
  } catch (e) {
    if (String(e.message).includes('CHECK')) throw new Fail('Se acaba de agotar el stock', 409);
    throw e;
  }
  if (!res[0].meta.changes) {
    throw new Fail(`Ya tenés ${maxPending} pedidos sin confirmar. Los pedidos se tienen que confirmar antes de hacer otro.`, 429);
  }

  if (!isMp) {
    sendMail(env, ctx, mail, `Pedido ${id} registrado`, orderMail(row, items, config, false));
    return { orderId: id };
  }
  try {
    const pref = await mercadoPago(env, '/checkout/preferences', {
      items: items.map(i => ({
        title: i.name + (i.color ? ` (${i.color})` : ''), quantity: i.q, unit_price: i.u, currency_id: 'ARS',
      })),
      external_reference: id,
      notification_url: `${origin}/api/mp/webhook`,
      back_urls: { success: backUrl(env.SITE_URL, 'ok'), pending: backUrl(env.SITE_URL, 'pendiente'), failure: backUrl(env.SITE_URL, 'error') },
      auto_return: 'approved',
      binary_mode: true,
      expires: true,
      expiration_date_to: argTime(now + HOLD_MP),
      payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }] },
    });
    return { orderId: id, init_point: pref.init_point };
  } catch (e) {
    await cancelOrder(db, id).catch(() => {}); // si MP falla, se libera la reserva
    throw e;
  }
}

// se le pregunta a MP por el pago: un aviso falso no cambia nada
async function mpNotification(env, ctx, paymentId) {
  const db = env.DB;
  const pay = await mercadoPago(env, `/v1/payments/${paymentId}`);
  if (pay.status !== 'approved') return;
  const id = String(pay.external_reference || '');
  const o = await db.prepare("SELECT * FROM orders WHERE id = ?1 AND pay = 'mp' AND status IN ('esperando_pago', 'vencido')").bind(id).first();
  if (!o) return; // desconocido o ya procesado

  const set = status => db.prepare('UPDATE orders SET status = ?1, mp_id = ?2 WHERE id = ?3 AND status = ?4')
    .bind(status, paymentId, id, o.status);
  const releaseHeld = o.status === 'esperando_pago'
    ? moveStock(db, '+', 'liberacion', "o.id = ?1 AND o.status = 'esperando_pago'", id) : [];

  if (pay.currency_id !== 'ARS' || Number(pay.transaction_amount) < o.total) {
    await db.batch([...releaseHeld, set('revisar')]); // "revisar" nunca retiene stock
    return;
  }
  let confirmed;
  if (o.status === 'esperando_pago') {
    confirmed = (await set('confirmado').run()).meta.changes > 0; // el stock ya estaba reservado
  } else {
    // la reserva venció antes de que se acreditara: se intenta volver a descontar
    try {
      const res = await db.batch([...moveStock(db, '-', 'venta', "o.id = ?1 AND o.status = 'vencido'", id), set('confirmado')]);
      confirmed = res[res.length - 1].meta.changes > 0;
    } catch (e) {
      if (!String(e.message).includes('CHECK')) throw e;
      await set('revisar').run(); // pagó pero ya no hay stock
    }
  }
  if (confirmed) {
    sendMail(env, ctx, o.mail, `Pago aprobado: pedido ${id}`, orderMail(o, JSON.parse(o.items), await getConfig(db), true));
  }
}

async function listOrders(db, all) {
  const where = all ? '' : "WHERE status IN ('pendiente', 'confirmado', 'revisar')";
  const { results } = await db.prepare(`SELECT * FROM orders ${where} ORDER BY date DESC LIMIT 500`).all();
  return results.map(o => ({
    id: o.id, date: o.date, customer: { name: o.name, tel: o.tel, email: o.mail, addr: o.addr },
    items: JSON.parse(o.items), total: o.total, delivery: o.delivery, pay: o.pay, status: o.status, exp: o.exp,
  }));
}

async function cancelOrder(db, id) {
  const res = await db.batch([
    ...moveStock(db, '+', 'devolucion', "o.id = ?1 AND o.status IN ('pendiente', 'confirmado', 'esperando_pago')", id),
    db.prepare("UPDATE orders SET status = 'cancelado' WHERE id = ?1 AND status IN ('pendiente', 'confirmado', 'esperando_pago', 'revisar')").bind(id),
  ]);
  if (!res[res.length - 1].meta.changes) throw new Fail('ese pedido no se puede cancelar', 409);
}

// botón de arrepentimiento: sin registro, con código en el momento
async function regret(env, ctx, d) {
  const name = text(d?.name, 80), contact = text(d?.contact, 120), order = text(d?.order, 30);
  if (!name || !contact || !order) throw new Fail('Completá nombre, contacto y número de pedido');
  const code = newId('AR'), date = Date.now();
  await env.DB.prepare('INSERT INTO regrets (code, date, name, contact, order_id, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(code, date, name, contact, order, text(d.reason, 500)).run();
  sendMail(env, ctx, contact.toLowerCase(), `Arrepentimiento registrado: ${code}`,
    `Hola ${name}! Registramos tu arrepentimiento del pedido ${order}.\nTu código de trámite es ${code}.\nTe respondemos por el mismo medio en 24 horas.`);
  return { code };
}

/* ---------- fotos (R2) ---------- */
async function uploadImage(env, req, url) {
  const p = (url.searchParams.get('p') || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!p) throw new Fail('producto inválido');
  const buf = await req.arrayBuffer();
  if (buf.byteLength < 100) throw new Fail('imagen inválida');
  if (buf.byteLength > 3e6) throw new Fail('imagen demasiado grande', 413);
  const b = new Uint8Array(buf);
  if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) throw new Fail('solo se aceptan imágenes JPEG');
  const key = `${p}-${crypto.randomUUID().slice(0, 8)}.jpg`;
  await env.IMAGES.put(key, buf, { httpMetadata: { contentType: 'image/jpeg' } });
  return { url: `${url.origin}/img/${key}` };
}

export default {
  async fetch(req, env, ctx) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    };
    const reply = (body, status = 200) => Response.json(body, { status, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '');
    const route = `${req.method} ${path}`;
    const body = () => req.json().catch(() => { throw new Fail('datos inválidos'); });
    const db = env.DB;
    const ip = req.headers.get('CF-Connecting-IP') || 'local';

    try {
      const img = path.match(/^\/img\/([\w-]+\.jpg)$/);
      if (req.method === 'GET' && img) {
        const obj = await env.IMAGES.get(img[1]);
        if (!obj) return new Response('no existe', { status: 404 });
        return new Response(obj.body, { headers: {
          'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' } });
      }

      if (route === 'POST /api/admin/login') {
        if (!env.ADMIN_KEY) throw new Error('falta ADMIN_KEY');
        if (await overLimit(db, 'login', ip, 5, 15 * 6e4)) throw new Fail('demasiados intentos', 429);
        const { pass } = await body();
        if (!(await sameSecret(String(pass ?? ''), env.ADMIN_KEY))) {
          await addHit(db, 'login', ip);
          throw new Fail('clave incorrecta', 401);
        }
        return reply({ token: await makeToken(env) });
      }
      if (path.startsWith('/api/admin/')) {
        const token = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
        if (!env.ADMIN_KEY || !(await validToken(env, token))) return reply({ error: 'no autorizado' }, 401);
      }
      await expire(db);

      if (route === 'GET /api/store') return reply({ config: await getConfig(db), products: await getProducts(db) });
      if (route === 'POST /api/order') {
        if (await overLimit(db, 'order', ip, Number(env.ORDERS_PER_HOUR) || 20, 36e5)) throw new Fail('demasiados pedidos', 429);
        await addHit(db, 'order', ip);
        return reply(await createOrder(env, ctx, await body(), url.origin));
      }
      if (route === 'POST /api/regret') {
        if (await overLimit(db, 'regret', ip, 10, 36e5)) throw new Fail('demasiadas solicitudes', 429);
        await addHit(db, 'regret', ip);
        return reply(await regret(env, ctx, await body()));
      }
      if (route === 'GET /api/admin/orders') return reply(await listOrders(db, url.searchParams.has('all')));
      if (route === 'PUT /api/admin/store') { await saveStore(db, await body()); return reply({ ok: true }); }
      if (route === 'POST /api/admin/upload') return reply(await uploadImage(env, req, url));
      if (route === 'POST /api/admin/stock') return reply(await adjustStock(db, await body()));
      if (route === 'GET /api/admin/stock') return reply(await inventory(db));
      if (route === 'GET /api/admin/stock/history') {
        return reply(await stockHistory(db, url.searchParams.get('product'), url.searchParams.get('limit')));
      }
      if (route === 'GET /api/admin/regrets') {
        const { results } = await db.prepare('SELECT code, date, name, contact, order_id AS "order", reason FROM regrets ORDER BY date DESC LIMIT 500').all();
        return reply(results);
      }

      const m = route.match(/^POST \/api\/admin\/orders\/([\w-]+)\/(confirm|cancel)$/);
      if (m?.[2] === 'confirm') {
        const r = await db.prepare("UPDATE orders SET status = 'confirmado' WHERE id = ?1 AND status = 'pendiente'").bind(m[1]).run();
        if (!r.meta.changes) throw new Fail('el pedido no está pendiente', 409);
        return reply({ ok: true });
      }
      if (m?.[2] === 'cancel') { await cancelOrder(db, m[1]); return reply({ ok: true }); }

      if (route === 'POST /api/mp/webhook') {
        const b = await req.json().catch(() => ({}));
        const type = url.searchParams.get('type') || url.searchParams.get('topic') || b.type;
        const paymentId = String(url.searchParams.get('data.id') || b.data?.id || url.searchParams.get('id') || '');
        // si falla, responde 500 y MP reintenta
        if (type === 'payment' && /^\d+$/.test(paymentId)) await mpNotification(env, ctx, paymentId);
        return reply({ ok: true });
      }
      return reply({ error: 'no existe' }, 404);
    } catch (err) {
      if (err instanceof Fail) return reply({ error: err.message }, err.status);
      console.error(err);
      return reply({ error: 'error interno' }, 500);
    }
  },

  async scheduled(_event, env) {
    await expire(env.DB);
    await env.DB.prepare('DELETE FROM hits WHERE ts < ?1').bind(Date.now() - 864e5).run();
  },
};
```

### `schema.sql`

```sql
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, pos INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  active INTEGER NOT NULL DEFAULT 1, synced INTEGER NOT NULL DEFAULT -1, img TEXT NOT NULL DEFAULT '', video TEXT NOT NULL DEFAULT '',
  tiers TEXT NOT NULL DEFAULT '[]', colors TEXT NOT NULL DEFAULT '[]');

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, date INTEGER NOT NULL, status TEXT NOT NULL, total REAL NOT NULL,
  pay TEXT NOT NULL, delivery TEXT NOT NULL, shipping REAL NOT NULL DEFAULT 0,
  name TEXT NOT NULL, tel TEXT NOT NULL, phone_key TEXT NOT NULL, mail TEXT NOT NULL,
  addr TEXT NOT NULL DEFAULT '', items TEXT NOT NULL, exp INTEGER, mp_id TEXT);

-- historial de stock: cada alta, baja, reserva, venta y devolución
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date INTEGER NOT NULL, product_id TEXT NOT NULL,
  delta INTEGER NOT NULL, type TEXT NOT NULL, order_id TEXT, note TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS stock_moves_product ON stock_moves (product_id, id);

CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS regrets (
  code TEXT PRIMARY KEY, date INTEGER NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL,
  order_id TEXT NOT NULL, reason TEXT);

-- intentos por IP (límite de login, pedidos y arrepentimientos)
CREATE TABLE IF NOT EXISTS hits (kind TEXT NOT NULL, ip TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS hits_lookup ON hits (kind, ip, ts);

-- versiones anteriores usaban un trigger para el límite de pendientes; ahora se controla en el Worker
DROP TRIGGER IF EXISTS limit_pending;

INSERT OR IGNORE INTO config (id, data) VALUES (1, '{}');

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
INSERT INTO products (id, pos, name)
SELECT 'p' || i, i, 'Pistolita Viral · Modelo ' || i FROM n
WHERE NOT EXISTS (SELECT 1 FROM products);
```

### `upgrade-v1.sql`

```sql
-- Solo si ya creaste la base con la versión anterior. Correr UNA vez, después de schema.sql.
ALTER TABLE products ADD COLUMN synced INTEGER NOT NULL DEFAULT -1;
DROP TABLE IF EXISTS regrets;
CREATE TABLE regrets (
  code TEXT PRIMARY KEY, date INTEGER NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL,
  order_id TEXT NOT NULL, reason TEXT);
```

### `wrangler.toml`

```toml
name = "checkpoint"
main = "src/index.js"
compatibility_date = "2026-09-01"

[vars]
ALLOWED_ORIGIN = "*"   # ej: https://usuario.github.io (sin ruta ni barra final)
SITE_URL = "https://usuario.github.io/repo/"   # a dónde vuelve el cliente desde Mercado Pago

# Ajustes (se cambian acá y se vuelve a desplegar)
MAX_PENDING = "2"        # pedidos por transferencia sin confirmar por mail o teléfono
ORDERS_PER_HOUR = "20"   # pedidos por hora desde una misma IP
# Las reservas (24 hs transferencia, 30 min Mercado Pago) coinciden con los textos legales del index: no cambiarlas.

[[d1_databases]]
binding = "DB"
database_name = "checkpoint"
database_id = "PEGAR_ID"

[[r2_buckets]]
binding = "IMAGES"
bucket_name = "checkpoint-img"

[triggers]
crons = ["0 * * * *"]

[observability]
enabled = true

# Secretos (no van acá): ADMIN_KEY y MP_ACCESS_TOKEN.
# Para mandar mails (opcional): secreto RESEND_API_KEY y variable MAIL_FROM = "Checkpoint <avisos@tudominio.com>"
```

### `.gitignore`

```gitignore
node_modules/
.wrangler/
.dev.vars
.env
```
