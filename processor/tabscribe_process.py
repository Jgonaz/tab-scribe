#!/usr/bin/env python3
"""tabscribe-process: transcribe en local las grabaciones de TabScribe.

Para cada carpeta que exporta la extensión (Descargas/TabScribe/<fecha título>/):
  1. WhisperX sobre audio-pestana.webm con diarización (SPEAKER_00, SPEAKER_01…).
  2. WhisperX sobre audio-micro.webm: siempre eres tú.
  3. Cruza los hablantes diarizados con subtitulos-teams.json (si existe) para
     ponerles nombre real.
  4. Escribe transcripcion.json y transcripcion.md junto al audio.

Uso:
  tabscribe-process                      # procesa todo lo pendiente en la carpeta raíz
  tabscribe-process "C:\\Users\\yo\\Downloads\\TabScribe\\2026-12-14 15.00 Reunion semanal"
  tabscribe-process --force --model large-v3 <carpeta>
"""
from __future__ import annotations

import argparse
import gc
import glob
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

CONFIG_PATH = Path(os.environ.get("TABSCRIBE_CONFIG", "~/.config/tabscribe/config.json")).expanduser()
DEFAULTS = {
    "root": None,
    "model": "large-v3-turbo",
    "language": "es",
    "device": "auto",
    "compute_type": None,
    "batch_size": 8,
    "hf_token": None,
    "min_speakers": None,
    "max_speakers": None,
    "teams_name": None,
}

HALLUCINATIONS = [
    re.compile(p, re.I)
    for p in (
        r"^subt[ií]tulos (realizados )?por la comunidad de amara\.org$",
        r"^subt[ií]tulos por .*$",
        r"^gracias por ver( el v[ií]deo)?$",
        r"^¡?suscr[ií]bete.*$",
        r"^thanks for watching!?$",
    )
]


def log(msg: str) -> None:
    print(f"[tabscribe] {msg}", file=sys.stderr, flush=True)


# --------------------------------------------------------------------------
# Lógica pura (sin WhisperX): cruce de hablantes y salida. Se puede testear.
# --------------------------------------------------------------------------

def norm_words(text: str) -> list[str]:
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(c for c in text if not unicodedata.combining(c))
    return re.findall(r"\w+", text)


def similarity(a: str, b: str) -> float:
    """Proporción de palabras del texto más corto que aparecen en el otro."""
    wa, wb = set(norm_words(a)), set(norm_words(b))
    if not wa or not wb:
        return 0.0
    return len(wa & wb) / min(len(wa), len(wb))


def is_noise(text: str) -> bool:
    clean = re.sub(r"^[\s.,…¡!¿?-]+|[\s.,…!?-]+$", "", text or "")
    return not clean or any(p.match(clean) for p in HALLUCINATIONS)


def load_captions(path: Path) -> list[dict]:
    """subtitulos-teams.json → [{speaker, text, start, end}] en segundos."""
    if not path.exists():
        return []
    raw = json.loads(path.read_text(encoding="utf-8"))
    caps = []
    for c in raw:
        if not c.get("text") or not c.get("speaker"):
            continue
        caps.append({
            "speaker": c["speaker"].strip(),
            "text": c["text"].strip(),
            "start": c.get("startMs", 0) / 1000,
            "end": max(c.get("endMs", 0), c.get("startMs", 0)) / 1000,
        })
    return caps


def vote_names(segments: list[dict], captions: list[dict], window: float = 4.0,
               min_sim: float = 0.3) -> dict[str, Counter]:
    """Para cada etiqueta de hablante, suma votos por cada nombre de Teams cuyo
    subtítulo coincide en tiempo (± window s) y en texto con sus segmentos."""
    votes: dict[str, Counter] = defaultdict(Counter)
    for seg in segments:
        label = seg.get("label")
        if not label:
            continue
        dur = max(0.5, seg["end"] - seg["start"])
        for cap in captions:
            if cap["start"] - window > seg["end"] or cap["end"] + window < seg["start"]:
                continue
            sim = similarity(seg["text"], cap["text"])
            if sim >= min_sim:
                votes[label][cap["speaker"]] += sim * dur
    return votes


def assign_names(votes: dict[str, Counter], exclude: set[str] | None = None,
                 min_share: float = 0.5, min_score: float = 2.0) -> dict[str, dict]:
    exclude = {e.lower() for e in (exclude or set()) if e}
    mapping = {}
    for label, counter in votes.items():
        counter = Counter({k: v for k, v in counter.items() if k.lower() not in exclude})
        total = sum(counter.values())
        if not total:
            continue
        name, score = counter.most_common(1)[0]
        if score >= min_score and score / total >= min_share:
            mapping[label] = {"name": name, "score": round(score, 2), "share": round(score / total, 2)}
    return mapping


def detect_me(mic_segments: list[dict], captions: list[dict]) -> str | None:
    """Tu nombre en Teams: el autor de subtítulos que mejor encaja con tu micro."""
    segs = [{**s, "label": "mic"} for s in mic_segments]
    found = assign_names(vote_names(segs, captions), min_score=1.0)
    return found.get("mic", {}).get("name")


def drop_echo(mic_segments: list[dict], tab_segments: list[dict]) -> list[dict]:
    """Quita del micro lo que es eco de la reunión (sin auriculares)."""
    kept = []
    for m in mic_segments:
        echo = any(
            t["start"] - 1.5 <= m["end"] and t["end"] + 1.5 >= m["start"] and similarity(m["text"], t["text"]) >= 0.6
            for t in tab_segments
        )
        if not echo:
            kept.append(m)
    return kept


def build_items(tab_segments: list[dict], mic_segments: list[dict], names: dict[str, dict],
                my_name: str, merge_gap: float = 2.0) -> tuple[list[dict], dict[str, dict]]:
    """Une ambas pistas en orden cronológico con nombre de hablante."""
    speakers: dict[str, dict] = {}
    unknown_n = 0
    for seg in sorted(tab_segments, key=lambda s: s["start"]):
        label = seg.get("label") or "UNKNOWN"
        if label in speakers:
            continue
        if label in names:
            speakers[label] = {"name": names[label]["name"], "source": "subtitulos-teams",
                               "score": names[label]["score"], "share": names[label]["share"]}
        elif label == "UNKNOWN":
            speakers[label] = {"name": "Desconocido", "source": "sin-diarizar"}
        else:
            unknown_n += 1
            speakers[label] = {"name": f"Hablante {unknown_n}", "source": "sin-identificar"}

    rows = [
        {"start": s["start"], "end": s["end"], "speaker": speakers[s.get("label") or "UNKNOWN"]["name"],
         "label": s.get("label") or "UNKNOWN", "source": "tab", "text": s["text"]}
        for s in tab_segments
    ] + [
        {"start": s["start"], "end": s["end"], "speaker": my_name, "label": "MIC", "source": "mic", "text": s["text"]}
        for s in mic_segments
    ]
    rows.sort(key=lambda r: (r["start"], r["end"]))

    merged: list[dict] = []
    for r in rows:
        last = merged[-1] if merged else None
        if last and last["speaker"] == r["speaker"] and r["start"] - last["end"] <= merge_gap:
            last["text"] = f'{last["text"]} {r["text"]}'
            last["end"] = max(last["end"], r["end"])
        else:
            merged.append(dict(r))
    return merged, speakers


def clock(seconds: float) -> str:
    t = max(0, int(seconds))
    return f"{t // 3600:02d}:{t % 3600 // 60:02d}:{t % 60:02d}"


def to_markdown(meta: dict, items: list[dict], speakers: dict[str, dict], my_name: str,
                me_teams: str | None, screenshots: list[dict]) -> str:
    lines = [f"# {meta.get('title', 'Reunión')}", ""]
    lines.append(f"- Fecha: {meta.get('startedAt', '')}")
    lines.append(f"- Duración: {clock(meta.get('durationMs', 0) / 1000)}")
    if meta.get("url"):
        lines.append(f"- Origen: {meta['url']}")
    lines += ["", "## Hablantes", ""]
    lines.append(f"- **{my_name}**: tu micrófono" + (f" (en Teams: {me_teams})" if me_teams else ""))
    for label, sp in speakers.items():
        how = {"subtitulos-teams": f"identificado por los subtítulos de Teams ({int(sp.get('share', 0) * 100)} % de coincidencia)",
               "sin-identificar": "sin identificar",
               "sin-diarizar": "sin asignar por la diarización"}[sp["source"]]
        lines.append(f"- **{sp['name']}** (`{label}`): {how}")
    lines += ["", "## Transcripción", ""]

    shots = sorted(screenshots, key=lambda s: s["tMs"])
    si = 0
    for it in items:
        while si < len(shots) and shots[si]["tMs"] / 1000 <= it["start"]:
            lines += [f"> Captura {clock(shots[si]['tMs'] / 1000)}: `{shots[si]['file']}`", ""]
            si += 1
        lines += [f"**[{clock(it['start'])}] {it['speaker']}:** {it['text']}", ""]
    for s in shots[si:]:
        lines += [f"> Captura {clock(s['tMs'] / 1000)}: `{s['file']}`", ""]
    return "\n".join(lines)


# --------------------------------------------------------------------------
# WhisperX
# --------------------------------------------------------------------------

class Engine:
    def __init__(self, cfg: dict):
        import torch  # noqa: F401  (falla pronto si falta)
        import whisperx

        self.wx = whisperx
        self.cfg = cfg
        if cfg["device"] == "auto":
            import torch
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            self.device = cfg["device"]
        self.compute_type = cfg["compute_type"] or ("float16" if self.device == "cuda" else "int8")
        log(f"Dispositivo: {self.device} ({self.compute_type}), modelo: {cfg['model']}")
        if self.device == "cpu":
            log("Sin GPU: va a ir lento (en CPU, una hora de audio puede tardar bastante). Prueba --model medium si tarda demasiado.")
        self.model = whisperx.load_model(cfg["model"], self.device, compute_type=self.compute_type, language=cfg["language"])
        self._align = None
        self._diarizer = None

    def align_model(self, language: str):
        if self._align is None or self._align[0] != language:
            model, metadata = self.wx.load_align_model(language_code=language, device=self.device)
            self._align = (language, model, metadata)
        return self._align[1], self._align[2]

    def diarizer(self):
        if self._diarizer is None:
            token = self.cfg["hf_token"] or os.environ.get("HF_TOKEN")
            if not token:
                raise SystemExit(
                    "Falta el token de Hugging Face para la diarización. Ponlo en "
                    f"{CONFIG_PATH} (\"hf_token\") o en la variable HF_TOKEN, o usa --no-diarize."
                )
            from whisperx.diarize import DiarizationPipeline
            self._diarizer = DiarizationPipeline(token=token, device=self.device)
        return self._diarizer

    def transcribe(self, audio_path: Path, diarize: bool) -> list[dict]:
        audio = self.wx.load_audio(str(audio_path))
        if audio.shape[0] < 16000:  # menos de 1 s
            return []
        result = self.model.transcribe(audio, batch_size=self.cfg["batch_size"], language=self.cfg["language"])
        language = result.get("language") or self.cfg["language"]
        if not result.get("segments"):
            return []
        model, metadata = self.align_model(language)
        result = self.wx.align(result["segments"], model, metadata, audio, self.device, return_char_alignments=False)
        if diarize:
            dia = self.diarizer()(audio, min_speakers=self.cfg["min_speakers"], max_speakers=self.cfg["max_speakers"])
            result = self.wx.assign_word_speakers(dia, result)
        segs = []
        for s in result.get("segments", []):
            text = (s.get("text") or "").strip()
            if is_noise(text):
                continue
            segs.append({"start": float(s["start"]), "end": float(s["end"]), "text": text,
                         "label": s.get("speaker") if diarize else None})
        return segs

    def free(self):
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass


# --------------------------------------------------------------------------
# Carpetas y CLI
# --------------------------------------------------------------------------

def to_wsl_path(p: str) -> Path:
    if re.match(r"^[A-Za-z]:[\\/]", p):
        try:
            out = subprocess.run(["wslpath", "-u", p], capture_output=True, text=True, check=True)
            return Path(out.stdout.strip())
        except Exception:
            drive, rest = p[0].lower(), p[2:].replace("\\", "/")
            return Path(f"/mnt/{drive}{rest}")
    return Path(p).expanduser()


def find_root(cfg: dict) -> Path | None:
    for cand in (os.environ.get("TABSCRIBE_ROOT"), cfg.get("root")):
        if cand:
            return to_wsl_path(cand)
    found = [p for p in glob.glob("/mnt/c/Users/*/Downloads/TabScribe")
             if not re.search(r"/(Public|Default|All Users)/", p)]
    return Path(found[0]) if len(found) == 1 else None


def pending_folders(root: Path, force: bool) -> list[Path]:
    out = []
    for meta in sorted(root.glob("*/reunion.json")):
        folder = meta.parent
        if force or not (folder / "transcripcion.json").exists():
            out.append(folder)
    return out


def process(folder: Path, engine: Engine, cfg: dict, diarize: bool) -> None:
    meta_path = folder / "reunion.json"
    if not meta_path.exists():
        raise SystemExit(f"{folder} no tiene reunion.json (¿la exportación terminó?)")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    files = meta.get("files", {})
    my_name = meta.get("myName") or "Yo"
    t0 = time.time()

    log(f"▶ {folder.name}")
    log("  Pestaña: transcribiendo" + (" y diarizando…" if diarize else "…"))
    tab = engine.transcribe(folder / files.get("tab", "audio-pestana.webm"), diarize=diarize)
    engine.free()

    mic = []
    if files.get("mic") and (folder / files["mic"]).exists():
        log("  Micro: transcribiendo…")
        mic = engine.transcribe(folder / files["mic"], diarize=False)
        engine.free()
        before = len(mic)
        mic = drop_echo(mic, tab)
        if before - len(mic):
            log(f"  Quitados {before - len(mic)} segmentos del micro que eran eco de la reunión")

    captions = load_captions(folder / (files.get("captions") or "subtitulos-teams.json"))
    me_teams = cfg.get("teams_name") or (detect_me(mic, captions) if captions else None)
    names = assign_names(vote_names(tab, captions), exclude={me_teams} if me_teams else None) if captions else {}
    items, speakers = build_items(tab, mic, names, my_name)

    out = {
        "generator": "tabscribe-process",
        "createdAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "model": cfg["model"],
        "language": cfg["language"],
        "diarized": diarize,
        "me": {"name": my_name, "teamsName": me_teams},
        "speakers": speakers,
        "captionsUsed": len(captions),
        "segments": items,
        "screenshots": meta.get("screenshots", []),
    }
    (folder / "transcripcion.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    (folder / "transcripcion.md").write_text(
        to_markdown(meta, items, speakers, my_name, me_teams, meta.get("screenshots", [])), encoding="utf-8")
    named = sum(1 for s in speakers.values() if s["source"] == "subtitulos-teams")
    log(f"  ✓ {len(items)} intervenciones, {len(speakers)} hablantes en la pestaña ({named} con nombre). "
        f"{time.time() - t0:.0f} s")


def load_config(args) -> dict:
    cfg = dict(DEFAULTS)
    if CONFIG_PATH.exists():
        cfg.update({k: v for k, v in json.loads(CONFIG_PATH.read_text()).items() if v is not None})
    for key in DEFAULTS:
        val = getattr(args, key, None)
        if val is not None:
            cfg[key] = val
    return cfg


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Transcribe en local las grabaciones de TabScribe con WhisperX.")
    ap.add_argument("folders", nargs="*", help="Carpetas de reunión (rutas de Windows o de WSL). Sin argumentos: todas las pendientes.")
    ap.add_argument("--root", help="Carpeta raíz TabScribe (por defecto se busca en /mnt/c/Users/*/Downloads/TabScribe)")
    ap.add_argument("--force", action="store_true", help="Volver a procesar aunque ya exista transcripcion.json")
    ap.add_argument("--model", help=f"Modelo Whisper (por defecto {DEFAULTS['model']})")
    ap.add_argument("--language", help="Idioma (por defecto es)")
    ap.add_argument("--device", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--compute-type", dest="compute_type")
    ap.add_argument("--batch-size", dest="batch_size", type=int)
    ap.add_argument("--hf-token", dest="hf_token")
    ap.add_argument("--min-speakers", dest="min_speakers", type=int)
    ap.add_argument("--max-speakers", dest="max_speakers", type=int)
    ap.add_argument("--teams-name", dest="teams_name", help="Tu nombre tal como sale en Teams (si no, se detecta solo)")
    ap.add_argument("--no-diarize", action="store_true", help="No separar hablantes en la pista de la pestaña")
    ap.add_argument("--list", action="store_true", help="Solo listar las carpetas pendientes")
    args = ap.parse_args(argv)
    cfg = load_config(args)

    if args.folders:
        folders = [to_wsl_path(f) for f in args.folders]
    else:
        root = find_root(cfg)
        if not root or not root.exists():
            log("No encuentro la carpeta TabScribe. Pásala con --root o ponla en el config (\"root\").")
            return 2
        folders = pending_folders(root, args.force)
        if not folders:
            log(f"Nada pendiente en {root}")
            return 0

    if args.list:
        for f in folders:
            print(f)
        return 0

    engine = Engine(cfg)  # las carpetas pasadas a mano se procesan siempre
    failed = 0
    for folder in folders:
        try:
            process(folder, engine, cfg, diarize=not args.no_diarize)
        except SystemExit:
            raise
        except Exception as e:  # sigue con las demás carpetas
            failed += 1
            log(f"  ✗ {folder.name}: {e}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
