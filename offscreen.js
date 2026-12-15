import { putRecording } from './lib/db.js';

// Documento offscreen: aquí vive la grabación (MediaRecorder, Web Audio y
// canvas no están disponibles en el service worker). Graba a la vez:
//   - audio.webm          pestaña + micro mezclados (para escuchar)
//   - audio-pestana.webm  solo la pestaña (lo que WhisperX diariza)
//   - audio-micro.webm    solo tu micro (siempre eres tú)
//   - capturas            un fotograma cada N s, guardado solo si la imagen cambia
//   - subtítulos de Teams que envía el content script

const MIME = 'audio/webm;codecs=opus';
const METER_MS = 200;
const THUMB_W = 64;
const THUMB_H = 36;
const PIXEL_DIFF = 24;      // diferencia de gris (0-255) para contar un píxel como cambiado
const MAX_CAPTURE_W = 3840;

let session = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.type === 'captions') {
    onCaptions(msg.items, sender);
    return;
  }
  const handlers = { start, stop: () => stop('manual'), status };
  const fn = handlers[msg.type];
  if (!fn) return;
  Promise.resolve()
    .then(() => fn(msg))
    .then(sendResponse, (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;
});

const whenStopped = (rec) => new Promise((r) => rec.addEventListener('stop', r, { once: true }));

function makeRecorder(stream, bitrate) {
  const rec = new MediaRecorder(stream, { mimeType: MIME, audioBitsPerSecond: bitrate });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = whenStopped(rec).then(() => new Blob(chunks, { type: MIME }));
  rec.start(5000);
  return { rec, stopped };
}

function makeMeter(ctx, node) {
  const a = ctx.createAnalyser();
  a.fftSize = 2048;
  node.connect(a);
  const buf = new Float32Array(a.fftSize);
  return () => {
    a.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    return Math.sqrt(sum / buf.length);
  };
}

async function getMic(deviceId) {
  const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { ...base, deviceId: { exact: deviceId } } : base,
    });
  } catch (e) {
    if (deviceId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
      return navigator.mediaDevices.getUserMedia({ audio: base });
    }
    throw e;
  }
}

// ---------- Capturas ----------

class Screenshotter {
  constructor(videoTrack, t0, { intervalSec, changePct, maxWidth, quality }) {
    this.maxWidth = maxWidth > 0 ? maxWidth : Infinity;
    this.quality = quality;
    this.t0 = t0;
    this.changeFraction = Math.max(0, changePct) / 100;
    this.shots = [];
    this.lastThumb = null;
    this.busy = false;
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = new MediaStream([videoTrack]);
    this.canvas = document.createElement('canvas');
    this.thumb = document.createElement('canvas');
    this.thumb.width = THUMB_W;
    this.thumb.height = THUMB_H;
    this.ready = this.video.play().catch(() => {});
    this.timer = setInterval(() => this.tick(), Math.max(1, intervalSec) * 1000);
    setTimeout(() => this.tick(), 1500); // primera captura nada más empezar
  }

  thumbnail() {
    const ctx = this.thumb.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(this.video, 0, 0, THUMB_W, THUMB_H);
    const { data } = ctx.getImageData(0, 0, THUMB_W, THUMB_H);
    const gray = new Uint8Array(THUMB_W * THUMB_H);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
    }
    return gray;
  }

  changedEnough(gray) {
    if (!this.lastThumb) return true;
    let changed = 0;
    for (let i = 0; i < gray.length; i++) {
      if (Math.abs(gray[i] - this.lastThumb[i]) > PIXEL_DIFF) changed++;
    }
    return changed / gray.length >= this.changeFraction;
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.ready;
      const { videoWidth: w, videoHeight: h } = this.video;
      if (!w || !h) return;
      const gray = this.thumbnail();
      if (!this.changedEnough(gray)) return;
      const scale = Math.min(1, this.maxWidth / w);
      this.canvas.width = Math.round(w * scale);
      this.canvas.height = Math.round(h * scale);
      this.canvas.getContext('2d').drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);
      const blob = await new Promise((r) => this.canvas.toBlob(r, 'image/jpeg', this.quality));
      if (blob) {
        this.shots.push({ tMs: Date.now() - this.t0, blob });
        this.lastThumb = gray;
      }
    } catch (e) {
      console.warn('Captura fallida', e);
    } finally {
      this.busy = false;
    }
  }

  stop() {
    clearInterval(this.timer);
    this.video.pause();
    this.video.srcObject = null;
  }
}

// ---------- Subtítulos de Teams ----------

function onCaptions(items, sender) {
  if (!session || !Array.isArray(items)) return;
  if (sender?.tab?.id != null && sender.tab.id !== session.tabId) return;
  for (const it of items) {
    session.captions.set(it.id, {
      speaker: it.speaker || '',
      text: it.text || '',
      startMs: Math.max(0, it.firstSeen - session.t0),
      endMs: Math.max(0, it.lastSeen - session.t0),
    });
  }
}

// ---------- Ciclo de grabación ----------

/** Restricciones de vídeo a la resolución real de la pestaña (px CSS × devicePixelRatio). */
function videoConstraints(streamId, size, exact) {
  const base = { chromeMediaSource: 'tab', chromeMediaSourceId: streamId, maxFrameRate: 5 };
  if (!exact || !size?.width || !size?.height) return { mandatory: { ...base, maxWidth: 1920, maxHeight: 1080 } };
  let w = Math.round(size.width * (size.dpr || 1));
  let h = Math.round(size.height * (size.dpr || 1));
  if (w > MAX_CAPTURE_W) { h = Math.round((h * MAX_CAPTURE_W) / w); w = MAX_CAPTURE_W; }
  return { mandatory: { ...base, minWidth: w, maxWidth: w, minHeight: h, maxHeight: h } };
}

async function start({ streamId, tabId, title, url, isTeams, settings, size }) {
  if (session) throw new Error('Ya hay una grabación en curso.');
  const wantShots = !!settings.screenshots;

  let tabStream;
  const tabConstraint = { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } };
  const capture = (exact) => navigator.mediaDevices.getUserMedia({
    audio: tabConstraint,
    video: wantShots ? videoConstraints(streamId, size, exact) : false,
  });
  try {
    tabStream = await capture(true);
  } catch (e) {
    if (!wantShots) throw new Error(`No se pudo capturar la pestaña: ${e.message || e.name}`);
    // Si Chrome no acepta la resolución exacta, probamos con un máximo de 1920×1080.
    try {
      tabStream = await capture(false);
    } catch (e2) {
      throw new Error(`No se pudo capturar la pestaña: ${e2.message || e2.name}`);
    }
  }
  const tabAudio = new MediaStream(tabStream.getAudioTracks());

  let micStream = null;
  let micError = null;
  if (settings.useMic) {
    try {
      micStream = await getMic(settings.micDeviceId);
    } catch (e) {
      micError = e.name === 'NotAllowedError' || e.name === 'SecurityError'
        ? 'Sin permiso de micrófono: concédelo en Opciones. Se graba solo la pestaña.'
        : `Micrófono no disponible (${e.name}). Se graba solo la pestaña.`;
    }
  }

  const ctx = new AudioContext();
  await ctx.resume().catch(() => {});
  const tabSrc = ctx.createMediaStreamSource(tabAudio);
  tabSrc.connect(ctx.destination); // Chrome silencia la pestaña al capturarla: la devolvemos a los altavoces
  const mix = ctx.createMediaStreamDestination();
  tabSrc.connect(mix);
  const meters = { tab: makeMeter(ctx, tabSrc), mic: null };
  if (micStream) {
    const micSrc = ctx.createMediaStreamSource(micStream);
    micSrc.connect(mix);
    meters.mic = makeMeter(ctx, micSrc);
  }

  const t0 = Date.now();
  const recorders = {
    mix: makeRecorder(mix.stream, 64000),
    tab: makeRecorder(tabAudio, 64000),
    mic: micStream ? makeRecorder(micStream, 48000) : null,
  };

  const videoTrack = tabStream.getVideoTracks()[0];
  const shooter = videoTrack
    ? new Screenshotter(videoTrack, t0, { intervalSec: settings.screenshotIntervalSec, changePct: settings.screenshotChangePct, maxWidth: settings.screenshotMaxWidth, quality: settings.screenshotQuality / 100 })
    : null;

  const levels = { tab: 0, mic: micStream ? 0 : null };
  session = {
    ctx, tabStream, micStream, recorders, shooter, t0, title, url, tabId, isTeams,
    myName: settings.myName || 'Yo', micError, levels, saving: false,
    captions: new Map(),
    meterTimer: setInterval(() => {
      if (!session) return;
      levels.tab = meters.tab();
      if (meters.mic) levels.mic = meters.mic();
    }, METER_MS),
  };

  tabStream.getAudioTracks()[0]?.addEventListener('ended', async () => {
    const r = await stop('tab-ended').catch(() => null);
    if (r?.ok) chrome.runtime.sendMessage({ target: 'background', type: 'stopped', id: r.id, tabId: r.tabId });
  });

  return { ok: true, micEnabled: !!micStream, micError, screenshots: !!shooter };
}

async function stop(reason) {
  if (!session) return { ok: false, error: 'No hay ninguna grabación en curso.' };
  if (session.saving) return { ok: false, error: 'La grabación ya se está guardando.' };
  const s = session;
  s.saving = true;
  clearInterval(s.meterTimer);

  try {
    const endedAt = Date.now();
    s.shooter?.stop();
    for (const r of Object.values(s.recorders)) if (r && r.rec.state !== 'inactive') r.rec.stop();
    const [mix, tab, mic] = await Promise.all([
      s.recorders.mix.stopped,
      s.recorders.tab.stopped,
      s.recorders.mic ? s.recorders.mic.stopped : Promise.resolve(null),
    ]);

    [s.tabStream, s.micStream].forEach((st) => st?.getTracks().forEach((t) => t.stop()));
    await s.ctx.close().catch(() => {});

    const captions = [...s.captions.values()]
      .filter((c) => c.text)
      .sort((a, b) => a.startMs - b.startMs);

    const rec = {
      id: String(s.t0),
      version: 2,
      title: s.title || 'Grabación',
      url: s.url || '',
      isTeams: !!s.isTeams,
      startedAt: s.t0,
      durationMs: endedAt - s.t0,
      myName: s.myName,
      hasMic: !!mic,
      audio: { mix, tab, mic },
      screenshots: s.shooter ? s.shooter.shots : [],
      captions,
      exportedTo: null,
      stopReason: reason,
    };
    await putRecording(rec);
    return { ok: true, id: rec.id, tabId: s.tabId };
  } finally {
    session = null;
  }
}

function status() {
  if (!session) return { ok: true, recording: false };
  return {
    ok: true,
    recording: true,
    saving: session.saving,
    elapsedMs: Date.now() - session.t0,
    levels: session.levels,
    micEnabled: !!session.micStream,
    micError: session.micError,
    title: session.title,
    isTeams: session.isTeams,
    screenshots: session.shooter ? session.shooter.shots.length : null,
    captions: session.captions.size,
  };
}
