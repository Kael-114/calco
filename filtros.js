'use strict';
// Corre en un hilo aparte: por pesada que sea la imagen, la vista de cámara no se detiene.
let w, h, px, lum, suma, fondo;

function recibir({ ancho, alto, datos }) {
  w = ancho; h = alto; px = new Uint8ClampedArray(datos); suma = null;
  const n = w * h; lum = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) { // lo transparente cuenta como papel blanco
    const a = px[j + 3] / 255; lum[i] = (px[j] * .3 + px[j + 1] * .59 + px[j + 2] * .11) * a + 255 * (1 - a);
  }
  // Tono del fondo: la mediana del borde. Se usa el canal más oscuro para no borrar colores claros como el amarillo.
  const b = [], m = i => b.push(Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]));
  for (let x = 0; x < w; x += 3) { m(x); m((h - 1) * w + x); }
  for (let y = 0; y < h; y += 3) { m(y * w); m(y * w + w - 1); }
  fondo = b.sort((p, q) => p - q)[b.length >> 1];
}

function sumar() { // tabla de sumas: permite promediar cualquier recuadro con cuatro lecturas
  const W = w + 1; suma = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, f = 0; x < w; x++) { f += lum[y * w + x]; suma[(y + 1) * W + x + 1] = suma[y * W + x + 1] + f; }
}

// Un píxel es línea si es más oscuro que el promedio de su entorno.
function lineas(sal, inten, color) {
  if (!suma) sumar();
  const W = w + 1, lado = Math.max(w, h), R = Math.max(3, Math.round(lado / 115)), fino = lado > 1000 ? 1 : 0; // en fotos grandes suaviza el grano
  const [r, g, b] = [1, 3, 5].map(k => parseInt(color.slice(k, k + 2), 16)), corte = 34 - inten * .3, gan = 4 + inten * .08;
  const prom = (x, y, q) => {
    const x0 = x > q ? x - q : 0, x1 = x + q < w ? x + q + 1 : w, y0 = (y > q ? y - q : 0) * W, y1 = (y + q < h ? y + q + 1 : h) * W;
    return (suma[y1 + x1] - suma[y0 + x1] - suma[y1 + x0] + suma[y0 + x0]) / ((x1 - x0) * (y1 - y0) / W);
  };
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const j = i * 4; sal[j] = r; sal[j + 1] = g; sal[j + 2] = b;
    sal[j + 3] = (prom(x, y, R) - (fino ? prom(x, y, fino) : lum[i]) - corte) * gan;
  }
}

function tonos(sal, o) {
  const k = 2 ** ((o.contr - 50) / 25), tope = fondo > 140 ? fondo - 12 : 225, { bn, sinFondo } = o, p = px, l = lum, n = sal.length;
  const tabla = new Uint8ClampedArray(256).map((_, v) => Math.max(0, Math.min(255, (v - 128) * k + 128))); // el contraste se calcula una vez por tono
  for (let i = 0, j = 0; j < n; i++, j += 4) {
    const r = p[j], g = p[j + 1], b = p[j + 2], a = p[j + 3];
    if (bn) sal[j] = sal[j + 1] = sal[j + 2] = tabla[l[i]];
    else { sal[j] = tabla[r]; sal[j + 1] = tabla[g]; sal[j + 2] = tabla[b]; }
    if (sinFondo) { const claro = r < g ? (r < b ? r : b) : (g < b ? g : b), v = (tope - claro) * 5; sal[j + 3] = v < a ? v : a; }
    else sal[j + 3] = a;
  }
}

onmessage = async ({ data: m }) => {
  if (m.imagen) recibir(m.imagen);
  const d = new ImageData(w, h);
  if (m.o.lineas) lineas(d.data, m.o.inten, m.o.color); else tonos(d.data, m.o);
  const mapa = await createImageBitmap(d);
  postMessage({ id: m.id, mapa }, [mapa]);
};
