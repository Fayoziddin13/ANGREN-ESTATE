"""Speech-to-text for the AI listing import worker (free, local: faster-whisper).

Usage: python transcribe.py <audio.wav> [more.wav ...] [--model large-v3] [--language uz|ru|auto]
Prints one JSON object to stdout: {language, probability, duration, text, segments, device};
with several files (the seller's voice notes, each read on its own, the model loaded once):
{"results": [that object per file, or {"error": ...}]}.
GPU (CUDA float16) is tried first, then CPU int8 (also when CUDA libraries are missing).
WHISPER_DEVICE=cpu|cuda|auto (or --device) skips the GPU attempt where there is no CUDA.
"""
import argparse
import json
import sys
import wave


import os

# One GPU attempt only: after a CUDA library failure a second CUDA model can hang (measured
# on Windows without cuBLAS 12), so the next attempt is the CPU.
DEVICE_ATTEMPTS = {
    "auto": [("cuda", "float16"), ("cpu", "int8")],
    "cuda": [("cuda", "float16")],
    "cpu": [("cpu", "int8")],
}


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


_MODELS = {}


def load(name: str, device: str, compute: str):
    key = (name, device, compute)
    if key not in _MODELS:
        _MODELS[key] = _load(name, device, compute)
    return _MODELS[key]


def _load(name: str, device: str, compute: str):
    from faster_whisper import WhisperModel

    try:
        # The cached model first: no network round trip (a slow hub check can hang the worker).
        return WhisperModel(name, device=device, compute_type=compute, local_files_only=True)
    except Exception:
        return WhisperModel(name, device=device, compute_type=compute)


# Sellers speak Uzbek or Russian. Whisper often hears Uzbek as a related language (measured on
# a real Uzbek Reel: "az", Azerbaijani spelling, the extractor found only the type). Its uz/ru
# probabilities do not help there: Russian, a larger language for Whisper, scored higher, and
# Uzbek speech transcribed as Russian came out garbled. So the language family decides:
# Turkic → Uzbek, Slavic → Russian; anything else → the allowed language Whisper rates highest.
ALLOWED_LANGUAGES = [l for l in os.environ.get("WHISPER_LANGUAGES", "uz,ru").replace(" ", "").split(",") if l]
TURKIC = {"uz", "az", "tr", "kk", "ky", "tk", "ug", "tt", "ba", "crh", "cv", "sah"}
SLAVIC = {"ru", "uk", "be", "bg", "mk", "sr", "hr", "bs", "sl", "sk", "cs", "pl"}


def pick_language(detected, probabilities, allowed=None):
    """Keep the detected language if allowed; else Uzbek for Turkic, Russian for Slavic,
    else the allowed one Whisper rates highest."""
    allowed = allowed or ALLOWED_LANGUAGES
    if not allowed or detected in allowed:
        return detected
    if detected in TURKIC and "uz" in allowed:
        return "uz"
    if detected in SLAVIC and "ru" in allowed:
        return "ru"
    scores = dict(probabilities or [])
    return max(allowed, key=lambda lang: (scores.get(lang, 0.0), -allowed.index(lang)))


def transcribe_with_fallback(name: str, audio, language, device_pref: str):
    """GPU first; CUDA libraries (cuBLAS/cuDNN) may load lazily and fail at inference, so the
    whole transcription is inside the attempt, then CPU int8."""
    last_error = None
    for device, compute in DEVICE_ATTEMPTS.get(device_pref, DEVICE_ATTEMPTS["auto"]):
        try:
            log(f"whisper {name} on {device}/{compute}")
            model = load(name, device, compute)
            options = dict(vad_filter=True, beam_size=5, condition_on_previous_text=False)
            # Segments are lazy: only the language detection has run when `info` comes back.
            segments, info = model.transcribe(audio, language=language, **options)
            detected = info.language
            if language is None:
                chosen = pick_language(detected, getattr(info, "all_language_probs", None))
                if chosen != detected:
                    log(f"  detected {detected} ({info.language_probability:.2f}); transcribing as {chosen}")
                    segments, info = model.transcribe(audio, language=chosen, **options)
            items = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segments]
            return items, info, f"{device}/{compute}", detected
        except Exception as exc:  # no CUDA, missing cuBLAS, not enough VRAM, ...
            log(f"  {device}/{compute} failed: {str(exc)[:200]}")
            last_error = exc
    raise RuntimeError(f"whisper {name} failed on every device: {last_error}")


def read_wav(path: str):
    """16 kHz mono PCM WAV (made by the worker's ffmpeg) -> float32 samples.

    Decoding here avoids faster-whisper's PyAV decoder, whose API differs between PyAV versions.
    """
    import numpy as np

    with wave.open(path, "rb") as w:
        if w.getsampwidth() != 2 or w.getnchannels() != 1:
            raise ValueError("expected 16-bit mono WAV")
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


def transcribe_file(path: str, model: str, language, device_pref: str) -> dict:
    items, info, device, detected = transcribe_with_fallback(model, read_wav(path), language, device_pref)
    return {
        "language": info.language,
        "detected_language": detected,
        "probability": round(float(info.language_probability), 3),
        "duration": round(float(info.duration), 2),
        "text": " ".join(i["text"] for i in items if i["text"]).strip(),
        "segments": items,
        "device": device,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("audio", nargs="+")
    parser.add_argument("--model", default="large-v3")
    parser.add_argument("--language", default="auto")
    parser.add_argument("--device", default=os.environ.get("WHISPER_DEVICE", "auto"), choices=["auto", "cuda", "cpu"])
    args = parser.parse_args()

    language = None if args.language in ("", "auto") else args.language
    sys.stdout.reconfigure(encoding="utf-8")
    if len(args.audio) == 1:
        print(json.dumps(transcribe_file(args.audio[0], args.model, language, args.device), ensure_ascii=False))
        return 0
    results = []
    for path in args.audio:
        try:
            results.append(transcribe_file(path, args.model, language, args.device))
        except Exception as exc:  # one broken voice note does not lose the others
            log(f"{path}: {str(exc)[:200]}")
            results.append({"error": str(exc)[:200]})
    print(json.dumps({"results": results}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
