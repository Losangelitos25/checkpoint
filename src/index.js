/* ═══════════════════════════════════════════════════════════════
   Kiosco Checkpoint — Worker de Cloudflare
   Bindings:  DB (D1, obligatorio) · MEDIA (R2, opcional: fotos y videos)
   Secrets:   MP_ACCESS_TOKEN · ADMIN_PASSWORD · RESEND_API_KEY
   Secret opcional: TURNSTILE_SECRET (captcha anti-bots de Cloudflare)
   Text:      ALLOWED_ORIGIN · MAIL_FROM · MAIL_OWNER · ALIAS · RETIRO_TEXTO
   Dominio:   api.kioscocheckpoint.com.ar (Settings → Domains & Routes → Custom domain)
   Cron (opcional): cada 15 minutos → libera reservas vencidas aunque nadie entre
   ═══════════════════════════════════════════════════════════════ */

const H = 36e5, DIA = 864e5, AR = -3 * H;
const TZ = 'America/Argentina/Buenos_Aires';
const MAX_MEDIA = 60 * 1024 * 1024;
const LOGO = 'https://kioscocheckpoint.com.ar/logo.png';   // logo de los mails
const MAX_UNIDADES = 30;          // tope por producto en un pedido (evita que alguien acapare el stock)
const MAX_PENDIENTES_EMAIL = 2;   // pedidos sin pagar a la vez por email

/* ── BASE DE DATOS (se crea y se actualiza sola) ── */
const TABLAS = {
  pedidos: {
    n: 'INTEGER PRIMARY KEY AUTOINCREMENT', numero: 'TEXT', creado: 'INTEGER', estado: 'TEXT', pago: 'TEXT',
    nombre: 'TEXT', email: 'TEXT', tel: 'TEXT', entrega: 'TEXT', direccion: 'TEXT', notas: 'TEXT', items: 'TEXT',
    subtotal: 'REAL', total: 'REAL', envio_costo: 'REAL DEFAULT 0', vence: 'INTEGER', retira_hasta: 'INTEGER',
    entregado_en: 'INTEGER', factura: 'TEXT', nota: 'TEXT', mp_id: 'TEXT', reservado: 'INTEGER DEFAULT 0',
    zona: 'TEXT', envio_cotizar: 'INTEGER DEFAULT 0', ip: 'TEXT'
  },
  stock: { id: 'TEXT PRIMARY KEY', qty: 'INTEGER' },
  arrepentimientos: {
    id: 'INTEGER PRIMARY KEY AUTOINCREMENT', codigo: 'TEXT', n: 'INTEGER', numero: 'TEXT', nombre: 'TEXT',
    email: 'TEXT', motivo: 'TEXT', creado: 'INTEGER', estado: "TEXT DEFAULT 'nuevo'", nota: 'TEXT'
  },
  config: { k: 'TEXT PRIMARY KEY', v: 'TEXT', t: 'INTEGER' },
  limites: { k: 'TEXT PRIMARY KEY', n: 'INTEGER', t: 'INTEGER' }
};
let LISTA = false;
async function prep(env) {
  if (LISTA || !env.DB) return;
  for (const [t, cols] of Object.entries(TABLAS)) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${t} (${Object.entries(cols).map(([c, d]) => c + ' ' + d).join(', ')})`).run();
    const { results } = await env.DB.prepare(`PRAGMA table_info(${t})`).all();
    const hay = new Set(results.map(r => r.name));
    for (const [c, d] of Object.entries(cols)) {
      if (!hay.has(c)) await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${d.replace('PRIMARY KEY AUTOINCREMENT', '').replace('PRIMARY KEY', '')}`).run();
    }
  }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS ix_numero ON pedidos(numero)').run();
  LISTA = true;
}

/* ── UTILIDADES ── */
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plata = n => (n < 0 ? '-' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('es-AR');
const pad = n => String(n).padStart(4, '0');
const fecha = ms => new Date(ms).toLocaleString('es-AR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + ' hs';
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e || '');
function isoAR(ms) { const d = new Date(ms + AR); return d.toISOString().replace('Z', '-03:00'); }
/* 72 horas hábiles: de lunes a sábado, el domingo no suma (hora argentina) */
function habiles(desde, horas) {
  let t = desde, c = 0;
  while (c < horas) { const dia = new Date(t + AR).getUTCDay(); t += H; if (dia !== 0) c++; }
  return t;
}
async function igual(a, b) {
  const e = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', e.encode(a)), crypto.subtle.digest('SHA-256', e.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y); let r = 0;
  for (let i = 0; i < u.length; i++) r |= u[i] ^ v[i];
  return r === 0;
}
const ipDe = req => req.headers.get('CF-Connecting-IP') || 'sin-ip';
/* Cuenta usos por clave en una ventana de tiempo. Devuelve false si se pasó del máximo. */
async function limite(env, k, max, ms) {
  const now = Date.now(), r = await env.DB.prepare('SELECT n, t FROM limites WHERE k = ?').bind(k).first();
  if (!r || now - r.t > ms) { await env.DB.prepare('INSERT INTO limites (k, n, t) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = 1, t = excluded.t').bind(k, now).run(); return true; }
  if (r.n >= max) return false;
  await env.DB.prepare('UPDATE limites SET n = n + 1 WHERE k = ?').bind(k).run(); return true;
}
async function bloqueado(env, k, max, ms) { const r = await env.DB.prepare('SELECT n, t FROM limites WHERE k = ?').bind(k).first(); return !!(r && Date.now() - r.t <= ms && r.n >= max); }
/* Admin: 8 contraseñas mal en 15 minutos desde la misma IP → bloqueo de 15 minutos */
async function esAdmin(req, env) {
  const k = 'adm:' + ipDe(req);
  if (await bloqueado(env, k, 8, 15 * 60e3)) return 'bloqueado';
  const ok = !!env.ADMIN_PASSWORD && !!req.headers.get('X-Admin') && await igual(req.headers.get('X-Admin'), env.ADMIN_PASSWORD);
  if (!ok) await limite(env, k, 1e6, 15 * 60e3);
  return ok;
}
const parse = p => p && Object.assign(p, { items: JSON.parse(p.items || '[]') });

/* ── CORS ── */
function origenes(env) { return String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean); }
function cors(req, env) {
  const o = req.headers.get('Origin') || '', L = origenes(env);
  return {
    'Access-Control-Allow-Origin': !L.length ? '*' : (L.includes(o) ? o : L[0]),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin',
    'Access-Control-Max-Age': '86400', 'Vary': 'Origin'
  };
}
const J = (req, env, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(req, env) } });

/* ── CONFIG (productos, precios, textos, fotos) ── */
async function leerConfig(env) {
  const r = await env.DB.prepare("SELECT v, t FROM config WHERE k='tienda'").first();
  if (!r) return null;
  try { return JSON.parse(r.v); } catch (e) { return null; }
}

/* ── STOCK ── */
function agrupar(items) { const a = {}; items.forEach(i => { a[i.id] = (a[i.id] || 0) + i.quantity; }); return a; }
async function reservar(env, items) {
  const a = agrupar(items), hechos = [];
  for (const [id, q] of Object.entries(a)) {
    const r = await env.DB.prepare('UPDATE stock SET qty = qty - ?2 WHERE id = ?1 AND qty IS NOT NULL AND qty >= ?2').bind(id, q).run();
    if (!r.meta.changes) {
      const fila = await env.DB.prepare('SELECT qty FROM stock WHERE id = ?').bind(id).first();
      if (fila && fila.qty !== null) {
        for (const [hid, hq] of hechos) await env.DB.prepare('UPDATE stock SET qty = qty + ? WHERE id = ? AND qty IS NOT NULL').bind(hq, hid).run();
        return { ok: false, error: 'sin_stock', id, disponible: Math.max(0, fila.qty) };
      }
    } else hechos.push([id, q]);
  }
  return { ok: true };
}
async function liberar(env, items) {
  for (const [id, q] of Object.entries(agrupar(items)))
    await env.DB.prepare('UPDATE stock SET qty = qty + ? WHERE id = ? AND qty IS NOT NULL').bind(q, id).run();
}
async function forzar(env, items) {
  for (const [id, q] of Object.entries(agrupar(items)))
    await env.DB.prepare('UPDATE stock SET qty = MAX(qty - ?, 0) WHERE id = ? AND qty IS NOT NULL').bind(q, id).run();
}
/* Reservas vencidas → el stock vuelve solo */
async function barrer(env) {
  const { results } = await env.DB.prepare("SELECT * FROM pedidos WHERE estado = 'pendiente' AND vence IS NOT NULL AND vence < ?").bind(Date.now()).all();
  for (const p of results) {
    if (p.reservado) await liberar(env, JSON.parse(p.items || '[]'));
    await env.DB.prepare("UPDATE pedidos SET estado = 'vencido', reservado = 0 WHERE n = ? AND estado = 'pendiente'").bind(p.n).run();
  }
  await env.DB.prepare('DELETE FROM limites WHERE t < ?').bind(Date.now() - DIA).run();
}

/* ── MAILS (Resend) ── */
async function mail(env, to, asunto, html) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return { ok: false, error: 'Faltan RESEND_API_KEY o MAIL_FROM' };
  if (!emailOk(to)) return { ok: false, error: 'Email inválido: ' + to };
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: asunto, html, reply_to: env.MAIL_OWNER || undefined })
    });
    if (r.ok) return { ok: true };
    const j = await r.json().catch(() => ({}));
    console.log('MAIL ERROR', to, r.status, JSON.stringify(j));
    return { ok: false, error: j.message || ('Resend respondió ' + r.status) };
  } catch (e) { return { ok: false, error: 'No se pudo contactar a Resend' }; }
}
function plantilla(titulo, cuerpo) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#000;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#000;padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#060b05;border:3px solid #39ff14;border-radius:20px">
<tr><td style="padding:22px 22px 6px;text-align:center"><img src="${LOGO}" width="96" height="96" alt="Kiosco Checkpoint" style="display:block;margin:0 auto 8px;border:0"><div style="font-size:13px;letter-spacing:2px;color:#39ff14;font-weight:bold">KIOSCO CHECKPOINT</div>
<h1 style="color:#fff;font-size:24px;margin:10px 0 0">${titulo}</h1></td></tr>
<tr><td style="padding:12px 22px 24px;color:#e6ffe0;font-size:15px;line-height:1.55">${cuerpo}</td></tr></table>
<p style="color:#6d7f69;font-size:12px;margin-top:14px">Recibiste este mail por una compra en Kiosco Checkpoint.</p>
</td></tr></table></body></html>`;
}
const caja = t => `<div style="background:#0f1f0c;border-radius:12px;padding:12px 14px;margin:12px 0">${t}</div>`;
const num = p => `<div style="text-align:center;margin:8px 0 4px"><span style="display:inline-block;background:#39ff14;color:#000;font-weight:bold;font-size:20px;padding:8px 18px;border-radius:50px">Pedido ${esc(p.numero)}</span></div>`;
function resumen(p) {
  const filas = p.items.map(i => `<tr><td style="padding:4px 0;color:#e6ffe0">${esc(i.title)} x${i.quantity}</td><td align="right" style="color:#fff">${plata(i.quantity * i.unit_price)}</td></tr>`).join('');
  const sub = p.items.reduce((a, i) => a + i.quantity * i.unit_price, 0), aj = (p.subtotal || sub) - sub;
  return `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">${filas}
${Math.abs(aj) > 0.5 ? `<tr><td style="color:#a4b69f">${aj < 0 ? 'Descuento' : 'Recargo'} por forma de pago</td><td align="right">${plata(aj)}</td></tr>` : ''}
${p.entrega === 'envio' ? `<tr><td style="color:#a4b69f">Envío</td><td align="right">${p.envio_cotizar ? 'a cotizar' : p.envio_costo > 0 ? plata(p.envio_costo) : 'gratis'}</td></tr>` : ''}
<tr><td style="padding-top:8px;border-top:1px dashed #2c5a22;font-weight:bold;font-size:17px;color:#39ff14">Total</td>
<td align="right" style="padding-top:8px;border-top:1px dashed #2c5a22;font-weight:bold;font-size:17px;color:#39ff14">${plata(p.total)}</td></tr></table>`;
}
function entregaTxt(p) { return p.entrega === 'envio' ? 'Envío a: ' + esc(p.direccion) + (p.zona ? ' (' + esc(p.zona) + ')' : '') : 'Retiro en el kiosco'; }
function aliasTxt(env) { return env.ALIAS ? `<br>Alias: <b style="color:#39ff14">${esc(env.ALIAS)}</b>` : ''; }

function mailCliente(env, p, tipo, extra) {
  const R = { asunto: '', html: '' };
  switch (tipo) {
    case 'nuevo': {
      const pasos = p.pago === 'mp'
        ? 'Completá el pago en Mercado Pago. Cuando se apruebe, el pedido se confirma solo y te avisamos por mail.'
        : p.entrega === 'envio' && p.envio_cotizar
          ? 'Escribinos por WhatsApp con tu N° de orden para cotizar el envío. Te mandamos un mail con el <b>total final</b> para que transfieras.'
          : `Transferí el total y mandanos el comprobante por WhatsApp con tu N° de orden.${aliasTxt(env)}<br>Te reservamos el stock hasta el <b>${fecha(p.vence)}</b>.`;
      R.asunto = `Recibimos tu pedido ${p.numero}`;
      R.html = plantilla('¡Recibimos tu pedido!', `Hola ${esc(p.nombre)}, gracias por tu compra.${num(p)}${caja(resumen(p))}<p>${entregaTxt(p)} · Pago: ${p.pago === 'mp' ? 'Mercado Pago' : 'Transferencia'}</p>${caja('<b>Cómo seguir</b><br>' + pasos)}<p>Te vamos a mandar un mail cada vez que tu pedido avance.</p>`);
      break;
    }
    case 'confirmado':
      R.asunto = `Confirmamos tu pedido ${p.numero}`;
      R.html = plantilla('Confirmamos tu pedido ✅', `Hola ${esc(p.nombre)}, ya recibimos tu pago.${num(p)}${caja(resumen(p))}<p>Ahora lo preparamos y te avisamos.</p>`); break;
    case 'armado':
      R.asunto = `Estamos armando tu pedido ${p.numero}`;
      R.html = plantilla('Estamos armando tu pedido 📦', `Hola ${esc(p.nombre)}, tu pedido ya está en preparación.${num(p)}<p>Te avisamos apenas esté ${p.entrega === 'envio' ? 'despachado' : 'listo para retirar'}.</p>`); break;
    case 'listo':
      if (p.entrega === 'envio') {
        R.asunto = `Despachamos tu pedido ${p.numero}`;
        R.html = plantilla('Despachamos tu pedido 🛵', `Hola ${esc(p.nombre)}, tu pedido ya salió.${num(p)}${caja('Destino: ' + esc(p.direccion))}<p>Cualquier cosa, respondé este mail.</p>`);
      } else {
        R.asunto = `Tu pedido ${p.numero} está listo para retirar`;
        R.html = plantilla('Tu pedido está listo 🎉', `Hola ${esc(p.nombre)}, ya podés pasar a buscarlo.${num(p)}${caja(`Tenés <b>72 horas hábiles</b> (lunes a sábado; el domingo no cuenta) para retirarlo.<br>Podés retirarlo hasta el <b>${fecha(p.retira_hasta)}</b>.${env.RETIRO_TEXTO ? '<br><br>' + esc(env.RETIRO_TEXTO) : ''}`)}<p>Mostrá tu N° de orden al retirar.</p>`);
      }
      break;
    case 'entregado':
      R.asunto = `¡Gracias por tu compra! Pedido ${p.numero}`;
      R.html = plantilla('¡Gracias por tu compra! 💚', `Hola ${esc(p.nombre)}, tu pedido figura como entregado.${num(p)}${p.factura ? caja('Tu factura: ' + facturaHtml(p.factura)) : ''}<p>Si te arrepentiste, tenés 10 días corridos para usar el <b>Botón de arrepentimiento</b> de la página.</p>`); break;
    case 'cancelado':
      R.asunto = `Cancelamos tu pedido ${p.numero}`;
      R.html = plantilla('Cancelamos tu pedido', `Hola ${esc(p.nombre)}, tu pedido fue cancelado.${num(p)}${extra ? caja('Motivo: ' + esc(extra)) : ''}<p>Si ya habías pagado, escribinos y lo resolvemos. Si fue un error, podés hacer un pedido nuevo cuando quieras.</p>`); break;
    case 'envio':
      R.asunto = `Total final de tu pedido ${p.numero}`;
      R.html = plantilla('Ya tenemos el total de tu pedido', `Hola ${esc(p.nombre)}, cotizamos tu envío.${num(p)}${caja(resumen(p))}${caja(`Transferí <b style="color:#39ff14">${plata(p.total)}</b> y mandanos el comprobante por WhatsApp.${aliasTxt(env)}`)}`); break;
    case 'factura':
      R.asunto = `Factura de tu pedido ${p.numero}`;
      R.html = plantilla('Tu factura 🧾', `Hola ${esc(p.nombre)}, te dejamos el comprobante de tu compra.${num(p)}${caja(facturaHtml(p.factura))}`); break;
  }
  return R;
}
function facturaHtml(f) { return /^https?:\/\//i.test(f) ? `<a href="${esc(f)}" style="color:#39ff14;font-weight:bold">Ver factura</a>` : `N° <b>${esc(f)}</b>`; }
async function avisar(env, p, tipo, extra) { const m = mailCliente(env, p, tipo, extra); return mail(env, p.email, m.asunto, m.html); }
async function avisarDueno(env, asunto, cuerpo) { if (env.MAIL_OWNER) await mail(env, env.MAIL_OWNER, asunto, plantilla(asunto, cuerpo)); }

/* ── PEDIDOS ── */
/* Captcha Turnstile: si TURNSTILE_SECRET está cargado, sin captcha válido no hay pedido */
async function captchaOk(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true;
  if (!token || String(token).length > 2048) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: String(token), remoteip: ip })
    });
    const j = await r.json();
    if (!j.success) console.log('CAPTCHA rechazado', JSON.stringify(j['error-codes'] || []));
    return !!j.success;
  } catch (e) { console.log('CAPTCHA sin respuesta'); return false; }
}

async function crearPedido(req, env) {
  const ip = ipDe(req);
  if (!(await limite(env, 'pedi:' + ip, 30, H)) || await bloqueado(env, 'ped:' + ip, 6, H)) return { ok: false, error: 'Hiciste muchos pedidos seguidos. Esperá un rato o escribinos por WhatsApp.' };
  let b; try { b = await req.json(); } catch (e) { return { ok: false, error: 'Datos inválidos' }; }
  if (!(await captchaOk(env, b.captcha, ip))) return { ok: false, error: 'captcha' };
  const nombre = String(b.nombre || '').trim().slice(0, 120), email = String(b.email || '').trim().slice(0, 160);
  const entrega = b.entrega === 'envio' ? 'envio' : 'retiro', pago = b.pago === 'mp' ? 'mp' : 'transferencia';
  if (!nombre) return { ok: false, error: 'Falta el nombre' };
  if (!emailOk(email)) return { ok: false, error: 'Email inválido' };
  if (entrega === 'envio' && !String(b.direccion || '').trim()) return { ok: false, error: 'Falta la dirección' };
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 60) return { ok: false, error: 'Carrito vacío' };

  /* Los precios SIEMPRE salen de la tienda publicada en el Worker, nunca del navegador */
  const cfg = await leerConfig(env);
  if (!cfg || !Array.isArray(cfg.productos)) return { ok: false, error: 'La tienda todavía no está publicada. Probá en un rato.' };
  const P = {}; cfg.productos.forEach(p => { P[p.id] = p; });
  const items = b.items.map(i => ({ id: String(i.id || '').slice(0, 60), color: String(i.color || '').slice(0, 40), quantity: Math.floor(Number(i.quantity)) }));
  if (items.some(i => !P[i.id] || !(i.quantity >= 1))) return { ok: false, error: 'Un producto ya no está disponible. Recargá la página.' };
  const tot = agrupar(items);
  for (const [id, q] of Object.entries(tot)) if (q > MAX_UNIDADES) return { ok: false, error: `Máximo ${MAX_UNIDADES} unidades de ${P[id].nombre} por pedido. Para más, escribinos por WhatsApp.` };
  for (const i of items) {
    const p = P[i.id];
    if ((p.colores || []).length && !p.colores.includes(i.color)) return { ok: false, error: 'Elegí un color válido para ' + p.nombre };
    if (!(p.colores || []).length) i.color = '';
    let u = Number(p.precio) || 0;
    (p.tiers || []).slice().sort((x, y) => x.min - y.min).forEach(t => { if (tot[i.id] >= t.min) u = Number(t.precio); });
    i.unit_price = u; i.title = p.nombre + (i.color ? ' (' + i.color + ')' : '');
  }
  const pg = (cfg.pagos || []).find(x => x.id === pago && x.on);
  if (!pg) return { ok: false, error: 'Esa forma de pago no está disponible' };
  if (pago === 'mp' && !(cfg.mp && cfg.mp.auto && env.MP_ACCESS_TOKEN)) return { ok: false, error: 'Mercado Pago no está disponible ahora' };
  const minimo = Number((cfg.carrito || {}).minimo) || 0;
  const sub = items.reduce((a, i) => a + i.quantity * i.unit_price, 0);
  if (minimo > 0 && sub < minimo) return { ok: false, error: 'El pedido mínimo es ' + plata(minimo) };
  const subtotal = Math.round(sub + sub * (Number(pg.ajuste) || 0) / 100);

  /* Entrega y zona: no se toma un envío a una zona donde no llegás */
  const E = cfg.envios || {};
  let envio = 0, cotizar = 0, zona = '';
  if (entrega === 'retiro' && !(E.retiro && E.retiro.on)) return { ok: false, error: 'El retiro no está disponible' };
  if (entrega === 'envio') {
    if (!(E.envio && E.envio.on)) return { ok: false, error: 'No estamos haciendo envíos' };
    const Z = E.zonas || [];
    if (Z.length) {
      const z = Z.find(x => x.nombre === b.zona);
      if (z) { zona = z.nombre; if (z.precio === null || z.precio === '' || z.precio === undefined) cotizar = 1; else envio = Number(z.precio) || 0; }
      else if (E.otrasZonas && b.zona === 'Otra zona') { zona = 'Otra zona'; cotizar = 1; }
      else return { ok: false, error: 'No hacemos envíos a esa zona. Podés elegir retiro en el kiosco.' };
    } else cotizar = 1;
    if (!cotizar && Number(E.gratisDesde) > 0 && sub >= Number(E.gratisDesde)) envio = 0;
    if (pago === 'mp' && cotizar) return { ok: false, error: 'Con envío a cotizar, el pago es por transferencia' };
  }
  const total = subtotal + envio;
  /* Si el precio cambió desde que el cliente armó el carrito, no se crea el pedido: se le muestra el nuevo total */
  if (b.total_visto !== undefined && Math.abs(total - Number(b.total_visto)) > 1) return { ok: false, error: 'precio_cambio', total };

  const pend = await env.DB.prepare("SELECT COUNT(*) AS c FROM pedidos WHERE lower(email) = ? AND estado = 'pendiente'").bind(email.toLowerCase()).first();
  if (pend.c >= MAX_PENDIENTES_EMAIL) return { ok: false, error: 'Ya tenés pedidos pendientes de pago. Pagá o esperá a que venzan antes de hacer otro.' };
  if (!(await limite(env, 'pedm:' + email.toLowerCase(), 4, H))) return { ok: false, error: 'Demasiados pedidos con ese email. Esperá un rato.' };

  const res = await reservar(env, items);
  if (!res.ok) return res;
  await limite(env, 'ped:' + ip, 1e6, H);

  const horas = Math.min(72, Math.max(1, Number((cfg.legal || {}).reservaHoras) || 24));
  const ahora = Date.now(), vence = ahora + (pago === 'mp' ? 2 * H : horas * H);
  const r = await env.DB.prepare(`INSERT INTO pedidos (numero, creado, estado, pago, nombre, email, tel, entrega, direccion, notas, items, subtotal, total, envio_costo, envio_cotizar, zona, vence, reservado, ip)
    VALUES ('', ?, 'pendiente', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
    .bind(ahora, pago, nombre, email, String(b.tel || '').slice(0, 40), entrega, entrega === 'envio' ? String(b.direccion || '').trim().slice(0, 300) : '',
      String(b.notas || '').trim().slice(0, 500), JSON.stringify(items), subtotal, total, envio, cotizar, zona, vence, ip).run();
  const n = r.meta.last_row_id, numero = 'CP-' + pad(n);
  await env.DB.prepare('UPDATE pedidos SET numero = ? WHERE n = ?').bind(numero, n).run();
  const p = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(n).first());

  const m = await avisar(env, p, 'nuevo');
  await avisarDueno(env, `Pedido nuevo ${numero} — ${plata(p.total)}`,
    `${num(p)}${caja(resumen(p))}<p><b>${esc(p.nombre)}</b> · ${esc(p.email)} · ${esc(p.tel)}<br>${entregaTxt(p)} · ${pago === 'mp' ? 'Mercado Pago' : 'Transferencia'}${p.notas ? '<br>Aclaraciones: ' + esc(p.notas) : ''}</p>${m.ok ? '' : '<p style="color:#ff6b6b">⚠️ El mail al cliente no salió: ' + esc(m.error) + '</p>'}`);
  return { ok: true, numero, total: p.total, vence, cotizar: !!cotizar };
}

async function accionAdmin(req, env) {
  const b = await req.json().catch(() => ({}));
  const p = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(Number(b.n)).first());
  if (!p) return { ok: false, error: 'No encontré ese pedido' };
  const up = (sql, ...v) => env.DB.prepare(`UPDATE pedidos SET ${sql} WHERE n = ?`).bind(...v, p.n).run();
  const recargar = async () => parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(p.n).first());
  let m = null;

  if (b.accion === 'estado') {
    const to = b.estado, de = p.estado;
    const ok = { confirmado: ['pendiente', 'revisar', 'vencido'], armado: ['confirmado'], listo: ['armado'], entregado: ['listo'] }[to];
    if (!ok || !ok.includes(de)) return { ok: false, error: `No se puede pasar de ${de} a ${to}` };
    if (to === 'confirmado') {
      let nota = null;
      if (!p.reservado) { const r = await reservar(env, p.items); if (!r.ok) { await forzar(env, p.items); nota = 'Ojo: al reactivar no alcanzaba el stock de un producto.'; } }
      await up('estado = ?, reservado = 1, vence = NULL, nota = ?', 'confirmado', nota);
    } else if (to === 'listo') {
      await up('estado = ?, retira_hasta = ?', 'listo', p.entrega === 'retiro' ? habiles(Date.now(), 72) : null);
    } else if (to === 'entregado') {
      await up('estado = ?, entregado_en = ?', 'entregado', Date.now());
    } else await up('estado = ?', to);
    m = await avisar(env, await recargar(), to);
  } else if (b.accion === 'cancelar') {
    if (p.estado === 'entregado' || p.estado === 'cancelado') return { ok: false, error: 'Ese pedido ya está ' + p.estado };
    if (p.reservado) await liberar(env, p.items);
    const motivo = String(b.motivo || '').trim().slice(0, 300);
    await up("estado = 'cancelado', reservado = 0, nota = ?", motivo ? 'Cancelado: ' + motivo : null);
    m = await avisar(env, await recargar(), 'cancelado', motivo);
  } else if (b.accion === 'envio') {
    const c = Number(b.costo);
    if (p.entrega !== 'envio' || !(c >= 0)) return { ok: false, error: 'Costo de envío inválido' };
    await up('envio_costo = ?, envio_cotizar = 0, total = ?', c, (p.subtotal || 0) + c);
    m = await avisar(env, await recargar(), 'envio');
  } else if (b.accion === 'factura') {
    const f = String(b.factura || '').trim().slice(0, 500);
    await up('factura = ?', f);
    if (!f) return { ok: true };
    m = await avisar(env, await recargar(), 'factura');
  } else return { ok: false, error: 'Acción desconocida' };

  return { ok: true, mail: !!(m && m.ok), mailError: m && !m.ok ? m.error : undefined };
}

/* ── MERCADO PAGO ── */
async function crearPreferencia(req, env) {
  if (!env.MP_ACCESS_TOKEN) return { ok: false, error: 'Falta MP_ACCESS_TOKEN' };
  const b = await req.json().catch(() => ({}));
  const p = await env.DB.prepare('SELECT * FROM pedidos WHERE numero = ?').bind(String(b.numero || '')).first();
  if (!p || p.pago !== 'mp') return { ok: false, error: 'Pedido inválido' };
  if (p.estado !== 'pendiente') return { ok: false, error: 'El pedido ya no está pendiente (' + p.estado + ')' };
  if (Date.now() > p.creado + 2 * H) return { ok: false, error: 'La reserva de este pedido venció. Hacé el pedido de nuevo.' };
  let volver = String(b.volver || '');
  try { const u = new URL(volver), L = origenes(env); if (L.length && !L.includes(u.origin)) return { ok: false, error: 'Origen no permitido' }; }
  catch (e) { return { ok: false, error: 'Dirección de vuelta inválida' }; }
  volver += (volver.includes('?') ? '&' : '?') + 'mp=1';
  const vence = p.creado + 2 * H;   // la reserva no se estira aunque se reintente el pago
  const cuotas = Math.floor(Number(b.cuotas) || 0);
  const pref = {
    items: [{ id: p.numero, title: `Pedido ${p.numero} — Kiosco Checkpoint`, quantity: 1, unit_price: Math.round(p.total * 100) / 100, currency_id: 'ARS' }],
    payer: { name: p.nombre, email: p.email },
    external_reference: p.numero,
    back_urls: { success: volver, failure: volver, pending: volver },
    auto_return: 'approved',
    notification_url: new URL(req.url).origin + '/webhook',
    statement_descriptor: 'CHECKPOINT',
    expires: true, expiration_date_to: isoAR(vence),
    binary_mode: true,   // solo aprobado o rechazado: nada de pagos "pendientes" que se acreditan días después
    payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }] }   // sin Rapipago/Pago Fácil: se pagan cuando la reserva ya venció
  };
  if (cuotas > 0) pref.payment_methods.installments = cuotas;
  const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.MP_ACCESS_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(pref)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.init_point) { console.log('MP PREFERENCIA ERROR', r.status, JSON.stringify(j)); return { ok: false, error: 'Mercado Pago no respondió bien' }; }
  return { ok: true, init_point: j.init_point };
}

async function procesarPago(env, id) {
  if (!env.MP_ACCESS_TOKEN || !/^\d+$/.test(String(id))) return null;
  const r = await fetch('https://api.mercadopago.com/v1/payments/' + id, { headers: { Authorization: 'Bearer ' + env.MP_ACCESS_TOKEN } });
  if (!r.ok) { console.log('PAGO no encontrado', id, r.status); return null; }
  const x = await r.json(), ref = x.external_reference, amount = Number(x.transaction_amount) || 0, status = x.status;
  console.log('PAGO', id, 'ref', ref, 'estado', status, 'monto', amount, x.currency_id);
  /* Devoluciones, contracargos o reclamos sobre un pago que ya confirmó un pedido */
  if (ref && ['refunded', 'charged_back', 'cancelled', 'in_mediation'].includes(status)) {
    const q = await env.DB.prepare('SELECT * FROM pedidos WHERE numero = ? AND mp_id = ?').bind(ref, String(id)).first();
    if (q && !['cancelado', 'revisar'].includes(q.estado)) {
      const nota = `Mercado Pago marcó el pago ${id} como "${status}" (devolución, contracargo o reclamo). No entregues sin revisar.`;
      await env.DB.prepare("UPDATE pedidos SET estado = 'revisar', nota = ? WHERE n = ?").bind(nota, q.n).run();
      await avisarDueno(env, `⚠️ ${status} en el pedido ${ref}`, '<p>' + esc(nota) + '</p>');
    }
  }
  if (status !== 'approved' || !ref) return { status, amount, ref };
  const p = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE numero = ?').bind(ref).first());
  if (!p) { console.log('PAGO sin pedido', ref); return { status, amount, ref }; }
  if (p.mp_id === String(id)) return { status, amount, ref };           // ya procesado
  if (['pendiente', 'vencido'].includes(p.estado)) {
    let nota = null;
    if (!p.reservado) { const rr = await reservar(env, p.items); if (!rr.ok) { await forzar(env, p.items); nota = 'El pago llegó con la reserva vencida y no alcanzaba el stock: revisalo.'; } }
    const raro = Math.abs(amount - p.total) > 1 || x.currency_id !== 'ARS';
    if (raro) nota = `El monto pagado (${plata(amount)}) no coincide con el pedido (${plata(p.total)}). Mirá el pago ${id} en Mercado Pago.`;
    await env.DB.prepare('UPDATE pedidos SET estado = ?, mp_id = ?, reservado = 1, vence = NULL, nota = ? WHERE n = ?')
      .bind(raro ? 'revisar' : 'confirmado', String(id), nota, p.n).run();
    const q = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(p.n).first());
    if (!raro) await avisar(env, q, 'confirmado');
    await avisarDueno(env, `${raro ? '⚠️ REVISAR' : 'Pago aprobado'} ${ref} — ${plata(amount)}`, `${num(q)}${caja(resumen(q))}<p>${esc(q.nombre)} · ${esc(q.email)}<br>ID de pago Mercado Pago: ${id}</p>${nota ? '<p style="color:#ff6b6b">' + esc(nota) + '</p>' : ''}`);
  } else {
    await env.DB.prepare('UPDATE pedidos SET mp_id = ?, nota = ? WHERE n = ?').bind(String(id), `Llegó un pago aprobado (${id}) con el pedido ${p.estado}. Revisalo.`, p.n).run();
    await avisarDueno(env, `⚠️ Pago a un pedido ${p.estado}: ${ref}`, `<p>Llegó el pago ${id} por ${plata(amount)} y el pedido estaba ${esc(p.estado)}.</p>`);
  }
  return { status, amount, ref };
}

/* ── ARREPENTIMIENTO ── */
async function arrepentimiento(req, env) {
  if (!(await limite(env, 'arr:' + ipDe(req), 10, H))) return { ok: false, error: 'Demasiados intentos. Esperá un rato o escribinos por WhatsApp.' };
  const b = await req.json().catch(() => ({}));
  let numero = String(b.numero || '').trim().toUpperCase().replace(/\s/g, '');
  if (/^\d+$/.test(numero)) numero = 'CP-' + pad(Number(numero));
  if (/^CP\d+$/.test(numero)) numero = 'CP-' + pad(Number(numero.slice(2)));
  const email = String(b.email || '').trim().toLowerCase();
  const p = await env.DB.prepare('SELECT * FROM pedidos WHERE numero = ? AND lower(email) = ?').bind(numero, email).first();
  if (!p) return { ok: false, error: 'El N° de orden y el email no coinciden con ninguna compra.' };
  const ya = await env.DB.prepare("SELECT codigo FROM arrepentimientos WHERE n = ? AND estado = 'nuevo'").bind(p.n).first();
  if (ya) return { ok: true, codigo: ya.codigo };
  const motivo = String(b.motivo || '').trim().slice(0, 500), ahora = Date.now();
  const r = await env.DB.prepare('INSERT INTO arrepentimientos (codigo, n, numero, nombre, email, motivo, creado, estado) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind('', p.n, p.numero, p.nombre, p.email, motivo, ahora, 'nuevo').run();
  const codigo = 'AR-' + pad(r.meta.last_row_id);
  await env.DB.prepare('UPDATE arrepentimientos SET codigo = ? WHERE id = ?').bind(codigo, r.meta.last_row_id).run();
  await mail(env, p.email, `Constancia de arrepentimiento ${codigo}`, plantilla('Registramos tu arrepentimiento',
    `Hola ${esc(p.nombre)}, recibimos tu solicitud para revocar la compra del pedido <b>${esc(p.numero)}</b>.${caja(`Código de constancia: <b style="color:#39ff14;font-size:18px">${codigo}</b><br>Fecha: ${fecha(ahora)}`)}<p>Nos vamos a comunicar con vos para coordinar la devolución. Los gastos de devolución corren por nuestra cuenta.</p>`));
  await avisarDueno(env, `Arrepentimiento ${codigo} — pedido ${p.numero}`,
    `<p>${esc(p.nombre)} · ${esc(p.email)}<br>Pedido ${esc(p.numero)} · ${plata(p.total)}${motivo ? '<br>Motivo: ' + esc(motivo) : ''}</p><p>Gestionalo y marcalo como resuelto en el panel.</p>`);
  return { ok: true, codigo };
}

/* ── FOTOS Y VIDEOS (R2) ── */
const TIPOS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
async function subirMedia(req, env) {
  if (!env.MEDIA) return { ok: false, error: 'sin_media' };
  const tipo = (req.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!TIPOS[tipo]) return { ok: false, error: 'Formato no soportado: ' + tipo };
  const largo = Number(req.headers.get('Content-Length') || 0);
  if (largo > MAX_MEDIA) return { ok: false, error: 'El archivo supera los 60 MB' };
  const key = 'm/' + Date.now().toString(36) + '-' + crypto.randomUUID().slice(0, 8) + '.' + TIPOS[tipo];
  await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: tipo, cacheControl: 'public, max-age=31536000, immutable' } });
  return { ok: true, url: new URL(req.url).origin + '/' + key.replace(/^m\//, 'media/') };
}
async function servirMedia(req, env, key) {
  if (!env.MEDIA || !/^m\/[\w.-]+$/.test(key)) return new Response('No encontrado', { status: 404 });
  const cache = caches.default, ck = new Request(req.url, { method: 'GET' }), rh = req.headers.get('Range');
  if (!rh) { const c = await cache.match(ck); if (c) return c; }
  const head = await env.MEDIA.head(key);
  if (!head) return new Response('No encontrado', { status: 404 });
  const base = { 'Content-Type': head.httpMetadata?.contentType || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', ETag: head.httpEtag };
  const m = rh && /^bytes=(\d*)-(\d*)$/.exec(rh.trim());
  if (m) {
    const size = head.size;
    let ini = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
    let fin = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (ini > fin || ini >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const o = await env.MEDIA.get(key, { range: { offset: ini, length: fin - ini + 1 } });
    return new Response(o.body, { status: 206, headers: { ...base, 'Content-Range': `bytes ${ini}-${fin}/${size}`, 'Content-Length': String(fin - ini + 1) } });
  }
  const o = await env.MEDIA.get(key);
  const res = new Response(o.body, { headers: { ...base, 'Content-Length': String(head.size) } });
  if (head.size < 20 * 1024 * 1024) await cache.put(ck, res.clone());
  return res;
}

/* ── RUTAS ── */
async function rutas(req, env, ctx) {
  const url = new URL(req.url), r = url.pathname.replace(/\/+$/, '') || '/', M = req.method;
  if (M === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
  if (M === 'GET' && r.startsWith('/media/')) return servirMedia(req, env, 'm/' + r.slice(7));
  if (r === '/salud') return J(req, env, { ok: true, token: !!env.MP_ACCESS_TOKEN, db: !!env.DB, admin: !!env.ADMIN_PASSWORD, mail: !!(env.RESEND_API_KEY && env.MAIL_FROM), media: !!env.MEDIA, captcha: !!env.TURNSTILE_SECRET });

  /* Webhook de Mercado Pago (responde 200 siempre) */
  if (r === '/webhook') {
    let id = url.searchParams.get('data.id') || url.searchParams.get('id'), tipo = url.searchParams.get('type') || url.searchParams.get('topic');
    if (M === 'POST') { const b = await req.json().catch(() => ({})); id = id || (b.data && b.data.id); tipo = tipo || b.type || b.topic; }
    if (env.DB && id && (!tipo || tipo === 'payment')) { await prep(env); ctx.waitUntil(procesarPago(env, id).catch(e => console.log('PAGO error', e.message))); }
    return new Response('ok');
  }

  if (!env.DB) return J(req, env, { ok: false, error: 'Falta conectar la base (DB)' }, 500);
  await prep(env);

  if (M === 'GET' && r === '/config') {
    const c = await leerConfig(env);
    if (c) delete c.pinHash;
    return new Response(JSON.stringify({ ok: true, config: c }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req, env) } });
  }
  if (M === 'GET' && r === '/stock') {
    await barrer(env);
    const { results } = await env.DB.prepare('SELECT id, qty FROM stock WHERE qty IS NOT NULL').all();
    const s = {}; results.forEach(x => { s[x.id] = Math.max(0, x.qty); });
    return J(req, env, { ok: true, stock: s });
  }
  if (M === 'POST' && r === '/pedido') { await barrer(env); return J(req, env, await crearPedido(req, env)); }
  if (M === 'POST' && r === '/crear') {
    if (!(await limite(env, 'mp:' + ipDe(req), 15, H))) return J(req, env, { ok: false, error: 'Demasiados intentos. Esperá un rato.' });
    return J(req, env, await crearPreferencia(req, env));
  }
  if (M === 'GET' && r === '/estado') {
    const x = await procesarPago(env, url.searchParams.get('id'));
    return J(req, env, x ? { ok: true, ...x } : { ok: false });
  }
  if (M === 'POST' && r === '/arrepentimiento') return J(req, env, await arrepentimiento(req, env));

  /* ── ADMIN ── */
  if (r.startsWith('/admin/')) {
    const a = await esAdmin(req, env);
    if (a === 'bloqueado') return J(req, env, { ok: false, error: 'Demasiadas contraseñas incorrectas. Esperá 15 minutos.' }, 429);
    if (!a) return J(req, env, { ok: false, error: 'Contraseña incorrecta' }, 401);
    if (r === '/admin/login') return J(req, env, { ok: true, media: !!env.MEDIA });
    if (r === '/admin/pedidos') {
      await barrer(env);
      const { results } = await env.DB.prepare(`SELECT * FROM pedidos ORDER BY CASE estado WHEN 'revisar' THEN 0 WHEN 'pendiente' THEN 1 WHEN 'confirmado' THEN 2 WHEN 'armado' THEN 3 WHEN 'listo' THEN 4 ELSE 9 END, n DESC LIMIT 300`).all();
      return J(req, env, { ok: true, pedidos: results.map(parse) });
    }
    if (r === '/admin/pedido' && M === 'POST') return J(req, env, await accionAdmin(req, env));
    if (r === '/admin/arrepentimientos') {
      const { results } = await env.DB.prepare('SELECT a.*, p.creado AS pedido_creado, p.entregado_en, p.total FROM arrepentimientos a LEFT JOIN pedidos p ON p.n = a.n ORDER BY a.id DESC LIMIT 200').all();
      return J(req, env, { ok: true, items: results });
    }
    if (r === '/admin/arrepentimiento' && M === 'POST') {
      const b = await req.json().catch(() => ({}));
      await env.DB.prepare("UPDATE arrepentimientos SET estado = 'resuelto', nota = ? WHERE id = ?").bind(String(b.nota || ''), Number(b.id)).run();
      return J(req, env, { ok: true });
    }
    if (r === '/admin/stock' && M === 'GET') {
      const { results } = await env.DB.prepare('SELECT id, qty FROM stock WHERE qty IS NOT NULL').all();
      const s = {}; results.forEach(x => { s[x.id] = x.qty; });
      return J(req, env, { ok: true, stock: s });
    }
    if (r === '/admin/stock' && M === 'POST') {
      const b = await req.json().catch(() => ({}));
      for (const it of (b.items || [])) {
        const id = String(it.id || ''); if (!id) continue;
        if (it.qty === null || it.qty === '' || it.qty === undefined) await env.DB.prepare('DELETE FROM stock WHERE id = ?').bind(id).run();
        else await env.DB.prepare('INSERT INTO stock (id, qty) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET qty = excluded.qty').bind(id, Math.max(0, Math.floor(Number(it.qty)))).run();
      }
      return J(req, env, { ok: true });
    }
    if (r === '/admin/config' && M === 'POST') {
      const txt = await req.text();
      if (txt.length > 1900000) return J(req, env, { ok: false, error: 'La configuración pesa demasiado. Subí las fotos con el Worker conectado a R2 (no como archivo dentro de la página).' });
      let b; try { b = JSON.parse(txt); } catch (e) { return J(req, env, { ok: false, error: 'JSON inválido' }); }
      if (!b.config || !Array.isArray(b.config.productos)) return J(req, env, { ok: false, error: 'Configuración inválida' });
      await env.DB.prepare("INSERT INTO config (k, v, t) VALUES ('tienda', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, t = excluded.t").bind(JSON.stringify(b.config), Date.now()).run();
      return J(req, env, { ok: true });
    }
    if (r === '/admin/media' && M === 'POST') return J(req, env, await subirMedia(req, env));
    if (r === '/admin/media-borrar' && M === 'POST') {
      const b = await req.json().catch(() => ({})), mm = /\/media\/([\w.-]+)$/.exec(String(b.url || ''));
      if (env.MEDIA && mm) await env.MEDIA.delete('m/' + mm[1]);
      return J(req, env, { ok: true });
    }
    if (r === '/admin/export') {
      const ped = (await env.DB.prepare('SELECT * FROM pedidos ORDER BY n').all()).results.map(parse);
      const arr = (await env.DB.prepare('SELECT * FROM arrepentimientos ORDER BY id').all()).results;
      const stk = (await env.DB.prepare('SELECT id, qty FROM stock').all()).results;
      return J(req, env, { ok: true, generado: new Date().toISOString(), pedidos: ped, arrepentimientos: arr, stock: stk, config: await leerConfig(env) });
    }
    if (r === '/admin/mail-prueba') {
      if (!env.MAIL_OWNER) return J(req, env, { ok: false, error: 'Falta MAIL_OWNER en las variables del Worker' });
      const m = await mail(env, env.MAIL_OWNER, 'Mail de prueba — Kiosco Checkpoint', plantilla('¡Funciona! ✅', '<p>Si estás leyendo esto, Resend está bien configurado y los mails a tus clientes van a salir.</p>'));
      return J(req, env, m.ok ? { ok: true, to: env.MAIL_OWNER } : m);
    }
  }
  return J(req, env, { ok: false, error: 'Ruta desconocida' }, 404);
}

export default {
  async fetch(req, env, ctx) {
    try { return await rutas(req, env, ctx); }
    catch (e) { console.log('ERROR', e.stack || e.message); return J(req, env, { ok: false, error: 'Error interno: ' + e.message }, 500); }
  },
  async scheduled(ev, env, ctx) { if (env.DB) { await prep(env); ctx.waitUntil(barrer(env)); } }
};
