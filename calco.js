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
let act = null;
const BASE = { x: null, y: 0, w: 0, r: 0, fh: false, fv: false, op: 50, bloq: false, lineas: false, inten: 50, color: '#111111', bn: false, sinFondo: false, contr: 50, cuadri: 0, cam: null };
let lista = [];              // todos los dibujos, el más reciente primero
const imagenes = new Map();  // id → { id, blob, mini }
const original = document.createElement('canvas');
let bloqueado = false, herr = 'opacidad', ruta = '';

let tGuardar;
function guardar(ya) {
  clearTimeout(tGuardar);
  if (!act) return;
  const g = () => bd.tx('readwrite', d => d.put({ ...act })).catch(() => { });
  if (ya) g(); else tGuardar = setTimeout(g, 300);
}

async function leerImagen(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, LADO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    original.width = Math.max(1, Math.round(img.naturalWidth * k)); original.height = Math.max(1, Math.round(img.naturalHeight * k));
    original.getContext('2d').drawImage(img, 0, 0, original.width, original.height);
  } finally { URL.revokeObjectURL(url); }
}
const aBlob = c => new Promise((ok, mal) => c.toBlob(b => b ? ok(b) : mal(), 'image/webp', .92));

async function nuevaImagen(e) {
  const f = e.target.files[0], foto = e.target.id === 'foto'; e.target.value = '';
  if (!f) return;
  try { await leerImagen(f); }
  catch { return aviso('No se pudo abrir esa imagen. Prueba con una JPG, PNG o WebP; algunos teléfonos guardan las fotos en HEIC.'); }
  const ahora = Date.now();
  // Hereda el lente del último dibujo: el montaje suele ser el mismo.
  const nuevo = act = { ...BASE, id: ahora.toString(36), nombre: foto ? 'Foto' : f.name.replace(/\.\w+$/, '').slice(0, 40) || 'Imagen', fecha: ahora, cam: lista[0]?.cam?.lente ? { lente: lista[0].cam.lente } : null };
  lista.unshift(nuevo); mostrarImagen();
  const mini = document.createElement('canvas'), k = Math.min(1, 480 / Math.min(original.width, original.height));
  mini.width = original.width * k; mini.height = original.height * k; mini.getContext('2d').drawImage(original, 0, 0, mini.width, mini.height);
  const blobs = Promise.all([aBlob(original), aBlob(mini)]);
  location.hash = 'calcar';
  try {
    const [blob, m] = await blobs, im = { id: nuevo.id, blob, mini: m };
    imagenes.set(nuevo.id, im);
    await bd.tx('readwrite', (d, i) => { d.put({ ...nuevo }); i.put(im); });
    navigator.storage?.persist?.();
  } catch { aviso('No se pudo guardar la imagen; quizás falta espacio. Puedes calcarla igual, pero no quedará para después.'); }
}
$('elegir').onchange = $('foto').onchange = nuevaImagen;

async function recuperar() {
  try {
    const d = await bd.tx('readonly', d => d.getAll()), i = await bd.tx('readonly', (_, i) => i.getAll());
    i.forEach(x => imagenes.set(x.id, x));
    lista = d.filter(x => imagenes.has(x.id)).map(x => ({ ...BASE, ...x })).sort((a, b) => b.fecha - a.fecha);
    if (location.hash === '#calcar' && lista[0]) await cargar(lista[0]); // el sistema cerró la app en pleno calco
  } catch { }
}
async function cargar(d) { await leerImagen(imagenes.get(d.id).blob); act = d; mostrarImagen(); }
async function abrir(id) {
  const d = lista.find(x => x.id === id);
  if (d !== act) try { await cargar(d); } catch { return aviso('No se pudo abrir ese dibujo.'); }
  d.fecha = Date.now(); lista = [d, ...lista.filter(x => x !== d)]; guardar();
  location.hash = 'calcar';
}

/* ---------- Filtros ----------
   El cálculo ocurre en filtros.js, en otro hilo. Va uno a la vez: si mueves el control
   mientras calcula, al terminar se hace solo el último valor. */
let obrero = null, ocupado = false, pendiente = false, enObrero = null;
const conFiltro = () => act.lineas || act.bn || act.sinFondo || act.contr !== 50;
function dibujar(fuente) {
  const c = capa.getContext('2d'); c.clearRect(0, 0, capa.width, capa.height); c.drawImage(fuente, 0, 0);
}
function mostrarImagen() { capa.width = original.width; capa.height = original.height; pintar(); }
function pintar() {
  if (!conFiltro()) { pendiente = false; return dibujar(original); }
  if (ocupado) { pendiente = true; return; }
  if (!obrero) {
    obrero = new Worker('filtros.js');
    obrero.onmessage = ({ data }) => {
      ocupado = false;
      if (data.id === act?.id && conFiltro()) dibujar(data.mapa);
      data.mapa.close(); if (pendiente && act) { pendiente = false; pintar(); }
    };
    obrero.onerror = () => { obrero.terminate(); obrero = enObrero = null; ocupado = pendiente = false; dibujar(original); aviso('No se pudo aplicar el filtro. Prueba con una imagen más pequeña.'); };
  }
  const { lineas, inten, color, bn, sinFondo, contr } = act, m = { id: act.id, o: { lineas, inten, color, bn, sinFondo, contr } }, pasa = [];
  if (enObrero !== act.id) {
    const d = original.getContext('2d').getImageData(0, 0, original.width, original.height).data.buffer;
    m.imagen = { ancho: original.width, alto: original.height, datos: d }; pasa.push(d); enObrero = act.id;
  }
  ocupado = true; obrero.postMessage(m, pasa);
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
  cuadricula();
  const U = unidad();
  capa.style.width = act.w * U + 'px';
  capa.style.opacity = act.op / 100;
  capa.style.transform = `translate(-50%,-50%) translate(${act.x * U}px,${act.y * U}px) rotate(${act.r}deg) scale(${act.fh ? -1 : 1},${act.fv ? -1 : 1})`;
}
function cuadricula() { // cuadros iguales, anclados al centro como el resto
  const g = $('cuadri'), n = act.cuadri, p = visor.clientWidth / n; g.hidden = !n;
  if (n) { g.style.backgroundSize = `${p}px ${p}px`; g.style.backgroundPosition = `0 ${visor.clientHeight / 2 % p}px`; }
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
const op = (a, t, on, ic) => `<button class="op ${ic ? 'col' : ''}" data-a="${a}" ${on === null ? '' : `aria-pressed="${on}"`}>${ic ? icono(ic) : ''}${t}</button>`;
const desl = (k, t, v, txt = v + ' %') => `<label class="desl" style="--v:${v}%"><span><b>${t}</b><output>${txt}</output></span><span class="enc" aria-hidden="true"><b>${t}</b><output>${txt}</output></span><input type="range" min="0" max="100" value="${v}" data-k="${k}" aria-label="${t}" aria-valuetext="${txt}"></label>`;
const GUIAS = [['#111111', 'negra'], ['#1277b0', 'azul'], ['#c8322b', 'roja']];
const SUB = {
  opacidad: () => desl('op', 'Opacidad', act.op),
  posicion: () => `<div class="ops">${op('fh', 'Horizontal', act.fh, 'voltear')}${op('fv', 'Vertical', act.fv, 'voltearv')}${op('girar', 'Girar 90°', null, 'girar')}${op('centrar', 'Centrar', null, 'centrar')}</div>`,
  filtros: () => `<div class="ops">${op('lineas', 'Solo líneas', act.lineas)}${act.lineas
    ? GUIAS.map(([c, n]) => `<button class="op color" data-a="color" data-v="${c}" aria-label="Guía ${n}" aria-pressed="${act.color === c}"><i style="background:${c}"></i></button>`).join('')
    : op('bn', 'Blanco y negro', act.bn) + op('sinFondo', 'Quitar fondo', act.sinFondo)}</div>${act.lineas ? desl('inten', 'Intensidad', act.inten) : desl('contr', 'Contraste', act.contr)}`,
  cuadricula: () => `<div class="ops">${[[0, 'Sin'], [3, '3 columnas'], [4, '4 columnas'], [6, '6 columnas']].map(([n, t]) => `<button class="op" data-a="cuadri" data-v="${n}" aria-pressed="${act.cuadri === n}">${t}</button>`).join('')}</div>`,
  camara: () => {
    const b = (cam.linterna ? op('luz', 'Linterna', luz) : '') + (cam.lentes.length > 1 ? cam.lentes.map((l, i) => `<button class="op" data-a="lente" data-v="${l}" aria-pressed="${l === cam.actual}">Lente ${i + 1}</button>`).join('') : '') + (cam.pedirZoom ? op('zoom', 'Activar zoom', null) : '');
    return (b && `<div class="ops">${b}</div>`) + (cam.zoom ? desl('zoom', 'Zoom', aPct(act.cam?.zoom ?? 1), veces(act.cam?.zoom ?? 1)) : '');
  },
};
function subpanel() {
  $('t-camara').hidden = !(cam.linterna || cam.zoom || cam.pedirZoom || cam.lentes.length > 1);
  if (herr === 'camara' && $('t-camara').hidden) herr = 'opacidad';
  $('sub').innerHTML = SUB[herr]();
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === herr));
}
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { herr = b.dataset.t; subpanel(); } });
$('sub').addEventListener('input', e => {
  const k = e.target.dataset.k, v = +e.target.value, l = e.target.parentElement; let txt = v + ' %';
  if (k === 'zoom') { act.cam = { ...act.cam, lente: cam.actual, zoom: dePct(v) }; txt = veces(act.cam.zoom); ajustarPista(); }
  else { act[k] = v; if (k === 'op') ubicar(); else pintar(); }
  l.style.setProperty('--v', v + '%'); l.querySelectorAll('output').forEach(o => o.textContent = txt); e.target.setAttribute('aria-valuetext', txt);
  guardar();
});
$('sub').addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const { a, v } = b.dataset;
  // Voltear es respecto de la pantalla: con la imagen girada, el giro también se refleja.
  if (a === 'fh' || a === 'fv') { act[a] = !act[a]; act.r = -act.r; }
  if (a === 'girar') act.r = (act.r + 90) % 360;
  if (a === 'centrar') centrar();
  if (a === 'lineas' || a === 'bn' || a === 'sinFondo') { act[a] = !act[a]; pintar(); }
  if (a === 'color') { act.color = v; pintar(); }
  if (a === 'cuadri') act.cuadri = +v;
  if (a === 'luz') { luz = !luz; ajustarPista(); }
  if (a === 'lente' && v !== cam.actual) { luz = false; act.cam = { lente: v }; cam.actual = v; encenderCamara(); }
  if (a === 'zoom') { recordarZoom('si'); encenderCamara(); }
  ubicar(); guardar(); subpanel(); $('sub').querySelector(`[data-a="${a}"]${v ? `[data-v="${v}"]` : ''}`)?.focus({ preventScroll: true });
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
let flujo = null, pedido = 0, luz = false;
let cam = { linterna: false, zoom: null, lentes: [], actual: '', pedirZoom: false }; // lo que ofrece esta cámara
// Chrome puede exigir un permiso aparte para el zoom. Se pide solo si la persona lo activa.
const permisoZoom = () => { try { return localStorage.getItem('zoom'); } catch { } };
const recordarZoom = v => { try { localStorage.setItem('zoom', v); } catch { } };
// El control de zoom avanza por proporción: cada tramo multiplica lo mismo.
const dePct = p => cam.zoom.min * (cam.zoom.max / cam.zoom.min) ** (p / 100);
const aPct = z => Math.round(entre(100 * Math.log(z / cam.zoom.min) / Math.log(cam.zoom.max / cam.zoom.min), 0, 100));
const veces = z => z.toFixed(1).replace('.', ',') + '×';

let ajustando = false, reajustar = false;
async function ajustarPista() { // enfoque, zoom y linterna van juntos: cada pedido reemplaza al anterior
  if (ajustando) { reajustar = true; return; }
  const pista = flujo?.getVideoTracks()[0]; if (!pista) return;
  const c = pista.getCapabilities?.() || {}, a = {};
  if (c.focusMode?.includes('continuous')) a.focusMode = 'continuous';
  if (cam.zoom && act?.cam?.zoom) a.zoom = entre(act.cam.zoom, cam.zoom.min, cam.zoom.max);
  if (cam.linterna) a.torch = luz;
  if (!Object.keys(a).length) return;
  ajustando = true;
  try { await pista.applyConstraints({ advanced: [a] }); } catch { }
  ajustando = false; if (reajustar) { reajustar = false; ajustarPista(); }
}
async function revisarCamara(mio) { // qué controles permite el navegador
  const pista = flujo.getVideoTracks()[0], c = pista.getCapabilities?.() || {};
  let lentes = [];
  try { lentes = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.deviceId && /back|rear|environment|trasera|posterior/i.test(d.label)).map(d => d.deviceId).slice(0, 4); } catch { }
  if (mio !== pedido) return;
  const zoom = c.zoom?.max > c.zoom?.min ? { min: c.zoom.min, max: Math.min(c.zoom.max, 8 * Math.max(1, c.zoom.min)) } : null;
  const nueva = { linterna: !!c.torch, zoom, lentes, actual: pista.getSettings().deviceId || '', pedirZoom: !zoom && !permisoZoom() && !!navigator.mediaDevices.getSupportedConstraints().zoom };
  const cambio = JSON.stringify(nueva) !== JSON.stringify(cam); cam = nueva; ajustarPista();
  if (cambio && ruta === 'calcar') subpanel();
}
async function pedirCamara() {
  const base = { width: { ideal: 1920 }, height: { ideal: 1080 } }, zoom = permisoZoom() === 'si', lente = act?.cam?.lente;
  const pedir = v => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, ...v } });
  const trasera = { facingMode: { ideal: 'environment' } }, elegido = lente ? { deviceId: { exact: lente } } : trasera;
  try { return await pedir(zoom ? { ...elegido, zoom: true } : elegido); }
  catch (e) {
    if (zoom) { recordarZoom('no'); try { return await pedir(elegido); } catch (e2) { if (!lente) throw e2; } }
    else if (!lente || e.name === 'NotAllowedError') throw e;
    act.cam = null; return pedir(trasera); // el lente guardado ya no existe
  }
}
function apagarCamara() {
  pedido++; flujo?.getTracks().forEach(t => t.stop()); flujo = null; video.srcObject = null;
}
async function encenderCamara() {
  apagarCamara(); const mio = pedido;
  $('espera').hidden = false;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', isSecureContext ? 'NotFoundError' : 'SecurityError');
    const f = await pedirCamara();
    if (mio !== pedido) return f.getTracks().forEach(t => t.stop()); // se salió de Calcar mientras abría
    flujo = f; video.srcObject = f;
    const pista = f.getVideoTracks()[0];
    // Si otra app toma la cámara o el sistema la corta, se vuelve a pedir.
    pista.onended = () => { if (mio === pedido && !document.hidden) encenderCamara(); };
    await video.play().catch(() => { });
    if (mio === pedido) { $('espera').hidden = true; ubicar(); }
    // Las capacidades aparecen recién cuando la cámara ya transmite.
    for (const ms of [0, 800]) setTimeout(() => { if (mio === pedido) revisarCamara(mio); }, ms);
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
const cuando = f => {
  const d = new Date(f), dia = x => new Date(x).setHours(0, 0, 0, 0), n = Math.round((dia(Date.now()) - dia(f)) / 864e5), hora = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  if (n === 0) return 'Hoy, ' + hora;
  if (n === 1) return 'Ayer, ' + hora;
  return d.toLocaleDateString('es', { day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
};
let urls = [];
function inicio() {
  urls.forEach(u => URL.revokeObjectURL(u)); urls = [];
  const L = $('lista');
  if (!lista.length) {
    L.innerHTML = `<div class="vacio"><svg viewBox="0 0 350 200" stroke="none" aria-hidden="true"><rect x="70" y="14" width="150" height="176" fill="#f6f5f1" transform="rotate(-5 145 100)"/><g fill="none" stroke-width="5"><path d="M98 128c14-50 50-74 74-52 22 20-4 60-34 46-22-10-6-46 22-46" stroke="#9bd7f0"/><path d="M98 128c14-50 50-74 74-52 14 13 9 34-4 43" stroke="#3a3d40"/></g><path d="m168 119 7-14 84-72 14 16-84 72Z" fill="#2f6f8f"/><path d="m168 119 7-14 14 16Z" fill="#e2bd8c"/></svg><h2>Elige tu primera imagen</h2><p>La verás sobre la hoja, a través de la cámara, para repasarla con el lápiz. Tus dibujos quedarán guardados aquí para retomarlos.</p></div>`;
    return;
  }
  L.innerHTML = `<div class="retomar"></div>${lista.length > 1 ? `<h2>Recientes</h2><div class="rejilla">${'<div class="rec"></div>'.repeat(lista.length - 1)}</div>` : ''}`;
  // Los nombres vienen de los archivos: se escriben como texto, nunca como HTML.
  L.querySelectorAll('.retomar,.rec').forEach((caja, i) => {
    const d = lista[i], im = imagenes.get(d.id);
    caja.innerHTML = i ? '<a href="#calcar"><img alt=""><span class="t"><b></b><span class="meta"></span></span></a>' : '<a href="#calcar"><img alt=""><span class="pie"><span><b></b><span class="meta"></span></span><span class="ir">Retomar</span></span></a>';
    caja.insertAdjacentHTML('beforeend', `<button class="mas">${icono('mas')}</button>`);
    if (im) { const u = URL.createObjectURL(i && im.mini || im.blob); urls.push(u); caja.querySelector('img').src = u; }
    caja.querySelector('b').textContent = d.nombre; caja.querySelector('.meta').textContent = cuando(d.fecha);
    caja.querySelector('a').onclick = e => { e.preventDefault(); abrir(d.id); };
    const m = caja.querySelector('.mas'); m.setAttribute('aria-label', 'Opciones de ' + d.nombre); m.onclick = () => opciones(d);
  });
}
let volver = null;
function opciones(d) {
  volver = document.activeElement;
  $('hojita').innerHTML = `<h2 id="t-hojita"></h2><button class="btn" id="borrar">${icono('borrar')}Borrar de recientes</button><button class="btn plano" id="cancelar">Cancelar</button>`;
  $('t-hojita').textContent = d.nombre; $('hojita').hidden = $('velo').hidden = false;
  $('cancelar').onclick = cerrar; $('borrar').onclick = () => { cerrar(); borrar(d); }; $('cancelar').focus();
}
function cerrar() { $('hojita').hidden = $('velo').hidden = true; if (volver?.isConnected) volver.focus({ preventScroll: true }); }
$('velo').onclick = cerrar;
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('hojita').hidden) cerrar(); });
function borrar(d) {
  const im = imagenes.get(d.id);
  clearTimeout(tGuardar); // que un guardado pendiente no lo reviva
  if (act === d) act = null;
  lista = lista.filter(x => x !== d); imagenes.delete(d.id); inicio();
  bd.tx('readwrite', (s, i) => { s.delete(d.id); i.delete(d.id); }).catch(() => { });
  aviso(`«${d.nombre}» se borró.`, 'Deshacer', () => {
    lista = [...lista, d].sort((a, b) => b.fecha - a.fecha); if (im) imagenes.set(d.id, im);
    bd.tx('readwrite', (s, i) => { s.put({ ...d }); if (im) i.put(im); }).catch(() => { });
    if (ruta === 'inicio') inicio();
  });
}

let tAviso;
function aviso(t, boton, fn) {
  const a = $('aviso'); a.textContent = ''; a.append(Object.assign(document.createElement('span'), { textContent: t }));
  if (boton) { const b = document.createElement('button'); b.textContent = boton; b.onclick = () => { a.hidden = true; fn(); }; a.append(b); }
  a.hidden = false; clearTimeout(tAviso); tAviso = setTimeout(() => a.hidden = true, 6000);
}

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
  if (!$('hojita').hidden) cerrar();
  if (antes === 'calcar') { guardar(true); luz = false; apagarCamara(); soltarPantalla(); if (document.fullscreenElement) document.exitFullscreen().catch(() => { }); }
  if (h !== 'permiso' || antes !== 'calcar') $('aviso').hidden = true;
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
