// Just Mix DJ — motor de audio propio para los audífonos (pre-escucha / CUE)
// Chrome en macOS solo ve 2 canales de la DDJ-FLX4 (canales 1-2 = MASTER).
// Este motor abre directamente los canales 3-4 (PHONES) de la consola y
// reproduce ahí la pre-escucha que le manda la página.
const { execFile } = require('child_process');

let audify = null, cargaErr = '';
try { audify = require('audify'); } catch (e) { cargaErr = String(e && e.message || e); }

const FS = 256;            // muestras por bloque que pide la tarjeta
const PRIME = 3;           // bloques en cola de la tarjeta (~16 ms a 48 kHz)
const est = { nch: 2, off: 0, rt: null, port: null, dev: null, rate: 0, src: 48000, first: 2, rx: 0, under: 0, err: '', api: '' };

// Anillo de muestras estéreo entrelazadas que llegan de la página
const CAP = 1 << 16;       // 65536 cuadros (~1,4 s)
const ring = new Float32Array(CAP * 2);
let wr = 0, rdPos = 0;     // wr = cuadros escritos (entero); rdPos = posición de lectura (fraccionaria)
let buffering = true, written = 0, timer = null;
let TARGET = 512;          // cuadros de reserva (~11 ms); sube sola si hay cortes
let lastUnder = 0;

function fill() { return wr - rdPos; }

function push(data) {
  let a = data;
  if (!(a instanceof Float32Array)) { if (a && a.buffer) a = new Float32Array(a.buffer, a.byteOffset || 0, (a.byteLength || 0) >> 2); else return; }
  const n = a.length >> 1;
  for (let i = 0; i < n; i++) { const k = (wr & (CAP - 1)) * 2; ring[k] = a[2 * i]; ring[k + 1] = a[2 * i + 1]; wr++; }
  est.rx++;
  if (fill() > CAP - 2048) rdPos = wr - TARGET; // demasiado atrasado: salta
}

const at = (i, c) => ring[((i & (CAP - 1)) * 2) + c];

// Genera un bloque para la tarjeta: remuestreo cúbico con corrección suave de deriva
function bloque() {
  const W = est.nch, O = est.off;
  const out = new Float32Array(FS * W);
  const base = est.src / est.rate;
  if (buffering) { if (fill() >= TARGET) buffering = false; else return out; }
  const f = fill();
  if (TARGET > 512 && Date.now() - lastUnder > 30000) { TARGET -= 128; lastUnder = Date.now() - 20000; }
  if (f > TARGET * 6) rdPos = wr - TARGET;
  const corr = Math.max(-0.004, Math.min(0.004, (fill() - TARGET) / TARGET * 0.002));
  const step = base * (1 + corr);
  for (let i = 0; i < FS; i++) {
    if (wr - rdPos < 3) { buffering = true; est.under++; const now = Date.now(); if (now - lastUnder > 300 && TARGET < 2048) TARGET += 256; lastUnder = now; break; }
    const p = Math.floor(rdPos), t = rdPos - p;
    for (let c = 0; c < 2; c++) {
      const y0 = at(p - 1, c), y1 = at(p, c), y2 = at(p + 1, c), y3 = at(p + 2, c);
      const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3, a1 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3, a2 = -0.5 * y0 + 0.5 * y2;
      let v = ((a0 * t + a1) * t + a2) * t + y1;
      out[W * i + O + c] = v > 1 ? 1 : v < -1 ? -1 : v;
    }
    rdPos += step;
  }
  return out;
}

function pump() {
  const rt = est.rt; if (!rt) return;
  try {
    const consumed = Math.floor(rt.streamTime * est.rate / FS);
    if (written < consumed) written = consumed; // hubo un corte: la tarjeta tocó silencio
    let n = 0;
    while (written - consumed < PRIME && n++ < PRIME + 2) {
      const b = bloque();
      rt.write(Buffer.from(b.buffer));
      written++;
    }
  } catch (e) { est.err = String(e.message || e); }
}

// Frecuencia actual de la consola en macOS (para no cambiarla y no cortar los parlantes)
function tasaMac(nombre) {
  return new Promise(res => {
    if (process.platform !== 'darwin') return res(0);
    execFile('/usr/sbin/system_profiler', ['SPAudioDataType', '-json'], { timeout: 8000 }, (err, out) => {
      if (err) return res(0);
      try {
        const j = JSON.parse(out), L = [];
        (j.SPAudioDataType || []).forEach(g => (g._items || []).forEach(d => L.push(d)));
        const d = L.find(x => /flx|ddj/i.test(x._name || '')) || L.find(x => (x._name || '').toLowerCase() === String(nombre).toLowerCase());
        res(d && +d.coreaudio_device_srate || 0);
      } catch (e) { res(0); }
    });
  });
}

const API = () => process.platform === 'linux' ? audify.RtAudioApi.LINUX_PULSE : process.platform === 'win32' ? audify.RtAudioApi.WINDOWS_WASAPI : process.platform === 'darwin' ? audify.RtAudioApi.MACOSX_CORE : undefined;

function listar() {
  if (!audify) return [];
  try {
    const r = new audify.RtAudio(API());
    est.api = r.getApi();
    return r.getDevices().filter(d => d.outputChannels > 0).map(d => ({ id: d.id, name: d.name, ch: d.outputChannels, rate: d.preferredSampleRate }));
  } catch (e) { est.err = String(e.message || e); return []; }
}

function cerrar() {
  if (timer) { clearInterval(timer); timer = null; }
  const rt = est.rt; est.rt = null;
  if (rt) { try { rt.setFrameOutputCallback(null); } catch (e) {} try { if (rt.isStreamRunning()) rt.stop(); } catch (e) {} try { if (rt.isStreamOpen()) rt.closeStream(); } catch (e) {} }
  est.dev = null;
}

// o = { match: 'flx|ddj', first: 2, src: <frecuencia del AudioContext> }
async function abrir(o) {
  o = o || {};
  cerrar();
  est.err = ''; est.under = 0;
  if (!audify) return { ok: false, why: 'El motor de audio no se pudo cargar: ' + cargaErr };
  const re = new RegExp(o.match || 'flx|ddj', 'i');
  const devs = listar();
  const d = devs.find(x => re.test(x.name) && x.ch >= 4);
  if (!d) {
    const casi = devs.find(x => re.test(x.name));
    return { ok: false, why: casi ? `La consola «${casi.name}» solo muestra ${casi.ch} canales.` : 'No encuentro la DDJ-FLX4 conectada por USB.', devs: devs.map(x => x.name + ' (' + x.ch + ')') };
  }
  const first = o.first == null ? 2 : o.first;
  est.src = +o.src || 48000;
  let rate = await tasaMac(d.name);
  if (!rate) rate = est.src || d.rate || 48000;
  try {
    let rt = new audify.RtAudio(API()), nch = 2, off = 0;
    const abre = (n, f) => rt.openStream({ deviceId: d.id, nChannels: n, firstChannel: f }, null, audify.RtAudioFormat.RTAUDIO_FLOAT32, rate, FS, 'Just Mix DJ audifonos',
      null, () => pump(), audify.RtAudioStreamFlags.RTAUDIO_MINIMIZE_LATENCY, (t, m) => { est.err = String(m); });
    try { abre(2, first); }
    catch (e1) { // algunos sistemas no dejan abrir solo los canales 3-4: se abren todos y se escribe silencio en 1-2
      try { rt.closeStream(); } catch (e) {}
      rt = new audify.RtAudio(API()); nch = Math.min(d.ch, first + 2); off = first; abre(nch, 0);
    }
    est.nch = nch; est.off = off;
    est.rt = rt; est.rate = rt.getStreamSampleRate() || rate; est.dev = d; est.first = first;
    wr = 0; rdPos = 0; buffering = true; written = 0; TARGET = 512; lastUnder = 0;
    rt.start();
    pump();
    timer = setInterval(pump, 3);
    return { ok: true, dev: d.name, ch: d.ch, rate: est.rate, src: est.src, first, modo: nch === 2 ? 'canales' : 'todos' };
  } catch (e) {
    cerrar();
    return { ok: false, why: 'No se pudo abrir la salida de audífonos: ' + (e.message || e) };
  }
}

function conectarPuerto(port) {
  if (est.port) { try { est.port.close(); } catch (e) {} }
  est.port = port;
  port.on('message', ev => { const d = ev.data; if (d && d.reset) { wr = 0; rdPos = 0; buffering = true; return; } push(d); });
  port.on('close', () => { if (est.port === port) est.port = null; });
  port.start();
}

function info() {
  return { disponible: !!audify, cargaErr, abierto: !!est.rt, dev: est.dev && est.dev.name, rate: est.rate, src: est.src, rx: est.rx, under: est.under, fill: Math.round(fill()), reserva: TARGET, err: est.err, api: est.api,
    latMs: est.rate ? Math.round(((PRIME * FS) / est.rate + TARGET / est.src) * 1000) : 0 };
}

module.exports = { abrir, cerrar, conectarPuerto, info, listar };
