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
const VERSION_WORKER = '2026-12-31';   // se ve en /salud: sirve para saber si Cloudflare tiene este archivo
const MAX_UNIDADES = 30;          // tope por producto en un pedido (evita que alguien acapare el stock)
const MAX_PENDIENTES_EMAIL = 2;   // pedidos sin pagar a la vez por email

/* ── BASE DE DATOS (se crea y se actualiza sola) ── */
const TABLAS = {
  pedidos: {
    n: 'INTEGER PRIMARY KEY AUTOINCREMENT', numero: 'TEXT', creado: 'INTEGER', estado: 'TEXT', pago: 'TEXT',
    nombre: 'TEXT', email: 'TEXT', tel: 'TEXT', entrega: 'TEXT', direccion: 'TEXT', notas: 'TEXT', items: 'TEXT',
    subtotal: 'REAL', total: 'REAL', envio_costo: 'REAL DEFAULT 0', vence: 'INTEGER', retira_hasta: 'INTEGER',
    entregado_en: 'INTEGER', factura: 'TEXT', nota: 'TEXT', mp_id: 'TEXT', reservado: 'INTEGER DEFAULT 0',
    zona: 'TEXT', envio_cotizar: 'INTEGER DEFAULT 0', ip: 'TEXT', devuelto: 'REAL DEFAULT 0',
    dni: 'TEXT', empresa: 'TEXT', fact: 'TEXT', modo: 'TEXT', seguimiento: 'TEXT', novedades: 'INTEGER DEFAULT 0', clave: 'TEXT', cupon: 'TEXT', descuento: 'REAL DEFAULT 0'
  },
  stock: { id: 'TEXT PRIMARY KEY', qty: 'INTEGER' },
  arrepentimientos: {
    id: 'INTEGER PRIMARY KEY AUTOINCREMENT', codigo: 'TEXT', n: 'INTEGER', numero: 'TEXT', nombre: 'TEXT',
    email: 'TEXT', motivo: 'TEXT', creado: 'INTEGER', estado: "TEXT DEFAULT 'nuevo'", nota: 'TEXT'
  },
  config: { k: 'TEXT PRIMARY KEY', v: 'TEXT', t: 'INTEGER' },
  limites: { k: 'TEXT PRIMARY KEY', n: 'INTEGER', t: 'INTEGER' },
  movs: { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', t: 'INTEGER', prod: 'TEXT', delta: 'INTEGER', queda: 'INTEGER', motivo: 'TEXT', ref: 'TEXT' },
  mails: { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', t: 'INTEGER', para: 'TEXT', asunto: 'TEXT', ok: 'INTEGER', error: 'TEXT', ref: 'TEXT' },
  avisos: { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', prod: 'TEXT', email: 'TEXT', creado: 'INTEGER', enviado: 'INTEGER', intentos: 'INTEGER DEFAULT 0' },
  cambios: { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', t: 'INTEGER', g: 'TEXT', ref: 'TEXT', nombre: 'TEXT', campo: 'TEXT', antes: 'TEXT', desp: 'TEXT', disp: 'TEXT', nv: 'INTEGER', ruta: 'TEXT', crudo: 'TEXT' },
  errores: { k: 'TEXT PRIMARY KEY', t: 'INTEGER', primera: 'INTEGER', n: 'INTEGER', origen: 'TEXT', msg: 'TEXT', det: 'TEXT', ref: 'TEXT', visto: 'INTEGER DEFAULT 0' },
  gastos: { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', fecha: 'TEXT', categoria: 'TEXT', detalle: 'TEXT', monto: 'REAL', creado: 'INTEGER' }
};
const INDICES = ['ix_numero ON pedidos(numero)', 'ix_estado ON pedidos(estado, vence)', 'ix_creado ON pedidos(creado)', 'ix_clave ON pedidos(clave)', 'ix_email ON pedidos(lower(email))', 'ix_cupon ON pedidos(cupon)', 'ix_avisos ON avisos(prod, enviado)', 'ix_movs_t ON movs(t)', 'ix_mails_t ON mails(t)', 'ix_cambios_t ON cambios(t)', 'ix_cambios_ref ON cambios(ref)', 'ix_errores_t ON errores(t)', 'ix_gastos_f ON gastos(fecha)'];
const ESQUEMA = JSON.stringify([TABLAS, INDICES]);
let LISTA = false;
/* Al arrancar alcanza con una consulta: solo si cambió la estructura se revisan las tablas.
   Cada pedido hace su propia espera: en Workers, esperar la promesa de otro pedido puede dejarlo colgado */
async function prep(env) { if (!env.DB || LISTA) return; await preparar(env); LISTA = true; }
async function preparar(env) {
  try { const r = await env.DB.prepare("SELECT v FROM config WHERE k = 'esquema'").first(); if (r && r.v === ESQUEMA) return; } catch (e) {}   // base nueva: todavía no hay tablas
  const T = Object.entries(TABLAS);
  await env.DB.batch(T.map(([t, cols]) => env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${t} (${Object.entries(cols).map(([c, d]) => c + ' ' + d).join(', ')})`)));
  await Promise.all(T.map(async ([t, cols]) => {
    const { results } = await env.DB.prepare(`PRAGMA table_info(${t})`).all(), hay = new Set(results.map(r => r.name));
    for (const [c, d] of Object.entries(cols)) if (!hay.has(c)) {
      try { await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${d.replace('PRIMARY KEY AUTOINCREMENT', '').replace('PRIMARY KEY', '')}`).run(); }
      catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }   // otra copia del Worker la agregó al mismo tiempo
    }
  }));
  await env.DB.batch([...INDICES.map(i => env.DB.prepare('CREATE INDEX IF NOT EXISTS ' + i)),
    env.DB.prepare("INSERT INTO config (k, v, t) VALUES ('esquema', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, t = excluded.t").bind(ESQUEMA, Date.now())]);
}

/* ── UTILIDADES ── */
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plata = n => (n < 0 ? '-' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('es-AR');
const pad = n => String(n).padStart(4, '0');
const fecha = ms => new Date(ms).toLocaleString('es-AR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false }) + ' hs';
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
  const r = await env.DB.prepare(`INSERT INTO limites (k, n, t) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET
    n = CASE WHEN ?2 - limites.t > ?3 THEN 1 ELSE limites.n + 1 END, t = CASE WHEN ?2 - limites.t > ?3 THEN ?2 ELSE limites.t END RETURNING n`).bind(k, Date.now(), ms).first();
  return r.n <= max;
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

/* ── HISTORIAL DE CAMBIOS Y PROBLEMAS ──
   Anotar nunca frena una venta ni una publicación: si falla, se sigue igual */
const corto = (v, l) => { const x = v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v); return /^data:/.test(x) ? '(archivo)' : x.length > l ? x.slice(0, l) + '…' : x; };
const CAMBIO_SQL = 'INSERT INTO cambios (t, g, ref, nombre, campo, antes, desp, disp, nv, ruta, crudo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
/* Para «Volver atrás»: dónde va el valor y cuál era. '~' = antes no había nada. Si pesa mucho, el cambio se ve pero no se puede recuperar */
const crudoDe = x => { if (!x.ruta) return null; const j = x.crudo === undefined ? '~' : JSON.stringify(x.crudo); return j.length > 30000 ? null : j; };
async function anotarCambios(env, L, disp, nv) {
  try { const t = Date.now(); if (L.length) await env.DB.batch(L.map(x => env.DB.prepare(CAMBIO_SQL).bind(t, x.g, x.ref || null, corto(x.nombre, 160), x.campo, corto(x.antes, 400), corto(x.desp, 400), disp || null, nv || null, crudoDe(x) === null ? null : JSON.stringify(x.ruta), crudoDe(x)))); }
  catch (e) { console.log('CAMBIOS error', e.message); }
}
/* Lo que se guarda mientras se escribe (costos): una sola línea con el primer y el último valor */
async function anotarSeguido(env, x, disp) {
  try {
    const u = await env.DB.prepare('SELECT id, antes FROM cambios WHERE ref IS ? AND campo = ? AND t > ? ORDER BY id DESC LIMIT 1').bind(x.ref || null, x.campo, Date.now() - 10 * 60e3).first();
    if (!u) return anotarCambios(env, [x], disp);
    await env.DB.prepare(u.antes === corto(x.desp, 400) ? 'DELETE FROM cambios WHERE id = ?3' : 'UPDATE cambios SET desp = ?1, t = ?2 WHERE id = ?3').bind(corto(x.desp, 400), Date.now(), u.id).run();
  } catch (e) { console.log('CAMBIOS error', e.message); }
}
async function quien(env) { const L = await leerPrivado(env, 'lock'); return L && L.sid ? L.disp || '' : ''; }
/* Un mismo problema repetido suma en su línea, no llena la lista */
async function anotarError(env, origen, msg, det, ref) {
  try {
    if (!env.DB) return; const m = corto(msg || 'Error', 200), t = Date.now();
    await env.DB.prepare('INSERT INTO errores (k, t, primera, n, origen, msg, det, ref, visto) VALUES (?1, ?2, ?2, 1, ?3, ?4, ?5, ?6, 0) ON CONFLICT(k) DO UPDATE SET t = excluded.t, n = errores.n + 1, det = excluded.det, ref = COALESCE(excluded.ref, errores.ref), visto = 0')
      .bind(origen + '|' + m, t, origen, m, corto(det, 500), ref || null).run();
  } catch (e) { console.log('ERRORES error', e.message); }
}
const vacio = v => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const igualV = (a, b) => (vacio(a) && vacio(b)) || JSON.stringify(a) === JSON.stringify(b);
const PCAMPOS = { nombre: 'Nombre', precio: 'Precio', antes: 'Precio tachado', desc: 'Descripción', tag: 'Etiqueta', ojo: 'Aviso importante', cat: 'Categoría', disp: 'Disponibilidad', plazo: 'Plazo de entrega', promo: 'En promociones', oculto: 'Oculto en la tienda', tiers: 'Precio por cantidad', colores: 'Colores', rel: 'Relacionados', tam: 'Tamaño en la página', emoji: 'Emoji', img3d: 'Foto 3D', fcol: 'Color de cada foto', encs: 'Encuadre de fotos', img3c: 'Colores en 3D', red3: 'Forma del 3D' };
const DISPO = { pedido: 'A pedido', proximo: 'Próximo lanzamiento' };
const TIENDA = [['productos', ''], ['portada', 'Portada', 'portada'], ['promos', 'Promos', 'portada'], ['bloques', 'Sección', 'portada'], ['categorias', 'Categorías', 'portada'], ['diseno', 'Diseño', 'diseno'], ['envios', 'Envíos', 'envios'], ['pagos', 'Medio de pago', 'mp'], ['mp', 'Mercado Pago', 'mp'], ['carrito', 'Carrito', 'ajustes'], ['burbuja', 'Burbuja de WhatsApp', 'ajustes'], ['legal', 'Datos legales', 'ajustes']];
const PAL = { on: 'activo', img: 'foto', src: 'video', titulo: 'título', texto: 'texto', boton: 'botón', prod: 'producto', dest: 'destino', numero: 'número', msgs: 'mensajes', orden: 'orden de la página', foto: 'fotos de productos', fuente: 'letra', neon: 'brillo neón', neonF: 'fuerza del neón', colsPc: 'columnas en PC', colsCel: 'columnas en celular', buscador: 'buscador', filtroCat: 'filtro por categoría', filtroColor: 'filtro por color', ajuste: 'descuento o recargo %', precio: 'precio', minimo: 'compra mínima', aviso: 'aviso', plazo: 'plazo', cartel: 'cartel', zonas: 'zona', retiro: 'retiro', envio: 'moto', correo: 'correo', dis: 'diseño', vel: 'velocidad', idx: 'lugar', en: 'ubicación', tam: 'tamaño', color: 'color', fon: 'fondo', luz: 'luz', avisos: 'franja de avisos', seg: 'segundos', etq: 'etiquetas', poco: 'aviso de poco stock', sinStock: 'producto sin stock cargado', catTitulo: 'título del catálogo', achica: 'se achica al bajar', difu: 'costados difuminados', gracias: 'mensaje de gracias', envioTexto: 'texto de envíos', enc: 'encuadre', titular: 'titular', cuit: 'CUIT', domicilio: 'domicilio', horario: 'horario', garantia: 'garantía', dataFiscal: 'Data Fiscal', hero: 'producto grande', alto: 'alto' };
const RAIZ = { nombre: 'Nombre del comercio', whatsapp: 'WhatsApp', instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook', color: 'Color del kiosco', logo: 'Logo', alias: 'Alias' };
/* Compara lo publicado con lo nuevo y arma una línea por cada cosa que cambió */
function difConfig(a, b) {
  const L = [], pon = (g, ref, nombre, campo, antes, desp, ruta, crudo) => L.push({ g, ref, nombre, campo, antes, desp, ruta, crudo });
  const A = new Map((a.productos || []).map(p => [p.id, p])), B = new Map(b.productos.map(p => [p.id, p])), nom = id => ((B.get(id) || A.get(id) || {}).nombre || id);
  const ver = (k, v) => k === 'disp' ? DISPO[v] || 'En mano' : k === 'promo' || k === 'oculto' ? (v ? 'Sí' : 'No') : k === 'colores' ? (v || []).join(', ') : k === 'tiers' ? (v || []).map(x => x.min + '+ a ' + plata(x.precio)).join(', ') : k === 'rel' ? (v || []).map(nom).join(', ') : v;
  for (const p of b.productos) {
    const o = A.get(p.id), n = String(p.nombre || 'Sin nombre').trim();
    if (!o) { pon('producto', p.id, n, 'Producto agregado', '', 'Precio ' + plata(p.precio)); continue; }
    for (const [k, l] of Object.entries(PCAMPOS)) {
      if (igualV(o[k], p[k])) continue;
      const det = ['fcol', 'encs', 'img3c', 'red3'].includes(k);
      pon(k === 'precio' || k === 'antes' || k === 'tiers' ? 'precio' : k === 'img3d' || det ? 'foto' : 'producto', p.id, n, l, det ? '' : k === 'precio' || k === 'antes' ? (vacio(o[k]) ? '' : plata(o[k])) : ver(k, o[k]), det ? '' : k === 'precio' || k === 'antes' ? (vacio(p[k]) ? '' : plata(p[k])) : ver(k, p[k]), ['p', p.id, k], o[k]);
    }
    let mr = ['pm', p.id]; const mv = Object.fromEntries(['fotos', 'rutas', 'orden', 'videos', 'video', 'primero', 'fcol'].map(k => [k, o[k]])), pf = (...a) => { pon(...a, mr || undefined, mv); mr = null; };   // las fotos vuelven todas juntas
    const med = x => [...(x.fotos || []), ...(x.rutas || [])], vid = x => (x.videos && x.videos.length ? x.videos : [x.video]).filter(Boolean);
    for (const [f, uno, orden] of [[med, 'Foto', 'Orden de las fotos'], [vid, 'Video', 'Orden de los videos']]) {
      const x = f(o), y = f(p), mas = y.filter(u => !x.includes(u)), menos = x.filter(u => !y.includes(u));
      mas.forEach((u, i) => pf('foto', p.id, n, menos[i] ? uno + (uno === 'Foto' ? ' cambiada' : ' cambiado') : uno + (uno === 'Foto' ? ' agregada' : ' agregado'), menos[i] || '', u));
      menos.slice(mas.length).forEach(u => pf('foto', p.id, n, uno + (uno === 'Foto' ? ' borrada' : ' borrado'), u, ''));
      if (!mas.length && !menos.length && JSON.stringify(x) !== JSON.stringify(y)) pf('foto', p.id, n, orden, '', '');
    }
  }
  for (const [id, p] of A) if (!B.has(id)) pon('producto', id, p.nombre, 'Producto borrado', 'Precio ' + plata(p.precio), '', ['pb', id, [...A.keys()].indexOf(id)], p);
  const oa = [...A.keys()].filter(i => B.has(i)), ob = [...B.keys()].filter(i => A.has(i));
  if (oa.join('|') !== ob.join('|')) pon('producto', null, 'Catálogo', 'Orden de los productos', oa[0] !== ob[0] ? 'Primero: ' + nom(oa[0]) : '', oa[0] !== ob[0] ? 'Primero: ' + nom(ob[0]) : '', ['po'], [...A.keys()]);
  const hojas = (x, y, ruta, f) => {
    if (JSON.stringify(x) === JSON.stringify(y) || (vacio(x) && vacio(y))) return;
    const ob1 = v => v && typeof v === 'object' && !(Array.isArray(v) && v.every(z => typeof z !== 'object')), ar = Array.isArray(x) || Array.isArray(y);
    if (!ob1(x) && !ob1(y) || ar && (x || []).every(z => typeof z !== 'object') && (y || []).every(z => typeof z !== 'object')) return f(ruta, x, y);
    const id = v => v && (v.id || v.nombre), kx = ar ? (x || []).map((v, i) => id(v) || i) : Object.keys(x || {}), ky = ar ? (y || []).map((v, i) => id(v) || i) : Object.keys(y || {});
    for (const k of new Set([...kx, ...ky])) hojas(ar ? (x || [])[kx.indexOf(k)] : (x || {})[k], ar ? (y || [])[ky.indexOf(k)] : (y || {})[k], [...ruta, k], f);
  };
  const lindo = v => v === true ? 'Sí' : v === false ? 'No' : Array.isArray(v) ? v.join(' · ') : v;
  for (const [k, l] of Object.entries(RAIZ)) if (!igualV(a[k], b[k])) pon('tienda', 'tab:ajustes', 'Ajustes', l, a[k], b[k], ['c', k], a[k]);
  for (const [k, l, tab] of TIENDA.slice(1)) {
    if (k === 'bloques') {
      const T = { cartel: 'Cartel', video: 'Video', texto: 'Texto', burbujas: 'Burbujas', fila: 'Fila de productos', cats: 'Categorías', faq: 'Preguntas', tresd: 'Carrusel 3D' }, X = a.bloques || [], Y = b.bloques || [];
      const nb = x => (T[x.tipo] || 'Sección') + (x.titulo ? ' «' + corto(x.titulo, 40) + '»' : '');
      Y.filter(y => !X.some(x => x.id === y.id)).forEach(y => pon('tienda', 'tab:portada', nb(y), 'Sección agregada', '', y.img || y.src || ''));
      X.filter(x => !Y.some(y => x.id === y.id)).forEach(x => pon('tienda', 'tab:portada', nb(x), 'Sección borrada', x.img || x.src || '', '', ['bb', x.id, ((a.diseno || {}).orden || []).indexOf('b:' + x.id)], x));
      Y.forEach(y => { const x = X.find(z => z.id === y.id); if (x) hojas(x, y, [], (ru, p, q) => pon('tienda', 'tab:portada', nb(y), ru.map(z => PAL[z] || z).join(' · '), lindo(p), lindo(q), ['b', y.id, ...ru], p)); });
      continue;
    }
    if (k === 'categorias') { if (!igualV(a[k], b[k])) pon('tienda', 'tab:portada', l, 'Lista de categorías', lindo(a[k]), lindo(b[k]), ['c', k], a[k]); continue; }
    hojas(a[k] || {}, b[k] || {}, [], (ru, p, q) => {
      if (p === undefined && (vacio(q) || (k === 'burbuja' && ru[0] === 'achica') || (k === 'diseno' && ['difu', 'sinStock'].includes(ru[0])))) return;   // campos nuevos que agrega sola una actualización
      const ord = k === 'diseno' && ru[0] === 'orden', av = k === 'diseno' && ru[0] === 'avisos';
      pon('tienda', 'tab:' + (ord || av ? 'portada' : tab), l, ru.map(z => PAL[z] || (k === 'pagos' && ((b.pagos || []).find(w => w.id === z) || {}).nombre) || z).join(' · '), ord ? '' : lindo(p), ord ? '' : lindo(q), ['c', k, ...ru], p);
    });
  }
  return L;
}
/* Todo junto y por fecha: lo publicado, las ventas, el stock y lo que pasa con cada pedido */
async function historial(env, u) {
  const q = String(u.get('q') || '').trim().toLowerCase().slice(0, 80), g = u.get('g') || '', ref = String(u.get('ref') || '').slice(0, 60), hasta = Number(u.get('antes')) || Date.now() + DIA, TOPE = 400, PAG = 120;
  const S = [], like = '%' + q + '%', cfg = await leerConfig(env) || { productos: [] }, nom = {}; cfg.productos.forEach(p => { nom[p.id] = p.nombre; });
  const con = (sql, conds, vals) => S.push(env.DB.prepare(sql + ' WHERE ' + ['t < ?', ...conds].join(' AND ') + ' ORDER BY t DESC LIMIT ' + TOPE).bind(hasta, ...vals));
  const GR = { ventas: ['pedido'], precios: ['precio', 'costo'], productos: ['producto', 'precio', 'foto'], fotos: ['foto'], tienda: ['tienda'], plata: ['cupon', 'gasto', 'costo'] };
  if (g !== 'stock') { const c = [], v = []; if (GR[g]) { c.push(`g IN (${GR[g].map(() => '?').join(',')})`); v.push(...GR[g]); } if (ref) { c.push('ref = ?'); v.push(ref); }
    if (q) { c.push("(lower(COALESCE(nombre,'') || ' ' || COALESCE(campo,'') || ' ' || COALESCE(antes,'') || ' ' || COALESCE(desp,'') || ' ' || COALESCE(ref,'')) LIKE ?)"); v.push(like); }
    con('SELECT * FROM cambios', c, v); } else S.push(env.DB.prepare('SELECT * FROM cambios LIMIT 0'));
  if (!g || g === 'stock') { const c = [], v = []; if (ref) { c.push('(prod = ? OR ref = ?)'); v.push(ref, ref); } else if (!g) c.push('ref IS NULL');   // en «Todo», el stock de una venta ya se ve en la venta
    if (q) { const ids = cfg.productos.filter(p => String(p.nombre || '').toLowerCase().includes(q)).map(p => p.id).slice(0, 60); c.push(`(lower(COALESCE(motivo,'') || ' ' || COALESCE(ref,'')) LIKE ?${ids.length ? ` OR prod IN (${ids.map(() => '?').join(',')})` : ''})`); v.push(like, ...ids); }
    con('SELECT * FROM movs', c, v); } else S.push(env.DB.prepare('SELECT * FROM movs LIMIT 0'));
  if (!g || g === 'ventas') { const c = [], v = []; if (ref) { c.push('(numero = ? OR instr(items, ?) > 0)'); v.push(ref, '"' + ref + '"'); } if (q) { c.push("(lower(numero || ' ' || COALESCE(nombre,'') || ' ' || COALESCE(email,'') || ' ' || COALESCE(items,'')) LIKE ?)"); v.push(like); }
    con('SELECT creado AS t, numero, nombre, total, items, pago, estado FROM (SELECT *, creado AS t FROM pedidos)', c, v); } else S.push(env.DB.prepare('SELECT n FROM pedidos LIMIT 0'));
  const [C, Mv, Pe] = (await env.DB.batch(S)).map(x => x.results);
  const T = [...C.map(x => ({ id: x.id, ruta: x.ruta || undefined, crudo: x.crudo || undefined, t: x.t, g: x.g, ref: x.ref, nombre: x.nombre, campo: x.campo, antes: x.antes, desp: x.desp, disp: x.disp, nv: x.nv })),
    ...Mv.map(x => ({ t: x.t, g: 'stock', ref: x.prod, nombre: nom[x.prod] || '', campo: x.motivo || 'Stock', delta: x.delta, queda: x.queda, ped: x.ref })),
    ...Pe.map(x => ({ t: x.t, g: 'venta', ref: x.numero, nombre: x.nombre, campo: 'Pedido nuevo', desp: plata(x.total), items: JSON.parse(x.items || '[]').map(i => ({ id: i.id, t: i.title, q: i.quantity })) }))].sort((a, b) => b.t - a.t);
  let n = Math.min(PAG, T.length); while (n < T.length && T[n].t === T[n - 1].t) n++;   // nunca se corta una misma publicación por la mitad
  return { ok: true, items: T.slice(0, n), sigue: n < T.length ? T[n - 1].t : 0 };
}

/* ── CORS ── */
function origenes(env) { return String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean); }
function cors(req, env) {
  const o = req.headers.get('Origin') || '', L = origenes(env);
  return {
    'Access-Control-Allow-Origin': !L.length ? '*' : (L.includes(o) ? o : L[0]),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin, X-Sid',
    'Access-Control-Max-Age': '86400', 'Vary': 'Origin'
  };
}
const J = (req, env, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req, env) } });

/* ── CONFIG (productos, precios, textos, fotos) ── */
async function leerConfig(env) {
  const r = await env.DB.prepare("SELECT v, t FROM config WHERE k='tienda'").first();
  if (!r) return null;
  try { return JSON.parse(r.v); } catch (e) { return null; }
}

/* ── STOCK ── */
function agrupar(items) { const a = {}; items.forEach(i => { a[i.id] = (a[i.id] || 0) + i.quantity; }); return a; }
/* Descuenta todo junto. Si algo no alcanza, devuelve lo descontado y avisa cuál */
async function reservar(env, items) {
  const a = Object.entries(agrupar(items)), ids = a.map(x => x[0]);
  const r = await env.DB.batch([...a.map(([id, q]) => env.DB.prepare('UPDATE stock SET qty = qty - ?2 WHERE id = ?1 AND qty IS NOT NULL AND qty >= ?2').bind(id, q)),
    env.DB.prepare(`SELECT id, qty FROM stock WHERE qty IS NOT NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids)]);
  const queda = {}; r[a.length].results.forEach(x => { queda[x.id] = x.qty; });
  const falta = a.findIndex(([id], k) => !r[k].meta.changes && id in queda);
  if (falta < 0) return { ok: true, queda };
  const hechos = a.filter((x, k) => r[k].meta.changes);
  if (hechos.length) await env.DB.batch(hechos.map(([id, q]) => env.DB.prepare('UPDATE stock SET qty = qty + ? WHERE id = ? AND qty IS NOT NULL').bind(q, id)));
  return { ok: false, error: 'sin_stock', id: a[falta][0], disponible: Math.max(0, queda[a[falta][0]]) };
}
/* Historial de stock: cada entrada y salida, con el motivo y el pedido */
const MOV = 'INSERT INTO movs (t, prod, delta, queda, motivo, ref) VALUES (?1, ?2, ?3, (SELECT qty FROM stock WHERE id = ?2), ?4, ?5)';
const sqlMovs = (env, items, signo, motivo, ref) => Object.entries(agrupar(items)).map(([id, q]) => env.DB.prepare(MOV).bind(Date.now(), id, signo * q, motivo, ref || null));
async function movs(env, items, signo, motivo, ref) { try { await env.DB.batch(sqlMovs(env, items, signo, motivo, ref)); } catch (e) { console.log('MOV error', e.message); } }
async function liberar(env, items, motivo, ref) {
  await env.DB.batch([...Object.entries(agrupar(items)).map(([id, q]) => env.DB.prepare('UPDATE stock SET qty = qty + ? WHERE id = ? AND qty IS NOT NULL').bind(q, id)), ...sqlMovs(env, items, 1, motivo || 'Stock liberado', ref)]);
}
async function forzar(env, items, motivo, ref) {
  await env.DB.batch([...Object.entries(agrupar(items)).map(([id, q]) => env.DB.prepare('UPDATE stock SET qty = MAX(qty - ?, 0) WHERE id = ? AND qty IS NOT NULL').bind(q, id)), ...sqlMovs(env, items, -1, motivo || 'Descuento forzado', ref)]);
}
/* Cierra un pedido y devuelve su stock en una sola operación: todo o nada, y una sola vez aunque lleguen dos pedidos juntos */
async function cerrarYLiberar(env, p, estado, motivo, extra) {
  const si = ' AND EXISTS (SELECT 1 FROM pedidos WHERE n = ? AND estado = ? AND reservado = 1)', L = [];
  for (const [id, q] of Object.entries(agrupar(p.items))) {
    L.push(env.DB.prepare('UPDATE stock SET qty = qty + ? WHERE id = ? AND qty IS NOT NULL' + si).bind(q, id, p.n, p.estado));
    L.push(env.DB.prepare('INSERT INTO movs (t, prod, delta, queda, motivo, ref) SELECT ?, ?, ?, (SELECT qty FROM stock WHERE id = ?), ?, ? WHERE 1 = 1' + si).bind(Date.now(), id, q, id, motivo, p.numero, p.n, p.estado));
  }
  const x = extra || { devuelto: p.devuelto || 0, nota: p.nota };
  L.push(env.DB.prepare('UPDATE pedidos SET estado = ?, reservado = 0, devuelto = ?, nota = ? WHERE n = ? AND estado = ?').bind(estado, x.devuelto || 0, x.nota ?? null, p.n, p.estado));
  const r = await env.DB.batch(L), ok = r[r.length - 1].meta.changes === 1;
  if (ok) await anotarCambios(env, [{ g: 'pedido', ref: p.numero, nombre: p.nombre, campo: motivo, antes: p.estado, desp: estado }], estado === 'vencido' ? 'Automático' : await quien(env));
  return ok;
}
/* Reservas vencidas → el stock vuelve solo */
const VENCIDAS = "SELECT * FROM pedidos WHERE estado = 'pendiente' AND vence IS NOT NULL AND vence < ?";
async function vencer(env, filas) { for (const p of filas) await cerrarYLiberar(env, parse(p), 'vencido', 'Reserva vencida'); }
async function barrer(env) { await vencer(env, (await env.DB.prepare(VENCIDAS).bind(Date.now()).all()).results); }
/* Limpieza: la hace el cron, así nadie la espera */
async function limpiar(env) {
  await env.DB.batch([env.DB.prepare('DELETE FROM avisos WHERE enviado < ? OR creado < ?').bind(Date.now() - 30 * DIA, Date.now() - 365 * DIA), env.DB.prepare('DELETE FROM limites WHERE t < ?').bind(Date.now() - DIA), env.DB.prepare('DELETE FROM mails WHERE t < ?').bind(Date.now() - 180 * DIA),
    env.DB.prepare('DELETE FROM cambios WHERE t < ?').bind(Date.now() - 730 * DIA), env.DB.prepare('DELETE FROM errores WHERE t < ?').bind(Date.now() - 90 * DIA)]);
}

/* ── MAILS (Resend) ── */
async function registrarMail(env, para, asunto, ok, error, ref) {
  try { if (env.DB) await env.DB.prepare('INSERT INTO mails (t, para, asunto, ok, error, ref) VALUES (?, ?, ?, ?, ?, ?)').bind(Date.now(), String(para || ''), asunto, ok ? 1 : 0, error || null, ref || null).run(); } catch (e) {}
}
async function mail(env, to, asunto, html, ref) {
  const m = await enviarMail(env, to, asunto, html);
  await registrarMail(env, to, asunto, m.ok, m.error, ref);
  if (!m.ok) await anotarError(env, 'Mail', 'No salió un mail: ' + m.error, asunto + ' → ' + to, ref);
  return m;
}
async function enviarMail(env, to, asunto, html) {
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
/* Diseño tipo comprobante: logo, N° de orden, cliente, entrega, pago, detalle y totales */
const K = { fondo: '#000000', card: '#07100a', caja: '#0e1c0b', linea: '#1f3a19', verde: '#39ff14', texto: '#e6ffe0', gris: '#9fb59a' };
const ESTADO_TXT = { pendiente: 'Pendiente de pago', confirmado: 'Pago confirmado', armado: 'En preparación', listo: 'Listo', entregado: 'Entregado', cancelado: 'Cancelado', vencido: 'Reserva vencida', revisar: 'En revisión' };
const fechaCorta = ms => new Date(ms).toLocaleString('es-AR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' hs';
function marca(cfg) {
  const c = cfg || {}, L = c.legal || {};
  return { nombre: c.nombre || 'Kiosco Checkpoint', wa: c.whatsapp || '', ig: c.instagram || '', dom: L.domicilio || '', hor: L.horario || '', web: L.dominio ? 'https://' + L.dominio : '', email: L.email || '' };
}
function plantilla(titulo, cuerpo, cfg, previa) {
  const m = marca(cfg);
  const links = [m.wa ? `<a href="https://wa.me/${esc(m.wa)}" style="color:${K.verde};text-decoration:none;font-weight:bold">WhatsApp</a>` : '',
    m.ig ? `<a href="https://instagram.com/${esc(m.ig)}" style="color:${K.verde};text-decoration:none;font-weight:bold">@${esc(m.ig)}</a>` : '',
    m.web ? `<a href="${esc(m.web)}" style="color:${K.verde};text-decoration:none;font-weight:bold">${esc(m.web.replace('https://', ''))}</a>` : ''].filter(Boolean).join(' &nbsp;·&nbsp; ');
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(titulo)}</title></head>
<body style="margin:0;padding:0;background:${K.fondo};font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(previa || titulo)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${K.fondo};padding:20px 10px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${K.card};border:3px solid ${K.verde};border-radius:22px">
<tr><td style="padding:24px 22px 4px;text-align:center">
<img src="${LOGO}" width="120" height="120" alt="${esc(m.nombre)}" style="display:block;margin:0 auto 10px;border:0;width:120px;height:120px">
<h1 style="color:#ffffff;font-size:24px;line-height:1.25;margin:0">${titulo}</h1></td></tr>
<tr><td style="padding:10px 22px 22px;color:${K.texto};font-size:15px;line-height:1.55">${cuerpo}</td></tr>
<tr><td style="padding:16px 22px 22px;border-top:1px solid ${K.linea};text-align:center;color:${K.gris};font-size:12px;line-height:1.6">
<b style="color:#ffffff">${esc(m.nombre)}</b>${m.dom ? '<br>' + esc(m.dom) : ''}${m.hor ? '<br>' + esc(m.hor) : ''}${links ? '<br>' + links : ''}
<br><br>Este mail es un comprobante de tu pedido, no una factura.</td></tr></table>
</td></tr></table></body></html>`;
}
const caja = t => `<div style="background:${K.caja};border:1px solid ${K.linea};border-radius:14px;padding:12px 14px;margin:12px 0">${t}</div>`;
const etiqueta = t => `<div style="color:${K.gris};font-size:11px;letter-spacing:1px;text-transform:uppercase;margin-bottom:3px">${t}</div>`;
/* Cabecera del comprobante: N° de orden, fecha y estado */
function num(p) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${K.caja};border:1px solid ${K.linea};border-radius:14px;margin:12px 0"><tr>
<td style="padding:12px 14px">${etiqueta('Comprobante de pedido')}<div style="color:${K.verde};font-size:26px;font-weight:bold;line-height:1.1">${esc(p.numero)}</div>
<div style="color:${K.gris};font-size:12px;margin-top:3px">${fechaCorta(p.creado)}</div></td>
<td align="right" style="padding:12px 14px"><span style="display:inline-block;background:${p.estado === 'cancelado' || p.estado === 'revisar' ? '#3a0f0f' : K.verde};color:${p.estado === 'cancelado' || p.estado === 'revisar' ? '#ff9a9a' : '#000'};font-weight:bold;font-size:12px;padding:6px 12px;border-radius:50px;white-space:nowrap">${esc(ESTADO_TXT[p.estado] || p.estado)}</span></td></tr></table>`;
}
function envioTxt(p) {
  if (p.entrega === 'retiro') return '';
  if (!p.envio_cotizar) return plata(p.envio_costo) + ' · se paga aparte';
  return p.entrega === 'correo' ? 'a cotizar por WhatsApp' : p.envio_costo > 0 ? 'aprox. ' + plata(p.envio_costo) + ' · se confirma por WhatsApp' : 'a confirmar por WhatsApp';
}
const pagoTxt = p => p.pago === 'mp' ? 'Mercado Pago' : p.pago === 'whatsapp' ? 'A coordinar por WhatsApp' : 'Transferencia';
function entregaTxt(p, cfg) {
  if (p.entrega === 'envio') return 'Envío por moto (AMBA)<br>' + esc(p.direccion) + (p.zona ? '<br><span style="color:' + K.gris + '">Zona: ' + esc(p.zona) + '</span>' : '');
  if (p.entrega === 'correo') return 'Envío por correo' + (p.modo ? ' a ' + esc(p.modo) : '') + '<br>' + esc(p.direccion);
  const m = marca(cfg);
  return 'Retiro en el kiosco' + (m.dom ? '<br>' + esc(m.dom) : '') + (m.hor ? '<br><span style="color:' + K.gris + '">' + esc(m.hor) + '</span>' : '');
}
/* Datos del cliente, entrega y pago en dos columnas */
function datos(p, cfg) {
  const pago = pagoTxt(p) + '<br><span style="color:' + K.gris + '">' + (['pendiente', 'vencido'].includes(p.estado) ? 'Pendiente' : p.estado === 'cancelado' ? 'Cancelado' : p.estado === 'revisar' ? 'En revisión' : 'Acreditado') + (p.mp_id ? ' · Op. ' + esc(p.mp_id) : '') + '</span>';
  const celda = (t, c) => `<td valign="top" width="50%" style="padding:12px 14px;color:${K.texto};font-size:14px;line-height:1.45">${etiqueta(t)}${c}</td>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${K.caja};border:1px solid ${K.linea};border-radius:14px;margin:12px 0">
<tr>${celda('Cliente', esc(p.nombre) + '<br><span style="color:' + K.gris + '">' + esc(p.email) + (p.tel ? '<br>' + esc(p.tel) : '') + (p.dni ? '<br>DNI ' + esc(p.dni) : '') + (p.empresa ? '<br>' + esc(p.empresa) : '') + '</span>')}${celda('Entrega', entregaTxt(p, cfg))}</tr>
<tr>${celda('Pago', pago)}${celda('Total', '<span style="color:' + K.verde + ';font-size:20px;font-weight:bold">' + plata(p.total) + '</span>' + (p.entrega !== 'retiro' ? '<br><span style="color:' + K.gris + '">+ envío aparte</span>' : ''))}</tr></table>`;
}
/* Detalle de productos y totales */
function resumen(p) {
  const th = t => `<td style="padding:8px 0;border-bottom:1px solid ${K.linea};color:${K.gris};font-size:11px;letter-spacing:1px;text-transform:uppercase">${t}</td>`;
  const filas = p.items.map(i => {
    const nom = i.color && i.title.endsWith('(' + i.color + ')') ? i.title.slice(0, -(i.color.length + 3)) : i.title;
    return `<tr><td style="padding:9px 6px 9px 0;border-bottom:1px solid ${K.linea};color:#ffffff;font-size:14px">${esc(nom)}${i.color ? '<br><span style="color:' + K.gris + ';font-size:12px">Color: ' + esc(i.color) + '</span>' : ''}${i.apedido ? '<br><span style="color:#ffc069;font-size:12px">A pedido: ' + esc(i.apedido) + '</span>' : ''}</td>
<td align="center" style="padding:9px 4px;border-bottom:1px solid ${K.linea};color:${K.texto};font-size:14px">${i.quantity}</td>
<td align="right" style="padding:9px 4px;border-bottom:1px solid ${K.linea};color:${K.gris};font-size:13px;white-space:nowrap">${plata(i.unit_price)}</td>
<td align="right" style="padding:9px 0 9px 4px;border-bottom:1px solid ${K.linea};color:#ffffff;font-size:14px;white-space:nowrap">${plata(i.quantity * i.unit_price)}</td></tr>`;
  }).join('');
  const sub = p.items.reduce((a, i) => a + i.quantity * i.unit_price, 0), dc = p.descuento || 0, aj = (p.subtotal || sub) - (sub - dc);
  const linea = (t, v) => `<tr><td colspan="3" align="right" style="padding:5px 4px;color:${K.gris};font-size:13px">${t}</td><td align="right" style="padding:5px 0;color:${K.texto};font-size:13px;white-space:nowrap">${v}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 4px">
<tr>${th('Producto')}<td align="center" style="padding:8px 0;border-bottom:1px solid ${K.linea};color:${K.gris};font-size:11px;letter-spacing:1px">CANT.</td><td align="right" style="padding:8px 0;border-bottom:1px solid ${K.linea};color:${K.gris};font-size:11px;letter-spacing:1px">PRECIO</td><td align="right" style="padding:8px 0;border-bottom:1px solid ${K.linea};color:${K.gris};font-size:11px;letter-spacing:1px">SUBTOTAL</td></tr>
${filas}
${linea('Subtotal productos', plata(sub))}
${dc > 0 ? linea('Cupón ' + esc(p.cupon || ''), plata(-dc)) : ''}
${Math.abs(aj) > 0.5 ? linea(aj < 0 ? 'Descuento por forma de pago' : 'Recargo por forma de pago', plata(aj)) : ''}
${p.entrega !== 'retiro' ? linea((p.entrega === 'correo' ? 'Envío por correo' : 'Envío por moto') + (p.zona && p.entrega === 'envio' ? ' (' + esc(p.zona) + ')' : ''), envioTxt(p)) : ''}
<tr><td colspan="3" align="right" style="padding:12px 4px 4px;border-top:2px dashed ${K.linea};color:${K.verde};font-size:17px;font-weight:bold">TOTAL</td>
<td align="right" style="padding:12px 0 4px;border-top:2px dashed ${K.linea};color:${K.verde};font-size:22px;font-weight:bold;white-space:nowrap">${plata(p.total)}</td></tr>
${p.entrega !== 'retiro' ? `<tr><td colspan="4" align="right" style="padding:2px 0 0;color:${K.gris};font-size:12px">El envío no está incluido: se paga aparte.</td></tr>` : ''}</table>`;
}
/* Comprobante completo */
const recibo = (p, cfg) => num(p) + datos(p, cfg) + resumen(p) + (p.fact ? caja(etiqueta('Datos de facturación') + esc(p.fact)) : '');
/* Seguimiento del correo: si es un link se abre; si es un número, se muestra para copiar */
function segTxt(p, cfg) {
  if (!p.seguimiento) return '';
  const emp = (cfg && cfg.envios && cfg.envios.correo && cfg.envios.correo.empresa) || 'el correo';
  if (/^https:\/\//i.test(p.seguimiento)) return boton('Seguir mi envío', p.seguimiento);
  return caja(etiqueta('Seguimiento') + `N° <b style="color:${K.verde};font-size:18px">${esc(p.seguimiento)}</b><br><span style="color:${K.gris}">Buscalo en la página de ${esc(emp)} con ese número. Puede tardar unas horas en aparecer.</span>`);
}
function aliasTxt(env, cfg) { const al = env.ALIAS || (cfg && cfg.alias) || ''; return al ? `<br>Alias: <b style="color:${K.verde};font-size:17px">${esc(al)}</b>` : ''; }
const boton = (texto, url) => `<div style="text-align:center;margin:16px 0 4px"><a href="${esc(url)}" style="display:inline-block;background:${K.verde};color:#000;font-weight:bold;font-size:15px;padding:13px 22px;border-radius:50px;text-decoration:none">${texto}</a></div>`;

function mailCliente(env, p, tipo, extra, cfg) {
  const m = marca(cfg), R = { asunto: '', html: '', previa: '' };
  const wa = m.wa ? boton('Escribinos por WhatsApp', `https://wa.me/${m.wa}?text=${encodeURIComponent('Hola! Mi pedido es el ' + p.numero)}`) : '';
  const hola = `<p style="margin:4px 0 0">Hola <b>${esc(p.nombre.split(' ')[0])}</b>,</p>`;
  switch (tipo) {
    case 'nuevo': {
      const envNota = p.entrega === 'envio' ? `<br><br>🛵 El envío (${envioTxt(p)}) lo coordinamos por WhatsApp y se paga aparte.` : '';
      const pasos = p.pago === 'mp'
        ? 'Completá el pago en Mercado Pago. Cuando se apruebe, el pedido se confirma solo y te avisamos por mail.' + envNota
        : p.pago === 'whatsapp'
          ? `Mandanos el pedido por WhatsApp (el mensaje ya viene armado): te pasamos el costo del envío y pagás cuando lo aceptás.<br><span style="color:${K.gris}">Te reservamos el stock hasta el ${fecha(p.vence)}.</span>`
          : `1. Transferí <b style="color:${K.verde}">${plata(p.total)}</b>.${aliasTxt(env, cfg)}<br>2. Mandanos el comprobante por WhatsApp con tu N° de orden.<br><span style="color:${K.gris}">Te reservamos el stock hasta el ${fecha(p.vence)}.</span>` + envNota;
      R.asunto = `Recibimos tu pedido ${p.numero}`; R.previa = `Pedido ${p.numero} por ${plata(p.total)}: te contamos cómo seguir.`;
      R.html = `${hola}<p style="margin:6px 0 0">¡Gracias por tu compra! Este es el comprobante de tu pedido.</p>${recibo(p, cfg)}${caja(etiqueta('Cómo seguir') + pasos)}${p.pago === 'mp' && p.entrega === 'retiro' ? '' : wa}`;
      R.titulo = '¡Recibimos tu pedido!'; break;
    }
    case 'confirmado':
      R.asunto = `Confirmamos tu pedido ${p.numero}`; R.previa = 'Ya recibimos tu pago. Ahora lo preparamos.';
      R.titulo = 'Pago confirmado ✅';
      R.html = `${hola}<p style="margin:6px 0 0">Ya recibimos tu pago. Ahora preparamos tu pedido y te avisamos cuando esté ${p.entrega !== 'retiro' ? 'despachado' : 'listo para retirar'}.</p>${recibo(p, cfg)}${p.entrega !== 'retiro' ? caja(etiqueta('Envío') + 'Te escribimos por WhatsApp para coordinar el envío (' + envioTxt(p) + ').') + wa : ''}`; break;
    case 'armado':
      R.asunto = `Estamos armando tu pedido ${p.numero}`; R.previa = 'Tu pedido ya está en preparación.';
      R.titulo = 'Estamos armando tu pedido 📦';
      R.html = `${hola}<p style="margin:6px 0 0">Tu pedido ya está en preparación. Te avisamos apenas esté ${p.entrega !== 'retiro' ? 'despachado' : 'listo para retirar'}.</p>${num(p)}${datos(p, cfg)}`; break;
    case 'listo':
      if (p.entrega !== 'retiro') {
        R.asunto = `Despachamos tu pedido ${p.numero}`; R.previa = 'Tu pedido ya está en camino.'; R.titulo = 'Despachamos tu pedido 🛵';
        R.html = `${hola}<p style="margin:6px 0 0">Tu pedido ya salió: ${esc(p.direccion)}.</p>${segTxt(p, cfg)}${num(p)}${datos(p, cfg)}${wa}`;
      } else {
        R.asunto = `Tu pedido ${p.numero} está listo para retirar`; R.previa = 'Ya podés pasar a buscarlo.'; R.titulo = 'Tu pedido está listo 🎉';
        R.html = `${hola}<p style="margin:6px 0 0">Ya podés pasar a buscarlo. Mostrá tu N° de orden al retirar.${cfg && cfg.envios && cfg.envios.retiro && cfg.envios.retiro.tercero ? ' También podés mandar a alguien o a un cadete con ese número.' : ''}</p>${num(p)}${caja(etiqueta('Retiro') + `Tenés <b>72 horas hábiles</b> (de lunes a sábado; el domingo no cuenta).<br>Podés retirarlo hasta el <b style="color:${K.verde}">${fecha(p.retira_hasta)}</b>.${env.RETIRO_TEXTO ? '<br><br>' + esc(env.RETIRO_TEXTO) : m.dom ? '<br><br>' + esc(m.dom) + (m.hor ? ' · ' + esc(m.hor) : '') : ''}`)}${wa}`;
      }
      break;
    case 'seguimiento':
      R.asunto = `Seguimiento de tu pedido ${p.numero}`; R.previa = 'Te dejamos el número para seguir el envío.'; R.titulo = 'Seguí tu envío 📦';
      R.html = `${hola}<p style="margin:6px 0 0">Ya tenemos el seguimiento de tu envío.</p>${segTxt(p, cfg)}${num(p)}${datos(p, cfg)}${wa}`; break;
    case 'entregado':
      R.asunto = `¡Gracias por tu compra! Pedido ${p.numero}`; R.previa = 'Tu pedido figura como entregado.'; R.titulo = '¡Gracias por tu compra! 💚';
      R.html = `${hola}<p style="margin:6px 0 0">Tu pedido figura como entregado. ¡Que lo disfrutes!</p>${recibo(p, cfg)}${p.factura ? caja(etiqueta('Factura') + facturaHtml(p.factura)) : ''}<p style="color:${K.gris};font-size:13px">Si te arrepentiste, tenés 10 días corridos para usar el <b>Botón de arrepentimiento</b> de la página, con tu N° de orden y este email.</p>`; break;
    case 'cancelado':
      R.asunto = `Cancelamos tu pedido ${p.numero}`; R.previa = 'Tu pedido fue cancelado.'; R.titulo = 'Cancelamos tu pedido';
      R.html = `${hola}<p style="margin:6px 0 0">Tu pedido fue cancelado.</p>${num(p)}${extra ? caja(etiqueta('Motivo') + esc(extra)) : ''}${p.devuelto > 0 ? caja(etiqueta('Devolución') + `Te devolvimos <b style="color:${K.verde}">${plata(p.devuelto)}</b> por Mercado Pago. Si pagaste con tarjeta, puede tardar unos días hábiles en verse en tu resumen; con dinero en cuenta vuelve enseguida.`) : '<p>Si ya habías pagado, escribinos y te devolvemos el dinero por el mismo medio.</p>'}<p>Si fue un error, podés hacer un pedido nuevo cuando quieras.</p>${wa}`; break;
    case 'envio': {
      const pagado = !['pendiente', 'vencido'].includes(p.estado);
      R.asunto = `Envío confirmado — pedido ${p.numero}`; R.previa = `El envío cuesta ${plata(p.envio_costo)}.`; R.titulo = 'Envío confirmado 🛵';
      R.html = `${hola}<p style="margin:6px 0 0">Confirmamos el costo del envío de tu pedido.</p>${recibo(p, cfg)}${caja(etiqueta('Envío') + `Costo del envío: <b style="color:${K.verde}">${plata(p.envio_costo)}</b> (se paga aparte).` + (pagado ? '' : `<br>Total a pagar con el envío: <b style="color:${K.verde}">${plata(p.total + p.envio_costo)}</b>.${aliasTxt(env, cfg)}<br>Mandanos el comprobante por WhatsApp con tu N° de orden.`))}${wa}`; break;
    }
    case 'factura':
      R.asunto = `Factura de tu pedido ${p.numero}`; R.previa = 'Te dejamos la factura de tu compra.'; R.titulo = 'Tu factura 🧾';
      R.html = `${hola}<p style="margin:6px 0 0">Te dejamos la factura de tu compra.</p>${num(p)}${caja(etiqueta('Factura') + facturaHtml(p.factura))}`; break;
  }
  R.html = plantilla(R.titulo, R.html, cfg, R.previa);
  return R;
}
function facturaHtml(f) { return /^https?:\/\//i.test(f) ? `<a href="${esc(f)}" style="color:${K.verde};font-weight:bold">Ver factura</a>` : `N° <b>${esc(f)}</b>`; }
async function avisar(env, p, tipo, extra, conf) { const cfg = conf || await leerConfig(env); const m = mailCliente(env, p, tipo, extra, cfg); return mail(env, p.email, m.asunto, m.html, p.numero); }
async function avisarDueno(env, asunto, cuerpo, conf) { if (env.MAIL_OWNER) await mail(env, env.MAIL_OWNER, asunto, plantilla(asunto, cuerpo, conf || await leerConfig(env))); }

/* ── NOTIFICACIONES AL CELULAR (app ntfy) ── */
async function leerPrivado(env, k) { const r = await env.DB.prepare('SELECT v FROM config WHERE k = ?').bind(k).first(); try { return r ? JSON.parse(r.v) : null; } catch (e) { return null; } }
async function guardarPrivado(env, k, v) { await env.DB.prepare('INSERT INTO config (k, v, t) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, t = excluded.t').bind(k, JSON.stringify(v), Date.now()).run(); }
/* ── EDICIÓN DE A UNO: un solo panel puede cambiar cosas a la vez ── */
const VERSION = "SELECT json_extract(v, '$.v') AS v, json_extract(v, '$.nv') AS nv, t FROM config WHERE k = 'tienda'";
const verDe = f => f ? { v: Number(f.v) || 0, nv: Number(f.nv) || 1 } : { v: 0, nv: 0 };
const LOCK_MS = 75000;   // sin latido durante este tiempo, el lugar queda libre
async function candado(env, req, b) {
  const sid = String(b.sid || '').slice(0, 64), ahora = Date.now();
  if (!sid) return { ok: false, error: 'Falta la sesión' };
  const L = await leerPrivado(env, 'lock'), libre = !L || !L.sid || ahora - (L.t || 0) > LOCK_MS || L.sid === sid;
  if (b.accion === 'soltar') { if (L && L.sid === sid) await guardarPrivado(env, 'lock', { sid: '', t: 0 }); return { ok: true }; }
  if (b.accion === 'latido') { if (!L || L.sid !== sid) return { ok: false, perdido: true, quien: L && L.sid && ahora - L.t <= LOCK_MS ? { disp: L.disp, t: L.t } : null }; const r = await env.DB.batch([env.DB.prepare("UPDATE config SET v = json_set(v, '$.t', ?1), t = ?1 WHERE k = 'lock' AND json_extract(v, '$.sid') = ?2").bind(ahora, sid), env.DB.prepare(VERSION)]);
    return { ok: true, ...verDe(r[1].results[0]) }; }
  if (!libre && !b.forzar) return { ok: false, ocupado: true, disp: L.disp, t: L.t, desde: L.desde };
  const nuevo = { sid, t: ahora, desde: libre && L && L.sid === sid ? L.desde : ahora, disp: String(b.disp || 'Otro dispositivo').slice(0, 80) };
  await guardarPrivado(env, 'lock', nuevo);
  return { ok: true, tomado: !libre };
}
async function tengoCandado(env, req) {
  const sid = req.headers.get('X-Sid'); if (!sid) return true;   // paneles viejos sin sesión: se controla con la versión
  const L = await leerPrivado(env, 'lock');
  return !L || !L.sid || Date.now() - (L.t || 0) > LOCK_MS || L.sid === sid;
}
const OCUPADO = { ok: false, error: 'ocupado', detalle: 'Otro panel está editando. Este quedó en modo solo lectura.' };

async function avisarCelu(env, tipo, titulo, mensaje, prioridad) {
  try {
    const c = await leerPrivado(env, 'push');
    if (!c || !c.topic || c.on === false || (c.eventos && c.eventos[tipo] === false)) return { ok: false, error: 'apagado' };
    const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: c.topic, title: titulo, message: mensaje, priority: prioridad || 4, tags: ['shopping_cart'], click: 'https://kioscocheckpoint.com.ar/' }) });
    if (!r.ok) { console.log('PUSH error', r.status); await anotarError(env, 'Aviso al celular', 'No salió la notificación: ntfy respondió ' + r.status, titulo); }
    return { ok: r.ok };
  } catch (e) { console.log('PUSH error', e.message); return { ok: false, error: e.message }; }
}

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

/* ── AVISAME CUANDO HAYA ── un solo mail por anotación, cuando el producto se puede comprar */
/* Producto sin cantidad cargada: figura agotado, salvo que en el panel se elija venderlo sin límite. Los «a pedido» no necesitan stock */
const SIN_STOCK = 'agotado';
const sinCarga = (p, cfg) => p.disp !== 'pedido' && ((cfg.diseno || {}).sinStock || SIN_STOCK) !== 'libre';
const noHay = (p, q, cfg) => p.disp === 'proximo' || (q === null ? sinCarga(p, cfg) : q <= 0);
const AVISOS_DIA = 60;   // Resend gratis manda 100 por día: el resto queda para los mails de los pedidos
async function avisame(req, env) {
  const b = await req.json().catch(() => ({})) || {}, id = String(b.id || '').slice(0, 60), email = String(b.email || '').trim().slice(0, 160).toLowerCase();
  if (!emailOk(email)) return { ok: false, error: 'Revisá el email.' };
  if (!(await limite(env, 'avi:' + ipDe(req), 40, H))) return { ok: false, error: 'Demasiados intentos. Esperá un rato.' };
  const [cfg, s, t] = await Promise.all([leerConfig(env), env.DB.prepare('SELECT qty FROM stock WHERE id = ?').bind(id).first(), env.DB.prepare('SELECT COUNT(*) AS c FROM avisos WHERE email = ? AND enviado IS NULL').bind(email).first()]);
  const p = ((cfg && cfg.productos) || []).find(x => x.id === id);
  if (!p || p.oculto) return { ok: false, error: 'Ese producto ya no está en la tienda.' };
  if (!noHay(p, s ? s.qty : null, cfg)) return { ok: false, hay: true, error: '¡Ya hay stock! Recargá la página para comprarlo.' };
  if (t.c >= 20) return { ok: false, error: 'Ya estás anotado en muchos productos.' };
  await env.DB.prepare('INSERT INTO avisos (prod, email, creado) SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM avisos WHERE prod = ?1 AND email = ?2 AND enviado IS NULL)').bind(id, email, Date.now()).run();
  return { ok: true };
}
const linkProd = id => 'https://kioscocheckpoint.com.ar/?p=' + encodeURIComponent(id);
function mailHay(p, cfg) {
  const f = (p.fotos || []).find(x => /^https:\/\//.test(x));
  return { asunto: `¡Ya hay! ${p.nombre}`, html: plantilla('¡Ya está disponible! 🔔', `<p>Nos pediste que te avisemos cuando hubiera <b>${esc(p.nombre)}</b>. Ya lo podés comprar.</p>${f ? `<div style="text-align:center;margin:12px 0"><img src="${esc(f)}" alt="${esc(p.nombre)}" width="240" style="max-width:100%;border-radius:14px"></div>` : ''}<p style="text-align:center;font-size:24px;color:${K.verde};font-weight:bold;margin:8px 0">${plata(p.precio)}</p>${boton('Verlo en la tienda', linkProd(p.id))}<p style="color:${K.gris};font-size:12px">Las unidades no quedan reservadas: se venden por orden de compra. Este es el único aviso que te mandamos por este producto.</p>`, cfg) };
}
/* Corre al cargar stock, al publicar y cada 15 minutos. Avisa por orden de anotación, de a 3 personas por unidad disponible */
async function avisarHay(env) {
  const { results: E } = await env.DB.prepare('SELECT DISTINCT prod FROM avisos WHERE enviado IS NULL AND intentos < 3').all(); if (!E.length) return;
  const [cfg, S, hoy] = await Promise.all([leerConfig(env), env.DB.prepare('SELECT id, qty FROM stock WHERE qty IS NOT NULL').all(), env.DB.prepare('SELECT COUNT(*) AS c FROM avisos WHERE enviado > ?').bind(Date.now() - DIA).first()]);
  const Q = {}; S.results.forEach(x => { Q[x.id] = x.qty; }); let cupo = AVISOS_DIA - hoy.c;
  for (const { prod } of E) {
    const p = ((cfg && cfg.productos) || []).find(x => x.id === prod), q = prod in Q ? Q[prod] : null;
    if (!p || p.oculto || noHay(p, q, cfg) || cupo <= 0) continue;
    const { results: L } = await env.DB.prepare('SELECT id, email FROM avisos WHERE prod = ? AND enviado IS NULL AND intentos < 3 ORDER BY id LIMIT ?').bind(prod, Math.min(cupo, q === null ? 40 : q * 3)).all(), M = mailHay(p, cfg);
    for (const a of L) {
      const t = Date.now(), r = await env.DB.prepare('UPDATE avisos SET enviado = ?, intentos = intentos + 1 WHERE id = ? AND enviado IS NULL').bind(t, a.id).run();   // se marca antes: nunca sale dos veces
      if (!r.meta.changes) continue; cupo--;
      const m = await mail(env, a.email, M.asunto, M.html); if (!m.ok) await env.DB.prepare('UPDATE avisos SET enviado = NULL WHERE id = ?').bind(a.id).run();
    }
  }
}
/* ── CUPONES ── se guardan aparte de la tienda publicada (que es pública): nadie puede leer la lista de códigos */
const COD = c => String(c || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 20);
const hoyAR = () => new Date(Date.now() + AR).toISOString().slice(0, 10);
const leerCupones = async env => (await leerPrivado(env, 'cupones')) || {};
const VALE = "estado NOT IN ('cancelado', 'vencido')";   // un pedido cancelado o vencido devuelve el uso del cupón
const cuponVivo = c => !!(c && c.on !== false && !(c.vence && c.vence < hoyAR()));
/* Nunca descuenta más del 90% de los productos */
const descCupon = (c, sub) => Math.min(Math.floor(sub * 0.9), c.tipo === 'fijo' ? Math.round(c.valor) : Math.round(sub * c.valor / 100));
async function verCupon(req, env) {
  const b = await req.json().catch(() => ({})), k = COD(b && b.codigo);
  const cl = 'cup:' + ipDe(req); if (await bloqueado(env, cl, 25, H)) return { ok: false, espera: true, error: 'Probaste muchos cupones seguidos. Esperá un rato.' };
  const c = (await leerCupones(env))[k];
  if (!k || !cuponVivo(c)) { await limite(env, cl, 1e6, H); return { ok: false, error: 'Ese cupón no existe o ya venció.' }; }
  if (c.max > 0) { const u = await env.DB.prepare(`SELECT COUNT(*) AS c FROM pedidos WHERE cupon = ? AND ${VALE}`).bind(k).first(); if (u.c >= c.max) return { ok: false, error: 'Ese cupón ya se usó todas las veces disponibles.' }; }
  return { ok: true, cupon: { codigo: k, tipo: c.tipo, valor: c.valor, min: c.min || 0, suma: c.suma !== false, unico: !!c.unico } };
}
async function guardarCupon(env, b) {
  const k = COD(b.codigo); if (!/^[A-Z0-9_-]{3,20}$/.test(k)) return { ok: false, error: 'El código lleva de 3 a 20 letras o números, sin espacios ni acentos.' };
  const ruta = `$."${k}"`, base = env.DB.prepare("INSERT INTO config (k, v, t) VALUES ('cupones', '{}', ?) ON CONFLICT(k) DO NOTHING").bind(Date.now());
  if (b.borrar) { await env.DB.batch([base, env.DB.prepare("UPDATE config SET v = json_remove(v, ?) WHERE k = 'cupones'").bind(ruta)]); return { ok: true }; }
  const n = v => v === null || v === '' || v === undefined ? 0 : Number(v), viejo = (await leerCupones(env))[k];
  const c = { tipo: b.tipo === 'fijo' ? 'fijo' : 'pct', valor: n(b.valor), min: Math.round(n(b.min)), max: Math.floor(n(b.max)), vence: /^\d{4}-\d{2}-\d{2}$/.test(b.vence || '') ? b.vence : '', unico: b.unico === true, suma: b.suma !== false, on: b.on !== false, creado: (viejo && viejo.creado) || Date.now() };
  if (b.nuevo && viejo) return { ok: false, error: 'Ya tenés un cupón con ese código.' };
  if (!(c.valor > 0) || (c.tipo === 'pct' && c.valor > 90)) return { ok: false, error: c.tipo === 'pct' ? 'El porcentaje tiene que ser entre 1 y 90.' : 'Poné cuánto descuenta.' };
  if (!(c.min >= 0) || !(c.max >= 0)) return { ok: false, error: 'La compra mínima y los usos no pueden ser negativos.' };
  await env.DB.batch([base, env.DB.prepare("UPDATE config SET v = json_set(v, ?, json(?)) WHERE k = 'cupones'").bind(ruta, JSON.stringify(c))]);
  return { ok: true };
}
async function listaCupones(env) {
  const [C, u] = await Promise.all([leerCupones(env), env.DB.prepare(`SELECT cupon, COUNT(*) AS usos, SUM(CASE WHEN estado IN ('confirmado','armado','listo','entregado') THEN total ELSE 0 END) AS ventas, SUM(CASE WHEN estado IN ('confirmado','armado','listo','entregado') THEN 1 ELSE 0 END) AS pagos FROM pedidos WHERE cupon IS NOT NULL AND ${VALE} GROUP BY cupon`).all()]), U = {};
  u.results.forEach(x => { U[x.cupon] = x; });
  return Object.entries(C).sort((a, b) => b[1].creado - a[1].creado).map(([codigo, c]) => ({ codigo, ...c, vivo: cuponVivo(c), usos: (U[codigo] || {}).usos || 0, pagos: (U[codigo] || {}).pagos || 0, ventas: (U[codigo] || {}).ventas || 0 }));
}
/* Más vendidos: ventas pagadas de los últimos 90 días, con 3 unidades o más */
async function calcTop(env) {
  const { results } = await env.DB.prepare("SELECT items FROM pedidos WHERE estado IN ('confirmado','armado','listo','entregado') AND creado > ?").bind(Date.now() - 90 * DIA).all(), n = {};
  results.forEach(p => JSON.parse(p.items || '[]').forEach(i => { n[i.id] = (n[i.id] || 0) + i.quantity; }));
  await guardarPrivado(env, 'top', Object.entries(n).filter(x => x[1] >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]));
}
/* Link para compartir un producto: WhatsApp e Instagram muestran su foto y precio, y a la persona la lleva a la tienda */
async function paginaProducto(env, id) {
  const cfg = await leerConfig(env), p = ((cfg && cfg.productos) || []).find(x => x.id === id), casa = 'https://kioscocheckpoint.com.ar/';
  if (!p || p.oculto) return Response.redirect(casa, 302);
  const u = casa + '?p=' + encodeURIComponent(p.id), f = (p.fotos || []).find(x => /^https:\/\//.test(x)) || casa + 'og.jpg', t = `${p.nombre} — ${plata(p.precio)}`, d = String(p.desc || 'Productos innovadores y artículos de moda. Retiro gratis en Caballito, CABA.').replace(/\s+/g, ' ').slice(0, 160);
  return new Response(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(t)}</title><meta name="description" content="${esc(d)}"><meta property="og:type" content="product"><meta property="og:site_name" content="Kiosco Checkpoint"><meta property="og:title" content="${esc(t)}"><meta property="og:description" content="${esc(d)}"><meta property="og:image" content="${esc(f)}"><meta property="og:url" content="${esc(u)}"><meta name="twitter:card" content="summary_large_image"><link rel="canonical" href="${esc(u)}"><meta http-equiv="refresh" content="0;url=${esc(u)}"></head><body style="background:#000;color:#fff;font-family:sans-serif"><a style="color:#39ff14" href="${esc(u)}">${esc(t)}</a></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' } });
}
async function crearPedido(req, env, ctx) {
  const ip = ipDe(req);
  let b; try { b = await req.json(); } catch (e) { return { ok: false, error: 'Datos inválidos' }; }
  if (!b || typeof b !== 'object') return { ok: false, error: 'Datos inválidos' };
  /* Si se cortó la conexión y el cliente reintenta, se le devuelve el mismo pedido: nunca se duplica */
  const clave = /^[\w-]{16,64}$/.test(b.clave || '') ? b.clave : null;
  const mail1 = String(b.email || '').trim().slice(0, 160).toLowerCase();
  const [cupo, muchos, filas, ya] = await Promise.all([limite(env, 'pedi:' + ip, env.TURNSTILE_SECRET ? 90 : 30, H), bloqueado(env, 'ped:' + ip, env.TURNSTILE_SECRET ? 25 : 6, H),
    env.DB.prepare("SELECT k, v FROM config WHERE k IN ('tienda', 'costos', 'cupones')").all(),
    clave ? env.DB.prepare('SELECT numero, total, vence, envio_cotizar FROM pedidos WHERE clave = ? AND lower(email) = ?').bind(clave, mail1).first() : null, barrer(env)]);
  if (ya) return { ok: true, numero: ya.numero, total: ya.total, vence: ya.vence, cotizar: !!ya.envio_cotizar };
  if (!cupo || muchos) return { ok: false, error: 'Hiciste muchos pedidos seguidos. Esperá un rato o escribinos por WhatsApp.' };
  if (!(await captchaOk(env, b.captcha, ip))) return { ok: false, error: 'captcha' };
  const nombre = String(b.nombre || '').trim().slice(0, 120), email = String(b.email || '').trim().slice(0, 160);
  const entrega = ['envio', 'correo'].includes(b.entrega) ? b.entrega : 'retiro';
  let pago = entrega === 'correo' ? 'whatsapp' : b.pago === 'mp' ? 'mp' : 'transferencia';   // correo/interior: se cierra por WhatsApp
  if (!nombre) return { ok: false, error: 'Falta el nombre' };
  if (!emailOk(email)) return { ok: false, error: 'Email inválido' };
  if (entrega !== 'retiro' && !String(b.direccion || '').trim()) return { ok: false, error: 'Falta la dirección' };
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 60) return { ok: false, error: 'Carrito vacío' };

  /* Los precios SIEMPRE salen de la tienda publicada en el Worker, nunca del navegador */
  const G = {}; filas.results.forEach(f => { try { G[f.k] = JSON.parse(f.v); } catch (e) {} });
  const cfg = G.tienda;
  if (!cfg || !Array.isArray(cfg.productos)) return { ok: false, error: 'La tienda todavía no está publicada. Probá en un rato.' };
  const P = {}; cfg.productos.forEach(p => { if (!p.oculto) P[p.id] = p; });
  const items = b.items.map(i => ({ id: String(i.id || '').slice(0, 60), color: String(i.color || '').slice(0, 40), quantity: Math.floor(Number(i.quantity)) }));
  if (items.some(i => !P[i.id] || !(i.quantity >= 1))) return { ok: false, error: 'Un producto ya no está disponible. Recargá la página.' };
  const tot = agrupar(items);
  for (const [id, q] of Object.entries(tot)) if (q > MAX_UNIDADES) return { ok: false, error: `Máximo ${MAX_UNIDADES} unidades de ${P[id].nombre} por pedido. Para más, escribinos por WhatsApp.` };
  for (const i of items) {
    const p = P[i.id];
    if (p.disp === 'proximo') return { ok: false, error: p.nombre + ' todavía no está a la venta. Sacalo del carrito para seguir.' };
    if ((p.colores || []).length && !p.colores.includes(i.color)) return { ok: false, error: 'Elegí un color válido para ' + p.nombre };
    if (!(p.colores || []).length) i.color = '';
    let u = Number(p.precio) || 0;
    (p.tiers || []).slice().sort((x, y) => x.min - y.min).forEach(t => { if (tot[i.id] >= t.min) u = Number(t.precio); });
    i.unit_price = u; i.title = p.nombre + (i.color ? ' (' + i.color + ')' : '');
    if (p.disp === 'pedido') i.apedido = String(p.plazo || '').trim().slice(0, 80) || 'plazo a confirmar';   // el plazo que vio el cliente queda en el pedido
  }
  if (entrega === 'envio' && cfg.envios && cfg.envios.envio && cfg.envios.envio.antes) {   // zona sin precio: primero se acuerda el envío
    const z = (cfg.envios.zonas || []).find(x => x.nombre === b.zona);
    if (!z || z.precio === null || z.precio === '' || z.precio === undefined) pago = 'whatsapp';
  }
  const pg = pago === 'whatsapp' ? { ajuste: 0 } : (cfg.pagos || []).find(x => x.id === pago && x.on);
  if (!pg) return { ok: false, error: 'Esa forma de pago no está disponible' };
  if (pago === 'mp' && !(cfg.mp && cfg.mp.auto && env.MP_ACCESS_TOKEN)) return { ok: false, error: 'Mercado Pago no está disponible ahora' };
  const minimo = Number((cfg.carrito || {}).minimo) || 0;
  const sub = items.reduce((a, i) => a + i.quantity * i.unit_price, 0);
  if (minimo > 0 && sub < minimo) return { ok: false, error: 'El pedido mínimo es ' + plata(minimo) };
  /* El cupón se revisa y se calcula acá: lo que diga el navegador no cuenta */
  const codigo = COD(b.cupon), cup = codigo ? (G.cupones || {})[codigo] : null;
  if (codigo && !cuponVivo(cup)) return { ok: false, error: 'cupon', detalle: 'El cupón ' + codigo + ' no existe o ya venció. Lo sacamos de tu pedido: revisá el total.' };
  if (cup && sub < (cup.min || 0)) return { ok: false, error: 'cupon', detalle: 'El cupón ' + codigo + ' es para compras desde ' + plata(cup.min) + '.' };
  const descuento = cup ? descCupon(cup, sub) : 0, conDesc = sub - descuento;
  const ajuste = cup && cup.suma === false && Number(pg.ajuste) < 0 ? 0 : Number(pg.ajuste) || 0;
  const subtotal = Math.round(conDesc + conDesc * ajuste / 100);

  /* Entrega: el envío NUNCA se suma al cobro. En AMBA se guarda el precio aproximado de la zona (solo informativo);
     por correo/interior no hay pago online: el pedido se cierra por WhatsApp */
  const E = cfg.envios || {};
  let envio = 0, zona = '';
  const cotizar = entrega === 'retiro' ? 0 : 1;
  if (entrega === 'retiro' && !(E.retiro && E.retiro.on)) return { ok: false, error: 'El retiro no está disponible' };
  if (entrega === 'correo' && !(E.correo && E.correo.on)) return { ok: false, error: 'No estamos haciendo envíos por correo' };
  if (entrega === 'envio') {
    if (!(E.envio && E.envio.on)) return { ok: false, error: 'No estamos haciendo envíos por moto' };
    const Z = E.zonas || [];
    if (Z.length) {
      const z = Z.find(x => x.nombre === b.zona);
      if (z) { const lg = String(b.lugar || '').trim(), ok = lg && String(z.lug || '').split('\n').some(l => l.split(':')[0].trim() === lg); zona = z.nombre + (ok ? ' · ' + lg : ''); envio = (z.precio === null || z.precio === '' || z.precio === undefined) ? 0 : Number(z.precio) || 0; }
      else if (E.otrasZonas && b.zona === 'Otra zona') zona = 'Otra zona';
      else return { ok: false, error: 'No hacemos envíos por moto a esa zona. Podés elegir envío por correo o retiro en el local.' };
    }
  }
  if (entrega === 'correo') zona = 'Correo';
  const total = subtotal;
  /* Lo que no tiene cantidad cargada no se vende (se elige en Precios & Stock) */
  const cont = Object.keys(tot).filter(id => sinCarga(P[id], cfg));
  if (cont.length) {
    const hay = new Set((await env.DB.prepare(`SELECT id FROM stock WHERE qty IS NOT NULL AND id IN (${cont.map(() => '?').join(',')})`).bind(...cont).all()).results.map(x => x.id)), falta = cont.find(id => !hay.has(id));
    if (falta) return { ok: false, error: 'sin_stock', id: falta, disponible: 0 };
  }
  /* Si el precio cambió desde que el cliente armó el carrito, no se crea el pedido: se le muestra el nuevo total */
  if (b.total_visto !== undefined && Math.abs(total - Number(b.total_visto)) > 1) return { ok: false, error: 'precio_cambio', total };

  const [pend, cupoMail] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS c FROM pedidos WHERE lower(email) = ? AND estado = 'pendiente'").bind(email.toLowerCase()).first(), bloqueado(env, 'pedm:' + email.toLowerCase(), 4, H)]);
  if (pend.c >= MAX_PENDIENTES_EMAIL) return { ok: false, error: 'Ya tenés pedidos pendientes de pago. Pagá o esperá a que venzan antes de hacer otro.' };
  if (cupoMail) return { ok: false, error: 'Demasiados pedidos con ese email. Esperá un rato.' };

  const res = await reservar(env, items);
  if (!res.ok) return res;
  /* Aviso al celular cuando un producto cruza el límite de «queda poco» (una sola vez, al cruzarlo) */
  const poco = Number(((cfg.diseno || {}).poco) ?? 4) || 0;
  const bajos = Object.entries(agrupar(items)).filter(([id, q]) => id in res.queda && res.queda[id] <= poco && res.queda[id] + q > poco).map(([id]) => `${(cfg.productos.find(x => x.id === id) || {}).nombre}: ${res.queda[id] ? 'quedan ' + res.queda[id] : 'se agotó'}`);
  const KC = (G.costos && G.costos.costos) || {}; items.forEach(i => { if (KC[i.id] !== undefined) i.costo = KC[i.id]; });

  const horas = Math.min(72, Math.max(1, Number((cfg.legal || {}).reservaHoras) || 24));
  const ahora = Date.now(), vence = ahora + (pago === 'mp' ? 2 * H : horas * H);
  const cor = (v, l) => String(v || '').trim().slice(0, l);
  const p = { creado: ahora, estado: 'pendiente', pago, nombre, email, tel: cor(b.tel, 40), entrega, direccion: entrega !== 'retiro' ? cor(b.direccion, 300) : '', notas: cor(b.notas, 500), items, subtotal, total,
    envio_costo: envio, envio_cotizar: cotizar, zona, vence, reservado: 1, ip, dni: cor(b.dni, 20), empresa: cor(b.empresa, 120), fact: cor(b.fact, 400),
    modo: entrega === 'correo' && ['domicilio', 'sucursal'].includes(b.modo) ? b.modo : '', novedades: b.novedades === true ? 1 : 0, clave, devuelto: 0, cupon: cup ? codigo : null, descuento };
  const cols = Object.keys(p);
  try {
    /* Los límites del cupón se controlan en el mismo guardado: dos compras juntas no pueden pasarse */
    const si = [], siV = [];
    if (cup && cup.max > 0) { si.push(`(SELECT COUNT(*) FROM pedidos WHERE cupon = ? AND ${VALE}) < ?`); siV.push(codigo, cup.max); }
    if (cup && cup.unico) { si.push(`NOT EXISTS (SELECT 1 FROM pedidos WHERE cupon = ? AND lower(email) = ? AND ${VALE})`); siV.push(codigo, email.toLowerCase()); }
    const r = await env.DB.prepare(`INSERT INTO pedidos (${cols.join(', ')}, numero) SELECT ${cols.map(() => '?').join(', ')}, '' WHERE ${si.join(' AND ') || '1 = 1'} RETURNING n`).bind(...cols.map(c => c === 'items' ? JSON.stringify(items) : p[c]), ...siV).first();
    if (!r) { await liberar(env, items, 'Cupón sin usos: pedido no creado', null); return { ok: false, error: 'cupon', detalle: 'El cupón ' + codigo + ' ya no tiene usos disponibles para vos. Lo sacamos de tu pedido: revisá el total.' }; }
    p.n = r.n; p.numero = 'CP-' + pad(r.n);
    await env.DB.batch([env.DB.prepare('UPDATE pedidos SET numero = ? WHERE n = ?').bind(p.numero, p.n),
      ...sqlMovs(env, items, -1, pago === 'mp' ? 'Reserva (Mercado Pago)' : pago === 'whatsapp' ? 'Reserva (cierra por WhatsApp)' : 'Reserva (transferencia)', p.numero)]);
  } catch (e) {   // si el pedido no se pudo guardar, el stock vuelve: nunca queda descontado de más
    await liberar(env, items, 'Pedido no guardado', p.numero || null);
    if (p.n) await env.DB.prepare('DELETE FROM pedidos WHERE n = ?').bind(p.n).run();
    throw e;
  }
  /* Mails y aviso al celular: salen aparte, el cliente no los espera */
  ctx.waitUntil((async () => {
    await Promise.all([limite(env, 'ped:' + ip, 1e6, H), limite(env, 'pedm:' + email.toLowerCase(), 1e6, H),
      bajos.length ? avisarCelu(env, 'stock', '📦 Queda poco stock', bajos.join(' · '), 3) : null,
      avisarCelu(env, 'pedido', `Pedido nuevo ${p.numero} — ${plata(p.total)}`, `${p.nombre.split(' ')[0]} · ${p.entrega === 'envio' ? 'Moto' + (p.zona ? ' (' + p.zona + ')' : '') + (p.pago === 'whatsapp' ? ' · acordar envío' : '') : p.entrega === 'correo' ? 'Correo (cierra por WhatsApp)' : 'Retiro'} · ${pagoTxt(p)} · ${items.reduce((a, i) => a + i.quantity, 0)} u.`),
      avisar(env, p, 'nuevo', null, cfg).then(m => avisarDueno(env, `Pedido nuevo ${p.numero} — ${plata(p.total)}`,
        `${recibo(p, cfg)}${p.notas ? caja(etiqueta('Aclaraciones del cliente') + esc(p.notas)) : ''}${m.ok ? '' : '<p style="color:#ff6b6b">⚠️ El mail al cliente no salió: ' + esc(m.error) + '</p>'}`, cfg))]);
  })().catch(e => console.log('AVISOS error', e.message)));
  return { ok: true, numero: p.numero, total: p.total, vence, cotizar: !!cotizar };
}

async function accionAdmin(req, env) {
  const b = await req.json().catch(() => ({}));
  const p = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(Number(b.n)).first());
  if (!p) return { ok: false, error: 'No encontré ese pedido' };
  /* Solo cambia si el pedido sigue en el estado que se leyó: un doble clic o un pago que entra justo no lo pisan */
  const up = async (sql, ...v) => { const r = await env.DB.prepare(`UPDATE pedidos SET ${sql} WHERE n = ? AND estado = ?`).bind(...v, p.n, p.estado).run(); return r.meta.changes === 1; };
  const CAMBIO = { ok: false, error: 'El pedido cambió recién (otro clic, otro panel o un pago). Actualizá la lista y miralo de nuevo.' };
  const recargar = async () => parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(p.n).first());
  let m = null;

  if (b.accion === 'estado') {
    const to = b.estado, de = p.estado;
    const ok = { confirmado: ['pendiente', 'revisar', 'vencido'], armado: ['confirmado'], listo: ['armado'], entregado: ['listo'] }[to];
    if (!ok || !ok.includes(de)) return { ok: false, error: `No se puede pasar de ${de} a ${to}` };
    if (to === 'confirmado') {
      if (!(await up('estado = ?, reservado = 1, vence = NULL, nota = NULL', 'confirmado'))) return CAMBIO;
      if (!p.reservado) {
        if ((await reservar(env, p.items)).ok) await movs(env, p.items, -1, 'Pedido reactivado', p.numero);
        else { await forzar(env, p.items, 'Reactivado sin stock suficiente', p.numero); await env.DB.prepare('UPDATE pedidos SET nota = ? WHERE n = ?').bind('Ojo: al reactivar no alcanzaba el stock de un producto.', p.n).run(); }
      }
    } else if (to === 'listo') {
      if (!(await up('estado = ?, retira_hasta = ?', 'listo', p.entrega === 'retiro' ? habiles(Date.now(), 72) : null))) return CAMBIO;
    } else if (to === 'entregado') {
      if (!(await up('estado = ?, entregado_en = ?', 'entregado', Date.now()))) return CAMBIO;
    } else if (!(await up('estado = ?', to))) return CAMBIO;
    m = await avisar(env, await recargar(), to);
  } else if (b.accion === 'cancelar') {
    if (p.estado === 'entregado' || p.estado === 'cancelado') return { ok: false, error: 'Ese pedido ya está ' + p.estado };
    const motivo = String(b.motivo || '').trim().slice(0, 300);
    /* Devolución automática por Mercado Pago: solo si el admin la pide y el pago está acreditado */
    let dev = 0;
    if (b.devolver) {
      if (p.pago !== 'mp' || !p.mp_id) return { ok: false, error: 'Este pedido no se cobró con Mercado Pago: la devolución se hace por el mismo medio (transferencia).' };
      if (['pendiente', 'vencido'].includes(p.estado)) return { ok: false, error: 'Este pedido no tiene un pago acreditado para devolver.' };
      const rr = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(p.mp_id)}/refunds`, { method: 'POST', headers: { Authorization: 'Bearer ' + env.MP_ACCESS_TOKEN, 'Content-Type': 'application/json', 'X-Idempotency-Key': 'dev-' + p.numero }, body: '{}' });
      const jj = await rr.json().catch(() => ({}));
      if (!rr.ok) { console.log('MP DEVOLUCION ERROR', rr.status, JSON.stringify(jj)); await anotarError(env, 'Mercado Pago', 'No se pudo devolver un pago: ' + mpMotivo(rr.status, jj), '', p.numero); return { ok: false, error: 'Mercado Pago no hizo la devolución: ' + mpMotivo(rr.status, jj) + '. El pedido NO se canceló.' }; }
      dev = Number(jj.amount) || p.total;
    }
    /* Recién ahora, con la plata ya devuelta, se cancela y vuelve el stock */
    const fin = { devuelto: dev, nota: (motivo ? 'Cancelado: ' + motivo : 'Cancelado') + (dev ? ` · Devuelto ${plata(dev)} por Mercado Pago` : '') };
    let hecho = await cerrarYLiberar(env, p, 'cancelado', 'Pedido cancelado', fin);
    if (!hecho && dev) { const q = await recargar(); if (q.estado === 'revisar') hecho = await cerrarYLiberar(env, q, 'cancelado', 'Pedido cancelado', fin); }   // el aviso de MP por la devolución llegó primero
    if (!hecho) return CAMBIO;
    m = await avisar(env, await recargar(), 'cancelado', motivo);
  } else if (b.accion === 'envio') {
    const c = Number(b.costo);
    if (p.entrega === 'retiro' || !(c >= 0)) return { ok: false, error: 'Costo de envío inválido' };
    if (!(await up('envio_costo = ?, envio_cotizar = 0', c))) return CAMBIO;   // el envío se informa, no cambia lo cobrado
    m = await avisar(env, await recargar(), 'envio');
  } else if (b.accion === 'seguimiento') {
    const g = String(b.seguimiento || '').trim().slice(0, 300);
    if (p.entrega !== 'correo' || !g) return { ok: false, error: 'Falta el número de seguimiento' };
    if (!['confirmado', 'armado', 'listo', 'entregado'].includes(p.estado)) return { ok: false, error: 'Primero confirmá el pago del pedido' };
    const sale = ['confirmado', 'armado'].includes(p.estado);   // cargar el número lo pasa a despachado, con un solo mail
    if (!(await up(sale ? "seguimiento = ?, estado = 'listo'" : 'seguimiento = ?', g))) return CAMBIO;
    m = await avisar(env, await recargar(), sale ? 'listo' : 'seguimiento');
  } else if (b.accion === 'factura') {
    const f = String(b.factura || '').trim().slice(0, 500);
    if (!(await up('factura = ?', f))) return CAMBIO;
    if (f) m = await avisar(env, await recargar(), 'factura');
  } else return { ok: false, error: 'Acción desconocida' };

  const q = await recargar();
  if (b.accion !== 'cancelar') await anotarCambios(env, [{ g: 'pedido', ref: p.numero, nombre: p.nombre, campo: { estado: 'Estado', envio: 'Costo de envío', seguimiento: 'N° de seguimiento', factura: 'Factura' }[b.accion],
    antes: b.accion === 'estado' ? p.estado : b.accion === 'envio' ? (p.envio_costo ? plata(p.envio_costo) : '') : p[b.accion], desp: b.accion === 'estado' ? q.estado : b.accion === 'envio' ? plata(q.envio_costo) : q[b.accion] }], await quien(env));
  return { ok: true, mail: !!(m && m.ok), mailError: m && !m.ok ? m.error : undefined };
}

/* ── MERCADO PAGO ── */
function mpMotivo(status, j) {
  const t = [j.message, j.error, (j.cause || []).map(c => c.description || c.code).join(', ')].filter(Boolean).join(' — ');
  return 'MP ' + status + (t ? ': ' + t : '');
}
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
  if (!r.ok || !j.init_point) { console.log('MP PREFERENCIA ERROR', r.status, JSON.stringify(j)); await anotarError(env, 'Mercado Pago', 'No se pudo abrir el pago: ' + mpMotivo(r.status, j), 'Un cliente no pudo pagar.'); return { ok: false, error: 'Mercado Pago no respondió bien', detalle: mpMotivo(r.status, j) }; }
  return { ok: true, init_point: j.init_point };
}

/* Los avisos (mail y celular) salen aparte para contestar rápido */
async function procesarPago(env, id, ctx) {
  const luego = f => ctx.waitUntil(f().catch(e => console.log('AVISOS error', e.message)));
  if (!env.MP_ACCESS_TOKEN || !/^\d+$/.test(String(id))) return null;
  const r = await fetch('https://api.mercadopago.com/v1/payments/' + id, { headers: { Authorization: 'Bearer ' + env.MP_ACCESS_TOKEN } });
  if (!r.ok) { console.log('PAGO no encontrado', id, r.status); if (r.status >= 500 || [401, 403, 429].includes(r.status)) throw new Error('MP respondió ' + r.status); return null; }
  const x = await r.json(), ref = x.external_reference, amount = Number(x.transaction_amount) || 0, status = x.status;
  console.log('PAGO', id, 'ref', ref, 'estado', status, 'monto', amount, x.currency_id);
  /* Devoluciones, contracargos o reclamos sobre un pago que ya confirmó un pedido */
  if (ref && ['refunded', 'charged_back', 'cancelled', 'in_mediation'].includes(status)) {
    const q = await env.DB.prepare('SELECT * FROM pedidos WHERE numero = ? AND mp_id = ?').bind(ref, String(id)).first();
    if (q && !['cancelado', 'revisar'].includes(q.estado)) {
      const nota = `Mercado Pago marcó el pago ${id} como "${status}" (devolución, contracargo o reclamo). No entregues sin revisar.`;
      const u = await env.DB.prepare("UPDATE pedidos SET estado = 'revisar', nota = ? WHERE n = ? AND estado = ?").bind(nota, q.n, q.estado).run();
      if (u.meta.changes) await anotarCambios(env, [{ g: 'pedido', ref, nombre: q.nombre, campo: 'Devolución o reclamo en Mercado Pago', antes: q.estado, desp: 'revisar' }], 'Mercado Pago');
      if (u.meta.changes) luego(async () => {
        await avisarCelu(env, 'revisar', `⚠️ ${status} en ${ref}`, 'Devolución, contracargo o reclamo en Mercado Pago. No entregues sin revisar.', 5);
        await avisarDueno(env, `⚠️ ${status} en el pedido ${ref}`, '<p>' + esc(nota) + '</p>');
      });
    }
  }
  if (status !== 'approved' || !ref) return { status, amount, ref };
  const p = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE numero = ?').bind(ref).first());
  if (!p) { console.log('PAGO sin pedido', ref); await anotarError(env, 'Mercado Pago', 'Llegó un pago que no corresponde a ningún pedido', 'Pago ' + id + ' · ' + ref); return { status, amount, ref }; }
  if (p.mp_id === String(id)) return { status, amount, ref };           // ya procesado
  if (['pendiente', 'vencido'].includes(p.estado)) {
    const raro = Math.abs(amount - p.total) > 1 || x.currency_id !== 'ARS';
    let nota = raro ? `El monto pagado (${plata(amount)}) no coincide con el pedido (${plata(p.total)}). Mirá el pago ${id} en Mercado Pago.` : null;
    /* Mercado Pago avisa varias veces y el cliente vuelve al mismo tiempo: gana uno solo, así no hay doble descuento ni mails repetidos */
    const u = await env.DB.prepare('UPDATE pedidos SET estado = ?, mp_id = ?, reservado = 1, vence = NULL, nota = ? WHERE n = ? AND estado = ?').bind(raro ? 'revisar' : 'confirmado', String(id), nota, p.n, p.estado).run();
    if (!u.meta.changes) return procesarPago(env, id, ctx);   // cambió recién (por ejemplo, justo venció): se vuelve a mirar
    await anotarCambios(env, [{ g: 'pedido', ref, nombre: p.nombre, campo: raro ? 'Pago con un monto distinto' : 'Pago aprobado: ' + plata(amount), antes: p.estado, desp: raro ? 'revisar' : 'confirmado' }], 'Mercado Pago');
    if (!p.reservado) {
      if ((await reservar(env, p.items)).ok) await movs(env, p.items, -1, 'Pago tardío: stock reservado de nuevo', p.numero);
      else { await forzar(env, p.items, 'Pago tardío sin stock suficiente', p.numero); nota = (nota ? nota + ' ' : '') + 'El pago llegó con la reserva vencida y no alcanzaba el stock: revisalo.'; await env.DB.prepare('UPDATE pedidos SET nota = ? WHERE n = ?').bind(nota, p.n).run(); }
    }
    luego(async () => {
      const q = parse(await env.DB.prepare('SELECT * FROM pedidos WHERE n = ?').bind(p.n).first());
      await Promise.all([raro ? null : avisar(env, q, 'confirmado'),
        avisarCelu(env, raro ? 'revisar' : 'pago', `${raro ? '⚠️ REVISAR ' : '💰 Pago aprobado '}${ref} — ${plata(amount)}`, raro ? 'Mirá el pago en Mercado Pago antes de entregar.' : 'Mercado Pago aprobó el pago. Ya podés armarlo.', raro ? 5 : 4),
        avisarDueno(env, `${raro ? '⚠️ REVISAR' : 'Pago aprobado'} ${ref} — ${plata(amount)}`, `${recibo(q)}${nota ? '<p style="color:#ff6b6b">' + esc(nota) + '</p>' : ''}`)]);
    });
  } else if (!String(p.nota || '').includes(`(${id})`)) {   // segundo pago del mismo pedido: se avisa una vez y no se pierde el pago original
    await env.DB.prepare('UPDATE pedidos SET mp_id = COALESCE(mp_id, ?), nota = ? WHERE n = ?').bind(String(id), `Llegó un pago aprobado (${id}) con el pedido ${p.estado}. Revisalo.${p.nota ? ' ' + p.nota : ''}`.slice(0, 900), p.n).run();
    luego(() => avisarDueno(env, `⚠️ Pago a un pedido ${p.estado}: ${ref}`, `<p>Llegó el pago ${id} por ${plata(amount)} y el pedido estaba ${esc(p.estado)}.</p>`));
  }
  return { status, amount, ref };
}

/* ── ARREPENTIMIENTO ── */
function htmlArrep(p, codigo, ahora, cfg) {
  return plantilla('Registramos tu arrepentimiento ✅',
    `Hola ${esc(p.nombre)}, recibimos tu solicitud para revocar la compra del pedido <b>${esc(p.numero)}</b>.${caja(`Código de constancia: <b style="color:#39ff14;font-size:18px">${codigo}</b><br>Fecha: ${fecha(ahora)}`)}<p>Nos vamos a comunicar con vos para coordinar la devolución. Los gastos de devolución corren por nuestra cuenta.</p>`, cfg, 'Constancia ' + codigo);
}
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
  await mail(env, p.email, `Constancia de arrepentimiento ${codigo}`, htmlArrep(p, codigo, ahora, await leerConfig(env)), p.numero);
  await anotarCambios(env, [{ g: 'pedido', ref: p.numero, nombre: p.nombre, campo: 'Pidió arrepentimiento ' + codigo, desp: motivo }], 'Cliente');
  await avisarCelu(env, 'arrepentimiento', `Arrepentimiento ${codigo}`, `Pedido ${p.numero} · ${plata(p.total)}`);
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
async function servirMedia(req, env, key, ctx) {
  if (!env.MEDIA || !/^m\/[\w.-]+$/.test(key)) return new Response('No encontrado', { status: 404 });
  const cache = caches.default, ck = new Request(req.url, { method: 'GET' }), rh = req.headers.get('Range');
  if (!rh) { const c = await cache.match(ck); if (c) return c; }
  const o0 = rh ? null : await env.MEDIA.get(key), head = rh ? await env.MEDIA.head(key) : o0;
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
  const o = o0 || await env.MEDIA.get(key);
  if (!o) return new Response('No encontrado', { status: 404 });
  const res = new Response(o.body, { headers: { ...base, 'Content-Length': String(head.size) } });
  if (head.size < 20 * 1024 * 1024) ctx.waitUntil(cache.put(ck, res.clone()).catch(() => {}));
  return res;
}

/* ── MUESTRAS DE MAILS ── */
const MUESTRAS = {
  nuevo_transferencia: ['nuevo', { pago: 'transferencia' }], nuevo_mp: ['nuevo', { pago: 'mp', entrega: 'envio', zona: 'CABA', envio_costo: 3000, envio_cotizar: 1, direccion: 'Av. Siempre Viva 742, CABA' }],
  nuevo_correo: ['nuevo', { pago: 'whatsapp', entrega: 'correo', zona: 'Correo', envio_cotizar: 1, direccion: 'San Martín 123, Rosario, Santa Fe, CP 2000' }],
  confirmado: ['confirmado', { estado: 'confirmado', pago: 'mp', mp_id: '123456789' }], armado: ['armado', { estado: 'armado' }],
  listo_retiro: ['listo', { estado: 'listo' }], despachado: ['listo', { estado: 'listo', entrega: 'envio', zona: 'CABA', envio_costo: 3000, envio_cotizar: 0, direccion: 'Av. Siempre Viva 742, CABA' }],
  envio: ['envio', { entrega: 'correo', pago: 'whatsapp', zona: 'Correo', envio_costo: 7500, envio_cotizar: 0, direccion: 'San Martín 123, Rosario, Santa Fe, CP 2000' }],
  seguimiento: ['listo', { estado: 'listo', entrega: 'correo', modo: 'domicilio', dni: '30123456', pago: 'whatsapp', zona: 'Correo', envio_costo: 7500, envio_cotizar: 0, direccion: 'San Martín 123, Rosario, Santa Fe, CP 2000', seguimiento: '000000123456789' }],
  entregado: ['entregado', { estado: 'entregado', factura: '0001-00001234' }], cancelado: ['cancelado', { estado: 'cancelado' }],
  factura: ['factura', { estado: 'entregado', factura: '0001-00001234' }], arrepentimiento: ['arrepentimiento', {}], aviso_dueno: ['dueno', {}], hay_stock: ['hay', {}]
};
async function muestraMail(env, tipo, enviar) {
  const cfg = await leerConfig(env), M = MUESTRAS[tipo];
  if (!M) return { ok: false, error: 'Tipo desconocido' };
  const prods = ((cfg && cfg.productos) || []).filter(x => x.precio > 0).slice(0, 2);
  const items = prods.length ? prods.map((x, k) => ({ id: x.id, title: x.nombre + ((x.colores || [])[0] ? ' (' + x.colores[0] + ')' : ''), color: (x.colores || [])[0] || '', quantity: k ? 1 : 2, unit_price: Number(x.precio) }))
    : [{ id: 'x', title: 'Producto de ejemplo', color: '', quantity: 2, unit_price: 4500 }];
  const sub = items.reduce((a, i) => a + i.quantity * i.unit_price, 0), ahora = Date.now();
  const p = Object.assign({ numero: 'CP-0999', creado: ahora, estado: 'pendiente', pago: 'transferencia', nombre: 'Cliente de Prueba', email: env.MAIL_OWNER || 'prueba@ejemplo.com', tel: '11 5555-5555',
    entrega: 'retiro', direccion: '', zona: '', notas: '', items, subtotal: sub, total: sub, envio_costo: 0, envio_cotizar: 0, vence: ahora + 24 * H, retira_hasta: habiles(ahora, 72), factura: '', mp_id: '' }, M[1]);
  let asunto, html;
  if (M[0] === 'arrepentimiento') { asunto = 'Constancia de arrepentimiento AR-0999'; html = htmlArrep(p, 'AR-0999', ahora, cfg); }
  else if (M[0] === 'hay') { const m = mailHay(prods[0] || { id: 'x', nombre: 'Producto de ejemplo', precio: 4500 }, cfg); asunto = m.asunto; html = m.html; }
  else if (M[0] === 'dueno') { asunto = `Pedido nuevo ${p.numero} — ${plata(p.total)}`; html = plantilla(asunto, recibo(p, cfg) + caja(etiqueta('Aclaraciones del cliente') + 'Ejemplo: tocar timbre 2B'), cfg); }
  else { const m = mailCliente(env, p, M[0], M[0] === 'cancelado' ? 'Ejemplo: no llegamos a esa zona' : '', cfg); asunto = m.asunto; html = m.html; }
  if (!enviar) return { ok: true, asunto, html };
  if (!env.MAIL_OWNER) return { ok: false, error: 'Falta MAIL_OWNER en las variables del Worker', asunto, html };
  const r = await mail(env, env.MAIL_OWNER, '[PRUEBA] ' + asunto, html, 'PRUEBA');
  return r.ok ? { ok: true, enviado: env.MAIL_OWNER, asunto, html } : { ok: false, error: r.error, asunto, html };
}

/* ── DASHBOARD ── */
const diaAR = ms => new Date(ms + AR).toISOString().slice(0, 10);
const mesAR = ms => new Date(ms + AR).toISOString().slice(0, 7);
const PAGADOS = ['confirmado', 'armado', 'listo', 'entregado'];
/* Costos estimados del dueño: viven aparte de la tienda publicada (que es pública) y solo salen con la contraseña del panel */
async function leerCostos(env) { const c = await leerPrivado(env, 'costos') || {}; return { costos: c.costos || {}, mp: Number(c.mp) || 0 }; }
async function guardarCosto(env, b) {
  const num = v => v === null || v === '' || v === undefined ? null : Number(v);
  const L = [env.DB.prepare(`INSERT INTO config (k, v, t) VALUES ('costos', '{"costos":{},"mp":0}', ?) ON CONFLICT(k) DO NOTHING`).bind(Date.now())];
  if (b.mp !== undefined) { const m = num(b.mp) || 0; if (!(m >= 0 && m < 100)) return { ok: false, error: 'Comisión inválida' }; L.push(env.DB.prepare("UPDATE config SET v = json_set(v, '$.mp', ?) WHERE k = 'costos'").bind(m)); }
  if (b.id) {
    const id = String(b.id), v = num(b.costo), ruta = `$.costos."${id}"`;
    if (!/^[\w.-]{1,60}$/.test(id)) return { ok: false, error: 'Producto inválido' };
    if (v === null) L.push(env.DB.prepare("UPDATE config SET v = json_remove(v, ?) WHERE k = 'costos'").bind(ruta));
    else if (v >= 0 && v < 1e9) L.push(env.DB.prepare("UPDATE config SET v = json_set(v, ?, ?) WHERE k = 'costos'").bind(ruta, v));
    else return { ok: false, error: 'Costo inválido' };
  }
  await env.DB.batch(L);
  return { ok: true, ...(await leerCostos(env)) };
}
/* Lo que queda de cada venta: lo cobrado − costo de la mercadería − comisión de Mercado Pago */
function gananciaDe(pedidos, K) {
  let g = 0, ventas = 0, sin = 0;
  for (const p of pedidos) {
    const its = JSON.parse(p.items || '[]'), cs = its.map(i => i.costo !== undefined ? i.costo : K.costos[i.id]);
    if (cs.some(c => c === undefined || c === null)) { sin++; continue; }
    ventas += p.total; g += p.total - its.reduce((a, i, k) => a + i.quantity * cs[k], 0) - (p.pago === 'mp' ? p.total * K.mp / 100 : 0);
  }
  return { ganancia: Math.round(g), ventas, pedidos: pedidos.length - sin, sinCosto: sin };
}
async function dashboard(env) {
  await barrer(env);
  const ahora = Date.now(), hoy0 = Date.parse(diaAR(ahora) + 'T00:00:00-03:00'), mes0 = Date.parse(mesAR(ahora) + '-01T00:00:00-03:00');
  const desde = Math.min(mes0, hoy0 - 13 * DIA);
  const [ped, est, g, KM] = await Promise.all([env.DB.prepare(`SELECT creado, total, items, pago, estado, entrega FROM pedidos WHERE creado >= ? AND estado IN ('confirmado','armado','listo','entregado')`).bind(desde).all(),
    env.DB.prepare(`SELECT estado, COUNT(*) AS c FROM pedidos WHERE estado IN ('pendiente','revisar','confirmado','armado','listo') GROUP BY estado`).all(),
    env.DB.prepare('SELECT COALESCE(SUM(monto),0) AS s FROM gastos WHERE fecha >= ? AND fecha <= ?').bind(mesAR(ahora) + '-01', mesAR(ahora) + '-31').first(), leerCostos(env)]);
  const results = ped.results, estados = est.results;
  const suma = (a, f) => a.filter(f).reduce((x, p) => x + p.total, 0), cuenta = (a, f) => a.filter(f).length;
  const hoy = p => p.creado >= hoy0, sem = p => p.creado >= hoy0 - 6 * DIA, mes = p => p.creado >= mes0;
  const dias = []; for (let i = 13; i >= 0; i--) { const d0 = hoy0 - i * DIA; dias.push({ dia: diaAR(d0), total: suma(results, p => p.creado >= d0 && p.creado < d0 + DIA) }); }
  const top = {}; results.filter(mes).forEach(p => JSON.parse(p.items || '[]').forEach(i => { const k = i.id; top[k] = top[k] || { id: k, nombre: (i.title || '').replace(/ \([^)]*\)$/, ''), unidades: 0, total: 0 }; top[k].unidades += i.quantity; top[k].total += i.quantity * i.unit_price; }));
  const gan = gananciaDe(results.filter(mes), KM);
  const ventasMes = suma(results, mes), nMes = cuenta(results, mes);
  return { ok: true,
    hoy: { ventas: suma(results, hoy), pedidos: cuenta(results, hoy) },
    semana: { ventas: suma(results, sem), pedidos: cuenta(results, sem) },
    mes: { ventas: ventasMes, pedidos: nMes, ticket: nMes ? Math.round(ventasMes / nMes) : 0, gastos: g.s, resultado: ventasMes - g.s, gan,
      mp: suma(results, p => mes(p) && p.pago === 'mp'), transferencia: suma(results, p => mes(p) && p.pago === 'transferencia'), whatsapp: suma(results, p => mes(p) && p.pago === 'whatsapp') },
    dias, top: Object.values(top).sort((a, b) => b.unidades - a.unidades).slice(0, 8),
    estados: Object.fromEntries(estados.map(e => [e.estado, e.c])) };
}

/* ── RUTAS ── */
async function rutas(req, env, ctx) {
  const url = new URL(req.url), r = url.pathname.replace(/\/+$/, '') || '/', M = req.method;
  if (M === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
  if (M === 'GET' && r.startsWith('/media/')) return servirMedia(req, env, 'm/' + r.slice(7), ctx);
  if (r === '/salud') return J(req, env, { ok: true, version: VERSION_WORKER, token: !!env.MP_ACCESS_TOKEN, db: !!env.DB, admin: !!env.ADMIN_PASSWORD, mail: !!(env.RESEND_API_KEY && env.MAIL_FROM), media: !!env.MEDIA, captcha: !!env.TURNSTILE_SECRET });

  /* Webhook de Mercado Pago */
  if (r === '/webhook') {
    let id = url.searchParams.get('data.id') || url.searchParams.get('id'), tipo = url.searchParams.get('type') || url.searchParams.get('topic');
    if (M === 'POST') { const b = await req.json().catch(() => ({})); id = id || (b.data && b.data.id); tipo = tipo || b.type || b.topic; }
    /* Si no se pudo consultar el pago, se contesta 500 a propósito: así Mercado Pago vuelve a avisar y no se pierde ninguno */
    if (env.DB && id && (!tipo || tipo === 'payment')) { try { await prep(env); await procesarPago(env, id, ctx); } catch (e) { console.log('PAGO error', e.message); await anotarError(env, 'Mercado Pago', 'No se pudo consultar un pago: ' + e.message, 'Pago ' + id + '. Mercado Pago va a volver a avisar.'); return new Response('reintentar', { status: 500 }); } }
    return new Response('ok');
  }

  if (!env.DB) return J(req, env, { ok: false, error: 'Falta conectar la base (DB)' }, 500);
  if (M === 'GET' && r === '/config') {   // lo primero que pide la tienda: una sola consulta, sin esperar la revisión de tablas
    let c; try { c = await leerConfig(env); ctx.waitUntil(prep(env).catch(e => console.log('PREP error', e.message))); } catch (e) { await prep(env); c = await leerConfig(env); }
    if (c) delete c.pinHash;
    return new Response(JSON.stringify({ ok: true, config: c }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req, env) } });
  }
  await prep(env);
  if (M === 'GET' && r === '/stock') {
    const sql = 'SELECT id, qty FROM stock WHERE qty IS NOT NULL', x = await env.DB.batch([env.DB.prepare(VENCIDAS).bind(Date.now()), env.DB.prepare(sql), env.DB.prepare("SELECT v FROM config WHERE k = 'top'"), env.DB.prepare("SELECT v FROM config WHERE k = 'cupones'")]);
    let { results } = x[1];
    if (x[0].results.length) { await vencer(env, x[0].results); results = (await env.DB.prepare(sql).all()).results; }
    const s = {}; results.forEach(x => { s[x.id] = Math.max(0, x.qty); });
    return J(req, env, { ok: true, stock: s, top: x[2].results[0] ? JSON.parse(x[2].results[0].v) : [],
      cupones: x[3].results[0] ? Object.values(JSON.parse(x[3].results[0].v)).some(cuponVivo) : false });   // solo si hay alguno activo, nunca cuáles
  }
  if (M === 'GET' && r.startsWith('/p/')) { let id = ''; try { id = decodeURIComponent(r.slice(3)); } catch (e) {} return paginaProducto(env, id); }
  if (M === 'POST' && r === '/avisame') return J(req, env, await avisame(req, env));
  if (M === 'POST' && r === '/cupon') return J(req, env, await verCupon(req, env));
  if (M === 'POST' && r === '/pedido') {
    const x = await crearPedido(req, env, ctx);
    if (!x.ok && ['sin_stock', 'precio_cambio', 'cupon'].includes(x.error)) ctx.waitUntil((async () => {
      const p = x.id && ((await leerConfig(env)).productos || []).find(z => z.id === x.id);
      await anotarError(env, 'Compra frenada', x.error === 'sin_stock' ? `Quisieron comprar «${p ? String(p.nombre).trim() : x.id}» y no alcanzaba el stock` : x.error === 'cupon' ? 'Un cupón ya no tenía usos o no servía para esa compra' : 'Un cliente tenía el precio viejo y tuvo que confirmar de nuevo', x.error === 'sin_stock' ? 'Quedaban ' + x.disponible : x.detalle, x.id);
    })().catch(() => {}));
    return J(req, env, x);
  }
  /* Errores de la página que ve el cliente: pocos por visita y sin datos personales */
  if (M === 'POST' && r === '/error') {
    if (await limite(env, 'err:' + ipDe(req), 10, H)) {
      const b = await req.json().catch(() => ({})), c = await env.DB.prepare("SELECT COUNT(*) AS c FROM errores WHERE origen = 'Página'").first();
      if (b && b.msg && c.c < 100) await anotarError(env, 'Página', String(b.msg), [b.donde, b.nav].filter(Boolean).map(z => String(z).slice(0, 160)).join(' · '));
    }
    return J(req, env, { ok: true });
  }
  if (M === 'POST' && r === '/crear') {
    if (!(await limite(env, 'mp:' + ipDe(req), 60, H))) return J(req, env, { ok: false, error: 'Demasiados intentos. Esperá un rato.' });
    return J(req, env, await crearPreferencia(req, env));
  }
  if (M === 'GET' && r === '/estado') {
    const x = await procesarPago(env, url.searchParams.get('id'), ctx).catch(e => (console.log('ESTADO error', e.message), null));
    return J(req, env, x ? { ok: true, ...x } : { ok: false });
  }
  if (M === 'POST' && r === '/arrepentimiento') return J(req, env, await arrepentimiento(req, env));

  /* ── ADMIN ── */
  if (r.startsWith('/admin/')) {
    const a = await esAdmin(req, env);
    if (a === 'bloqueado') { ctx.waitUntil(anotarError(env, 'Seguridad', 'Bloqueamos a alguien por poner mal la contraseña del panel 8 veces', 'IP ' + ipDe(req))); return J(req, env, { ok: false, error: 'Demasiadas contraseñas incorrectas. Esperá 15 minutos.' }, 429); }
    if (!a) return J(req, env, { ok: false, error: 'Contraseña incorrecta' }, 401);
    if (r === '/admin/login') {   // trae todo lo que el panel necesita para abrir, en un solo viaje
      const b = await req.json().catch(() => ({}));
      if (!b.sid) return J(req, env, { ok: true, media: !!env.MEDIA });
      const [config, lock, costos, B] = await Promise.all([leerConfig(env), candado(env, req, { sid: b.sid, disp: b.disp, accion: 'tomar' }), leerCostos(env), leerPrivado(env, 'borrador')]);
      return J(req, env, { ok: true, media: !!env.MEDIA, todo: { config, lock, costos, borrador: B && B.cfg ? B : null } });
    }
    if (r === '/admin/top') { await calcTop(env); return J(req, env, { ok: true, top: await leerPrivado(env, 'top') }); }
    if (r === '/admin/version') return J(req, env, { ok: true, ...verDe(await env.DB.prepare(VERSION).first()) });
    if (r === '/admin/pedidos') {
      await barrer(env);
      const cerrados = url.searchParams.get('vista') === 'cerrados';
      const { results } = cerrados
        ? await env.DB.prepare(`SELECT * FROM pedidos WHERE estado IN ('entregado','cancelado','vencido') ORDER BY n DESC LIMIT 1000`).all()
        : await env.DB.prepare(`SELECT * FROM pedidos WHERE estado NOT IN ('entregado','cancelado','vencido') ORDER BY CASE estado WHEN 'revisar' THEN 0 WHEN 'pendiente' THEN 1 WHEN 'confirmado' THEN 2 WHEN 'armado' THEN 3 WHEN 'listo' THEN 4 ELSE 9 END, n DESC LIMIT 500`).all();
      return J(req, env, { ok: true, pedidos: results.map(parse) });
    }
    if (r === '/admin/pedido' && M === 'POST') return J(req, env, await accionAdmin(req, env));
    if (r === '/admin/dashboard') return J(req, env, await dashboard(env));
    if (r === '/admin/mail-muestra' && M === 'POST') { const b = await req.json().catch(() => ({})); return J(req, env, await muestraMail(env, String(b.tipo || ''), !!b.enviar)); }
    if (r === '/admin/cambios') return J(req, env, await historial(env, url.searchParams));
    if (r === '/admin/errores' && M === 'GET') {
      const c = (await env.DB.prepare('SELECT COUNT(*) AS c FROM errores WHERE visto = 0').first()).c;
      return J(req, env, url.searchParams.get('n') ? { ok: true, nuevos: c } : { ok: true, nuevos: c, items: (await env.DB.prepare('SELECT * FROM errores ORDER BY visto, t DESC LIMIT 200').all()).results });
    }
    if (r === '/admin/errores' && M === 'POST') {
      const b = await req.json().catch(() => ({}));
      if (b.todos) await env.DB.prepare('UPDATE errores SET visto = 1').run(); else if (b.k) await env.DB.prepare('UPDATE errores SET visto = ? WHERE k = ?').bind(b.visto === false ? 0 : 1, String(b.k)).run();
      return J(req, env, { ok: true });
    }
    if (r === '/admin/movs') {
      const { results } = await env.DB.prepare('SELECT * FROM movs ORDER BY id DESC LIMIT 500').all();
      return J(req, env, { ok: true, items: results });
    }
    if (r === '/admin/mails') {
      const { results } = await env.DB.prepare('SELECT * FROM mails ORDER BY id DESC LIMIT 300').all();
      return J(req, env, { ok: true, items: results });
    }
    if (r === '/admin/gastos' && M === 'GET') {
      const mes = /^\d{4}-\d{2}$/.test(url.searchParams.get('mes') || '') ? url.searchParams.get('mes') : mesAR(Date.now());
      const { results } = await env.DB.prepare('SELECT * FROM gastos WHERE fecha LIKE ? ORDER BY fecha DESC, id DESC').bind(mes + '%').all();
      return J(req, env, { ok: true, mes, items: results, total: results.reduce((a, g) => a + g.monto, 0) });
    }
    if (r === '/admin/gastos' && M === 'POST') {
      const b = await req.json().catch(() => ({}));
      const monto = Number(b.monto), fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') ? b.fecha : diaAR(Date.now());
      if (!(monto > 0)) return J(req, env, { ok: false, error: 'Poné un monto mayor a 0' });
      await env.DB.prepare('INSERT INTO gastos (fecha, categoria, detalle, monto, creado) VALUES (?, ?, ?, ?, ?)').bind(fecha, String(b.categoria || 'Otros').slice(0, 40), String(b.detalle || '').slice(0, 200), monto, Date.now()).run();
      await anotarCambios(env, [{ g: 'gasto', ref: 'tab:gastos', nombre: 'Gasto: ' + (b.detalle || b.categoria || 'Otros'), campo: 'Gasto anotado', desp: plata(monto) }], await quien(env));
      return J(req, env, { ok: true });
    }
    if (r === '/admin/gasto-borrar' && M === 'POST') {
      const b = await req.json().catch(() => ({}));
      const gv = await env.DB.prepare('DELETE FROM gastos WHERE id = ? RETURNING fecha, detalle, categoria, monto').bind(Number(b.id)).first();
      if (gv) await anotarCambios(env, [{ g: 'gasto', ref: 'tab:gastos', nombre: 'Gasto: ' + (gv.detalle || gv.categoria), campo: 'Gasto borrado', antes: plata(gv.monto), ruta: ['g'], crudo: gv }], await quien(env));
      return J(req, env, { ok: true });
    }
    if (r === '/admin/push' && M === 'GET') return J(req, env, { ok: true, push: (await leerPrivado(env, 'push')) || null });
    if (r === '/admin/push' && M === 'POST') {
      const b = await req.json().catch(() => ({})), ant = (await leerPrivado(env, 'push')) || {};
      const topic = b.nuevo || !ant.topic ? 'checkpoint-' + crypto.randomUUID().replace(/-/g, '').slice(0, 20) : ant.topic;
      const ev = b.eventos || ant.eventos || { pedido: true, pago: true, revisar: true, arrepentimiento: true };
      const v = { topic, on: b.on !== undefined ? !!b.on : ant.on !== false, eventos: ev };
      await guardarPrivado(env, 'push', v);
      return J(req, env, { ok: true, push: v });
    }
    if (r === '/admin/push-prueba' && M === 'POST') {
      const x = await avisarCelu(env, 'prueba', '✅ Kiosco Checkpoint', 'Las notificaciones funcionan. Acá te van a llegar los pedidos y pagos.', 3);
      return J(req, env, x.ok ? { ok: true } : { ok: false, error: x.error === 'apagado' ? 'Las notificaciones están apagadas' : 'ntfy no respondió' });
    }
    if (r === '/admin/mp-prueba' && M === 'POST') {
      if (!env.MP_ACCESS_TOKEN) return J(req, env, { ok: false, error: 'Falta MP_ACCESS_TOKEN' });
      const rr = await fetch('https://api.mercadopago.com/checkout/preferences', { method: 'POST', headers: { Authorization: 'Bearer ' + env.MP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ id: 'prueba', title: 'Prueba de conexión — no pagar', quantity: 1, unit_price: 100, currency_id: 'ARS' }], back_urls: { success: 'https://kioscocheckpoint.com.ar/' }, binary_mode: true, expires: true, expiration_date_to: isoAR(Date.now() + 10 * 60e3) }) });
      const jj = await rr.json().catch(() => ({}));
      const prod = String(env.MP_ACCESS_TOKEN).startsWith('APP_USR-');
      if (rr.ok && jj.init_point) return J(req, env, { ok: true, produccion: prod, cuenta: jj.collector_id || null });
      console.log('MP PRUEBA ERROR', rr.status, JSON.stringify(jj));
      /* Diagnóstico: ¿el token sirve para leer la cuenta? Así se distingue token malo de cuenta restringida */
      const tk = String(env.MP_ACCESS_TOKEN).trim(), diag = { tipo: tk.startsWith('APP_USR-') ? 'producción' : tk.startsWith('TEST-') ? 'prueba' : 'desconocido', espacios: tk !== String(env.MP_ACCESS_TOKEN) };
      try {
        const ur = await fetch('https://api.mercadopago.com/users/me', { headers: { Authorization: 'Bearer ' + tk } }), u = await ur.json().catch(() => ({}));
        diag.usuario_status = ur.status;
        if (ur.ok) Object.assign(diag, { id: u.id, nick: u.nickname, pais: u.site_id, estado: u.status && (u.status.site_status || u.status.user_type), puede_vender: u.status && u.status.sell && u.status.sell.allow, motivos: u.status && u.status.sell && (u.status.sell.codes || []).join(', '), prueba: (u.tags || []).includes('test_user') });
        else diag.usuario_error = mpMotivo(ur.status, u);
      } catch (e) { diag.usuario_error = String(e); }
      return J(req, env, { ok: false, produccion: prod, error: mpMotivo(rr.status, jj), diag });
    }
    if (r === '/admin/arrepentimientos') {
      const { results } = await env.DB.prepare('SELECT a.*, p.creado AS pedido_creado, p.entregado_en, p.total FROM arrepentimientos a LEFT JOIN pedidos p ON p.n = a.n ORDER BY a.id DESC LIMIT 200').all();
      return J(req, env, { ok: true, items: results });
    }
    if (r === '/admin/arrepentimiento' && M === 'POST') {
      const b = await req.json().catch(() => ({}));
      await env.DB.prepare("UPDATE arrepentimientos SET estado = 'resuelto', nota = ? WHERE id = ?").bind(String(b.nota || ''), Number(b.id)).run();
      const av = await env.DB.prepare('SELECT codigo, numero, nombre FROM arrepentimientos WHERE id = ?').bind(Number(b.id)).first();
      if (av) await anotarCambios(env, [{ g: 'pedido', ref: av.numero, nombre: av.nombre, campo: 'Arrepentimiento ' + av.codigo, antes: 'nuevo', desp: 'resuelto' }], await quien(env));
      return J(req, env, { ok: true });
    }
    if (r === '/admin/stock' && M === 'GET') {
      const { results } = await env.DB.prepare('SELECT id, qty FROM stock WHERE qty IS NOT NULL').all();
      const s = {}; results.forEach(x => { s[x.id] = x.qty; });
      return J(req, env, { ok: true, stock: s });
    }
    if (r === '/admin/stock' && M === 'POST') {
      if (!(await tengoCandado(env, req))) return J(req, env, OCUPADO);
      const b = await req.json().catch(() => ({})), conflictos = [], its = (b.items || []).filter(i => i && i.id);
      const S = {}; (await env.DB.prepare('SELECT id, qty FROM stock').all()).results.forEach(x => { S[x.id] = x.qty; });
      const L = [], quien = [];
      for (const it of its) {
        const id = String(it.id), antes = id in S && S[id] !== null ? S[id] : null;
        /* Si el panel dice qué valor vio y el stock cambió mientras tanto (otra pestaña o una venta), no se pisa */
        if ('visto' in it && (it.visto === null ? null : Number(it.visto)) !== antes) { conflictos.push({ id, ahora: antes }); continue; }
        const q = it.qty === null || it.qty === '' || it.qty === undefined ? null : Math.max(0, Math.floor(Number(it.qty)));
        if (q !== null && !Number.isFinite(q)) return J(req, env, { ok: false, error: 'Stock inválido' });
        if (q === antes) continue;
        quien.push({ id, q, antes });
        /* Escribe solo si sigue valiendo lo que se leyó: una venta en ese instante no se pierde */
        L.push(antes === null ? env.DB.prepare('INSERT INTO stock (id, qty) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET qty = excluded.qty WHERE stock.qty IS NULL').bind(id, q)
          : q === null ? env.DB.prepare('DELETE FROM stock WHERE id = ? AND qty = ?').bind(id, antes) : env.DB.prepare('UPDATE stock SET qty = ? WHERE id = ? AND qty = ?').bind(q, id, antes));
      }
      if (L.length) {
        const r = await env.DB.batch(L), H2 = [];
        for (const [k, x] of quien.entries()) {
          if (!r[k].meta.changes) { const f = await env.DB.prepare('SELECT qty FROM stock WHERE id = ?').bind(x.id).first(); conflictos.push({ id: x.id, ahora: f ? f.qty : null }); continue; }
          H2.push(env.DB.prepare('INSERT INTO movs (t, prod, delta, queda, motivo, ref) VALUES (?, ?, ?, ?, ?, NULL)').bind(Date.now(), x.id, x.q === null ? 0 : x.antes === null ? x.q : x.q - x.antes, x.q, x.q === null ? 'Se borró la cantidad' : x.antes === null ? 'Carga inicial' : 'Carga manual'));
        }
        if (H2.length) await env.DB.batch(H2);
      }
      if (quien.some(x => x.q === null || x.q > 0)) ctx.waitUntil(avisarHay(env));
      return J(req, env, { ok: true, conflictos });
    }
    if (r === '/admin/avisos' && M === 'GET') return J(req, env, { ok: true, avisos: (await env.DB.prepare('SELECT id, prod, email, creado, enviado, intentos FROM avisos ORDER BY id DESC LIMIT 1000').all()).results });
    if (r === '/admin/avisos' && M === 'POST') { const b = await req.json().catch(() => ({})); await env.DB.prepare('DELETE FROM avisos WHERE id = ?').bind(Number(b.borrar) || 0).run(); return J(req, env, { ok: true }); }
    if (r === '/admin/cupones' && M === 'GET') return J(req, env, { ok: true, cupones: await listaCupones(env) });
    if (r === '/admin/cupones' && M === 'POST') { if (!(await tengoCandado(env, req))) return J(req, env, OCUPADO); const cb = await req.json().catch(() => ({})), ck = COD(cb.codigo), cv = (await leerCupones(env))[ck], x = await guardarCupon(env, cb);
      if (x.ok) { const tx = c => c ? (c.tipo === 'fijo' ? plata(c.valor) : c.valor + '%') + (c.min ? ' · desde ' + plata(c.min) : '') + (c.max ? ' · ' + c.max + ' usos' : '') + (c.vence ? ' · vence ' + c.vence : '') + (c.on === false ? ' · en pausa' : '') : '', cn = (await leerCupones(env))[ck]; await anotarCambios(env, [{ g: 'cupon', ref: 'tab:cupones', nombre: 'Cupón ' + ck, campo: cb.borrar ? 'Cupón borrado' : cv ? 'Cupón cambiado' : 'Cupón creado', antes: tx(cv), desp: tx(cn), ...(cv ? { ruta: ['cu', ck], crudo: cv } : {}) }], await quien(env)); }
      return J(req, env, x.ok ? { ok: true, cupones: await listaCupones(env) } : x); }
    if (r === '/admin/costos' && M === 'GET') return J(req, env, { ok: true, ...(await leerCostos(env)) });
    if (r === '/admin/costos' && M === 'POST') { if (!(await tengoCandado(env, req))) return J(req, env, OCUPADO); const cb = await req.json().catch(() => ({})), a0 = await leerCostos(env), x = await guardarCosto(env, cb);
      if (x.ok) {
        const pl = v => v === undefined || v === null ? '' : plata(v), id = cb.id && String(cb.id), dis = await quien(env);
        if (id && a0.costos[id] !== x.costos[id]) await anotarSeguido(env, { g: 'costo', ref: id, nombre: (((await leerConfig(env)) || { productos: [] }).productos.find(p => p.id === id) || {}).nombre || 'Producto', campo: 'Costo', antes: pl(a0.costos[id]), desp: pl(x.costos[id]), ruta: ['k', id], crudo: a0.costos[id] }, dis);
        if (cb.mp !== undefined && a0.mp !== x.mp) await anotarSeguido(env, { g: 'costo', ref: 'tab:precios', nombre: 'Costos', campo: 'Comisión de Mercado Pago', antes: a0.mp + '%', desp: x.mp + '%', ruta: ['km'], crudo: a0.mp }, dis);
      }
      return J(req, env, x); }
    if (r === '/admin/lock' && M === 'POST') return J(req, env, await candado(env, req, await req.json().catch(() => ({}))));
    if (r === '/admin/borrador' && M === 'GET') { const B = await leerPrivado(env, 'borrador'); return J(req, env, { ok: true, borrador: B && B.cfg ? B : null }); }
    if (r === '/admin/borrador' && M === 'POST') {
      if (!(await tengoCandado(env, req))) return J(req, env, OCUPADO);
      const txt = await req.text();
      if (txt.length > 1900000) return J(req, env, { ok: false, error: 'El borrador pesa demasiado' });
      let b; try { b = JSON.parse(txt); } catch (e) { return J(req, env, { ok: false, error: 'JSON inválido' }); }
      if (b.borrar) { await env.DB.prepare("DELETE FROM config WHERE k = 'borrador'").run(); return J(req, env, { ok: true }); }
      if (!b.cfg || !Array.isArray(b.cfg.productos)) return J(req, env, { ok: false, error: 'Borrador inválido' });
      const t = Date.now(); await guardarPrivado(env, 'borrador', { cfg: b.cfg, base: b.base || 0, t, disp: String(b.disp || '').slice(0, 80) });
      return J(req, env, { ok: true, t });
    }
    if (r === '/admin/config' && M === 'POST') {
      if (!(await tengoCandado(env, req))) return J(req, env, OCUPADO);
      const txt = await req.text();
      if (txt.length > 1900000) return J(req, env, { ok: false, error: 'La configuración pesa demasiado. Subí las fotos con el Worker conectado a R2 (no como archivo dentro de la página).' });
      let b; try { b = JSON.parse(txt); } catch (e) { return J(req, env, { ok: false, error: 'JSON inválido' }); }
      if (!b.config || !Array.isArray(b.config.productos)) return J(req, env, { ok: false, error: 'Configuración inválida' });
      /* Nunca se pisa lo publicado: el panel manda la versión sobre la que editó (base).
         Si mientras tanto otro panel publicó, se rechaza y el panel avisa. */
      const fila = await env.DB.prepare(VERSION).first(), act = verDe(fila), actual = act.v;
      const base = b.base === undefined || b.base === null ? null : Number(b.base) || 0;
      if (fila && base !== null && base !== actual) return J(req, env, { ok: false, error: 'conflicto', v: actual, t: fila.t });
      const nv = Math.max(Date.now(), actual + 1), num = act.nv + 1; b.config.v = nv; b.config.nv = num;   // v = fecha · nv = número de versión
      const previa = fila ? await leerConfig(env) : null;
      const res = await env.DB.batch([
        fila ? env.DB.prepare("UPDATE config SET v = ?, t = ? WHERE k = 'tienda' AND COALESCE(json_extract(v, '$.v'), 0) = ?").bind(JSON.stringify(b.config), Date.now(), actual)
          : env.DB.prepare("INSERT INTO config (k, v, t) VALUES ('tienda', ?, ?) ON CONFLICT(k) DO NOTHING").bind(JSON.stringify(b.config), Date.now()),
        env.DB.prepare("DELETE FROM config WHERE k = 'borrador' AND EXISTS (SELECT 1 FROM config WHERE k = 'tienda' AND json_extract(v, '$.v') = ?)").bind(nv)]);   // lo publicado ya no es borrador
      if (res[0].meta.changes !== 1) { const f2 = await env.DB.prepare(VERSION).first(); return J(req, env, { ok: false, error: 'conflicto', v: verDe(f2).v, t: f2 && f2.t }); }
      ctx.waitUntil(avisarHay(env));
      ctx.waitUntil((async () => {
        const dis = await quien(env); if (!previa) return anotarCambios(env, [{ g: 'tienda', nombre: 'Tienda', campo: 'Primera publicación' }], dis, num);
        const L = difConfig(previa, b.config), M2 = L.slice(0, 150); if (L.length > 150) M2.push({ g: 'tienda', nombre: 'Tienda', campo: 'y ' + (L.length - 150) + ' cambios más en la misma publicación' });
        await anotarCambios(env, M2, dis, num);
      })().catch(e => console.log('CAMBIOS error', e.message)));
      return J(req, env, { ok: true, v: nv, nv: num });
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
      const gas = (await env.DB.prepare('SELECT * FROM gastos ORDER BY fecha').all()).results;
      const mv = (await env.DB.prepare('SELECT * FROM movs ORDER BY id').all()).results;
      return J(req, env, { ok: true, generado: new Date().toISOString(), pedidos: ped, arrepentimientos: arr, stock: stk, gastos: gas, avisos: (await env.DB.prepare('SELECT * FROM avisos ORDER BY id').all()).results, movimientos: mv, cambios: (await env.DB.prepare('SELECT * FROM cambios ORDER BY id').all()).results, problemas: (await env.DB.prepare('SELECT * FROM errores ORDER BY t').all()).results, costos: await leerCostos(env), cupones: await leerCupones(env), config: await leerConfig(env) });
    }
  }
  return J(req, env, { ok: false, error: 'Ruta desconocida' }, 404);
}

export default {
  async fetch(req, env, ctx) {
    try { return await rutas(req, env, ctx); }
    catch (e) { console.log('ERROR', e.stack || e.message); ctx.waitUntil(anotarError(env, 'Servidor', e.message, new URL(req.url).pathname)); return J(req, env, { ok: false, error: 'Error interno. Probá de nuevo en un rato.' }, 500); }
  },
  async scheduled(ev, env, ctx) { if (env.DB) { await prep(env); ctx.waitUntil(barrer(env).then(() => Promise.all([limpiar(env), calcTop(env), avisarHay(env)])).catch(e => anotarError(env, 'Servidor', 'Tarea automática: ' + e.message))); } }
};
