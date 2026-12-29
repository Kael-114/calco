'use strict';
const $ = id => document.getElementById(id);
const icono = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const LADO_MAX = 1600; // px: sobra para la pantalla y evita agotar la memoria con fotos de 200 MP

/* ---------- Guardado (IndexedDB) ----------
   Dos almacenes: el ajuste cambia a cada rato y la imagen nunca, así no se reescribe la imagen. */
const bd = {
  abrir() {
    return this.p ??= new Promise((ok, mal) => {
      const r = indexedDB.open('calco', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('dibujos', { keyPath: 'id' }); r.result.createObjectStore('imagenes', { keyPath: 'id' }); };
      r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
    });
  },
  async tx(modo, fn) {
    const t = (await this.abrir()).transaction(['dibujos', 'imagenes'], modo);
    const pedido = fn(t.objectStore('dibujos'), t.objectStore('imagenes'));
    return new Promise((ok, mal) => { t.oncomplete = () => ok(pedido?.result); t.onerror = t.onabort = () => mal(t.error); });
  },
};

/* ---------- Dibujo actual ----------
   x, y y ancho se guardan como fracción de la altura del video en pantalla. Así el calce con el
   papel se mantiene aunque cambie el tamaño de la ventana (barra de Chrome, pantalla completa). */
let act = null;       // { id, nombre, fecha, x, y, w, r, fh, fv, op, bloq }
let bloqueado = false, herr = 'opacidad', ruta = '';

let tGuardar;
function guardar(ya) {
  clearTimeout(tGuardar);
  if (!act) return;
  const g = () => bd.tx('readwrite', d => d.put({ ...act })).catch(() => { });
  if (ya) g(); else tGuardar = setTimeout(g, 300);
}

async function leerArchivo(archivo) {
  const url = URL.createObjectURL(archivo);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, LADO_MAX / Math.max(img.naturalWidth, img.naturalHeight)), c = $('capa');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  } finally { URL.revokeObjectURL(url); }
}

async function nuevaImagen(e) {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { await leerArchivo(f); }
  catch { return aviso('No se pudo abrir esa imagen. Prueba con una JPG, PNG o WebP; algunos teléfonos guardan las fotos en HEIC.'); }
  const foto = e.target.id === 'foto';
  act = { id: Date.now().toString(36), nombre: foto ? 'Foto' : f.name.replace(/\.\w+$/, '').slice(0, 40) || 'Imagen', fecha: Date.now(), x: null, y: 0, w: 0, r: 0, fh: false, fv: false, op: 50, bloq: false };
  location.hash = 'calcar';
  const mio = act;
  try {
    const blob = await new Promise(ok => $('capa').toBlob(ok, 'image/webp', .92));
    // Por ahora se guarda un solo dibujo: el último.
    await bd.tx('readwrite', (d, i) => { d.clear(); i.clear(); d.put({ ...mio }); i.put({ id: mio.id, blob }); });
    guardar(); navigator.storage?.persist?.();
  } catch { aviso('No se pudo guardar la imagen. Puedes calcarla igual, pero no quedará para después.'); }
}
$('elegir').onchange = $('foto').onchange = nuevaImagen;

async function recuperar() {
  try {
    const todos = await bd.tx('readonly', d => d.getAll()), u = todos.sort((a, b) => b.fecha - a.fecha)[0];
    if (!u) return;
    const i = await bd.tx('readonly', (_, im) => im.get(u.id));
    if (!i) return;
    await leerArchivo(i.blob); act = u;
  } catch { }
}

/* ---------- Posición de la imagen ---------- */
const visor = $('visor'), capa = $('capa'), video = $('video');
function unidad() { // altura en px que ocupa el video completo en pantalla (object-fit: cover)
  const W = visor.clientWidth, H = visor.clientHeight, v = video.videoWidth ? video.videoHeight / video.videoWidth : 16 / 9;
  return Math.max(H, W * v);
}
function centrar() {
  const U = unidad(), W = visor.clientWidth, H = visor.clientHeight, arr = 76, aba = $('panel').offsetHeight || 210;
  const px = Math.min(W * .88, (H - arr - aba) * .92 * capa.width / capa.height);
  Object.assign(act, { x: 0, y: (arr - aba) / 2 / U, w: px / U, r: 0 });
}
function ubicar() {
  if (!act || !visor.clientWidth) return;
  if (act.x === null) centrar();
  const U = unidad();
  capa.style.width = act.w * U + 'px';
  capa.style.opacity = act.op / 100;
  capa.style.transform = `translate(-50%,-50%) translate(${act.x * U}px,${act.y * U}px) rotate(${act.r}deg) scale(${act.fh ? -1 : 1},${act.fv ? -1 : 1})`;
}
new ResizeObserver(ubicar).observe(visor);
video.addEventListener('resize', ubicar);

/* Gestos: un dedo mueve; dos escalan y giran alrededor de su punto medio. */
const dedos = new Map();
const par = () => { const [a, b] = [...dedos.values()]; return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(b.x - a.x, b.y - a.y), g: Math.atan2(b.y - a.y, b.x - a.x) } : { x: a.x, y: a.y, d: 0, g: 0 }; };
visor.addEventListener('pointerdown', e => {
  if (bloqueado || dedos.size > 1) return;
  dedos.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { visor.setPointerCapture(e.pointerId); } catch { }
});
visor.addEventListener('pointermove', e => {
  if (bloqueado || !dedos.has(e.pointerId)) return;
  const a = par(); dedos.set(e.pointerId, { x: e.clientX, y: e.clientY }); transformar(a, par());
});
for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) visor.addEventListener(t, e => { if (dedos.delete(e.pointerId)) guardar(); });
visor.addEventListener('wheel', e => { // para probar en el computador
  e.preventDefault(); if (bloqueado) return;
  const v = (e.deltaY || e.deltaX) / 1000, p = { x: e.clientX, y: e.clientY };
  transformar({ ...p, d: 1, g: 0 }, { ...p, d: e.shiftKey ? 1 : Math.exp(-v), g: e.shiftKey ? v : 0 }); guardar();
}, { passive: false });

const entre = (v, a, b) => Math.min(b, Math.max(a, v));
function transformar(a, b) {
  const caja = visor.getBoundingClientRect(), U = unidad(), ox = caja.left + caja.width / 2, oy = caja.top + caja.height / 2;
  const w = entre(act.w * (a.d ? b.d / a.d : 1), .04, 6), k = w / act.w, g = b.g - a.g;
  const dx = act.x * U + ox - a.x, dy = act.y * U + oy - a.y;
  // El centro no sale de la pantalla, para no perder la imagen.
  act.x = entre(b.x - ox + k * (dx * Math.cos(g) - dy * Math.sin(g)), -caja.width / 2, caja.width / 2) / U;
  act.y = entre(b.y - oy + k * (dx * Math.sin(g) + dy * Math.cos(g)), -caja.height / 2, caja.height / 2) / U;
  act.w = w; act.r += g * 180 / Math.PI; ubicar();
}

/* ---------- Controles ---------- */
const op = (a, t, on, ic) => `<button class="op col" data-a="${a}" ${on === null ? '' : `aria-pressed="${on}"`}>${icono(ic)}${t}</button>`;
function subpanel() {
  $('sub').innerHTML = herr === 'opacidad'
    ? `<label class="desl" style="--v:${act.op}%"><span><b>Opacidad</b><output>${act.op} %</output></span><span class="enc" aria-hidden="true"><b>Opacidad</b><output>${act.op} %</output></span><input type="range" min="0" max="100" value="${act.op}" aria-label="Opacidad"></label>`
    : `<div class="ops">${op('fh', 'Horizontal', act.fh, 'voltear')}${op('fv', 'Vertical', act.fv, 'voltearv')}${op('girar', 'Girar 90°', null, 'girar')}${op('centrar', 'Centrar', null, 'centrar')}</div>`;
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === herr));
}
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { herr = b.dataset.t; subpanel(); } });
$('sub').addEventListener('input', e => {
  const l = e.target.parentElement; act.op = +e.target.value;
  l.style.setProperty('--v', act.op + '%'); l.querySelectorAll('output').forEach(o => o.textContent = act.op + ' %');
  ubicar(); guardar();
});
$('sub').addEventListener('click', e => {
  const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
  // Voltear es respecto de la pantalla: con la imagen girada, el giro también se refleja.
  if (a === 'fh' || a === 'fv') { act[a] = !act[a]; act.r = -act.r; }
  if (a === 'girar') act.r = (act.r + 90) % 360;
  if (a === 'centrar') centrar();
  ubicar(); guardar(); subpanel(); $('sub').querySelector(`[data-a=${a}]`).focus({ preventScroll: true });
});

/* ---------- Bloqueo y ocultar ---------- */
function vista(modo) { // 'normal' | 'oculto' | 'bloqueado'
  bloqueado = modo === 'bloqueado'; dedos.clear();
  $('escudo').hidden = !bloqueado; // capa invisible que recibe los toques en lugar de la imagen
  $('arriba').hidden = $('panel').hidden = modo !== 'normal';
  $('mostrar').hidden = modo !== 'oculto'; $('soltar').hidden = !bloqueado;
}
$('bloquear').onclick = () => {
  vista('bloqueado'); act.bloq = true; guardar(true); $('soltar').focus({ preventScroll: true });
  history.pushState(null, '', '#calcar'); // un «atrás» accidental gasta esta entrada y no sale de Calcar
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => { });
};
$('ocultar').onclick = () => { vista('oculto'); $('mostrar').focus({ preventScroll: true }); };
$('mostrar').onclick = () => vista('normal');
let espera;
const suelta = () => { clearTimeout(espera); espera = 0; $('soltar').classList.remove('pres'); };
const presiona = () => {
  if (espera) return;
  $('soltar').classList.add('pres');
  espera = setTimeout(() => { suelta(); vista('normal'); act.bloq = false; guardar(true); $('bloquear').focus({ preventScroll: true }); }, 900);
};
$('soltar').addEventListener('pointerdown', presiona);
for (const t of ['pointerup', 'pointerleave', 'pointercancel', 'blur', 'keyup']) $('soltar').addEventListener(t, suelta);
$('soltar').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); presiona(); } });
// Sin esto, tras un arrastre brusco Chrome cree que la página sigue deslizándose y se come el toque siguiente.
// En el botón de desbloqueo evita además que, al soltar el dedo, se pulse «Bloquear», que aparece debajo.
for (const z of [visor, $('escudo'), $('soltar')]) z.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
$('p-calcar').addEventListener('contextmenu', e => e.preventDefault());

/* ---------- Cámara ---------- */
let flujo = null, pedido = 0;
function apagarCamara() {
  pedido++; flujo?.getTracks().forEach(t => t.stop()); flujo = null; video.srcObject = null;
}
async function encenderCamara() {
  apagarCamara(); const mio = pedido;
  $('espera').hidden = false;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', isSecureContext ? 'NotFoundError' : 'SecurityError');
    const f = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (mio !== pedido) return f.getTracks().forEach(t => t.stop()); // se salió de Calcar mientras abría
    flujo = f; video.srcObject = f;
    const pista = f.getVideoTracks()[0];
    // Si otra app toma la cámara o el sistema la corta, se vuelve a pedir.
    pista.onended = () => { if (mio === pedido && !document.hidden) encenderCamara(); };
    if (pista.getCapabilities?.().focusMode?.includes('continuous')) pista.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => { });
    await video.play().catch(() => { });
    if (mio === pedido) { $('espera').hidden = true; ubicar(); }
  } catch (err) {
    if (mio === pedido) { fallo = err.name; location.replace('#permiso'); }
  }
}

let fallo = 'NotAllowedError';
const FALLOS = {
  NotAllowedError: ['Calco no puede usar la cámara', 'El permiso está desactivado. Sin la cámara no se ve la hoja mientras dibujas. El video se queda en tu teléfono: no se graba ni se envía.'],
  NotFoundError: ['No se encontró una cámara', 'Este dispositivo no tiene una cámara disponible para el navegador.'],
  SecurityError: ['Falta una conexión segura', 'El navegador solo permite usar la cámara en direcciones que empiezan con https. Revisa la dirección con la que abriste Calco.'],
  otro: ['La cámara no respondió', 'Puede que otra app la esté usando. Cierra las demás apps que usan la cámara y vuelve a intentar.'],
};
function pantallaPermiso() {
  const [t, x] = FALLOS[fallo] || FALLOS.otro;
  $('t-permiso').textContent = t; $('x-permiso').textContent = x; $('como').hidden = fallo !== 'NotAllowedError';
}
const elegirSO = so => document.querySelectorAll('[data-so]').forEach(b => { b.setAttribute('aria-pressed', b.dataset.so === so); $('so-' + b.dataset.so).hidden = b.dataset.so !== so; });
document.querySelectorAll('[data-so]').forEach(b => b.onclick = () => elegirSO(b.dataset.so));
elegirSO(/iPhone|iPad/.test(navigator.userAgent) ? 'iphone' : 'android');
$('reintentar').onclick = () => location.replace(act ? '#calcar' : '#inicio');
navigator.permissions?.query({ name: 'camera' }).then(p => p.onchange = () => { if (p.state === 'granted' && ruta === 'permiso' && act) location.replace('#calcar'); }).catch(() => { });

/* ---------- Pantalla encendida ---------- */
let luzPantalla = null, avisoLuz = false;
async function mantenerPantalla() {
  if (luzPantalla && !luzPantalla.released) return;
  try { luzPantalla = await navigator.wakeLock.request('screen'); if (ruta !== 'calcar') soltarPantalla(); }
  catch { if (!avisoLuz && !document.hidden && ruta === 'calcar') { avisoLuz = true; aviso('El teléfono no dejó mantener la pantalla encendida. Desactiva el ahorro de batería o sube el tiempo de espera.'); } }
}
function soltarPantalla() { luzPantalla?.release(); luzPantalla = null; }

/* Al minimizar se libera la cámara y se guarda; al volver se recupera todo. */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { suelta(); dedos.clear(); if (ruta === 'calcar') { guardar(true); apagarCamara(); } }
  else if (ruta === 'calcar') { encenderCamara(); mantenerPantalla(); }
});
addEventListener('pagehide', () => { if (ruta === 'calcar') guardar(true); });

/* ---------- Inicio ---------- */
function inicio() {
  if (!act) {
    $('lista').innerHTML = `<div class="vacio"><svg viewBox="0 0 350 200" stroke="none" aria-hidden="true"><rect x="70" y="14" width="150" height="176" fill="#f6f5f1" transform="rotate(-5 145 100)"/><g fill="none" stroke-width="5"><path d="M98 128c14-50 50-74 74-52 22 20-4 60-34 46-22-10-6-46 22-46" stroke="#9bd7f0"/><path d="M98 128c14-50 50-74 74-52 14 13 9 34-4 43" stroke="#3a3d40"/></g><path d="m168 119 7-14 84-72 14 16-84 72Z" fill="#2f6f8f"/><path d="m168 119 7-14 14 16Z" fill="#e2bd8c"/></svg><h2>Elige tu primera imagen</h2><p>La verás sobre la hoja, a través de la cámara, para repasarla con el lápiz. Tu dibujo quedará guardado aquí para retomarlo.</p></div>`;
    return;
  }
  $('lista').innerHTML = '<a class="retomar" href="#calcar"><canvas></canvas><span class="pie"><span><b></b><span class="meta"></span></span><span class="ir">Retomar</span></span></a>';
  const c = $('lista').querySelector('canvas'), k = Math.min(1, 900 / Math.max(capa.width, capa.height));
  c.width = capa.width * k; c.height = capa.height * k; c.getContext('2d').drawImage(capa, 0, 0, c.width, c.height);
  $('lista').querySelector('b').textContent = act.nombre;
  $('lista').querySelector('.meta').textContent = new Date(act.fecha).toLocaleString('es', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

let tAviso;
function aviso(t) { const a = $('aviso'); a.textContent = t; a.hidden = false; clearTimeout(tAviso); tAviso = setTimeout(() => a.hidden = true, 6000); }

/* ---------- Navegación ---------- */
function ir() {
  let h = location.hash.slice(1) || 'inicio';
  if (bloqueado && ruta === 'calcar' && h !== 'calcar' && h !== 'permiso') { // «atrás» accidental con el bloqueo activo
    history.pushState(null, '', '#calcar'); return aviso('Sigue bloqueado. Mantén presionado el botón de abajo para desbloquear.');
  }
  if (!['inicio', 'calcar', 'permiso', 'ayuda'].includes(h) || (h === 'calcar' && !act)) { h = 'inicio'; history.replaceState(null, '', '#inicio'); }
  if (h === ruta) return;
  const antes = ruta; ruta = h;
  document.querySelectorAll('.pant').forEach(s => s.hidden = s.id !== 'p-' + h);
  if (antes === 'calcar') { guardar(true); apagarCamara(); soltarPantalla(); if (document.fullscreenElement) document.exitFullscreen().catch(() => { }); }
  if (h !== 'permiso') $('aviso').hidden = true;
  if (h === 'inicio') inicio();
  if (h === 'permiso') pantallaPermiso();
  if (h === 'calcar') {
    $('nombre').textContent = act.nombre; herr = 'opacidad'; subpanel();
    // Si el sistema cerró la app en pleno calco, vuelve bloqueada como estaba.
    if (antes !== '' && antes !== 'permiso') act.bloq = false;
    vista(act.bloq ? 'bloqueado' : 'normal');
    ubicar(); encenderCamara(); mantenerPantalla();
  } else vista('normal');
  document.querySelector(`#p-${h} .scroll`)?.scrollTo(0, 0);
}
addEventListener('hashchange', ir);
recuperar().then(ir);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
