"""Find people in video frames, so listing photos show the property and not the realtor.

Model: YOLOX-nano (Apache-2.0, official YOLOX release, 3.5 MB), run on onnxruntime, which
faster-whisper already installs. No GPU, no paid service. Downloaded once into the cache and
checked against a pinned SHA-256.

    people.py frame1.jpg frame2.jpg ...
    -> one JSON line: [{"file": "frame1.jpg", "people": [{"score": 0.93, "area": 0.21}]}, ...]

"area" is the share of the frame the person's box covers (0..1). A frame that cannot be read
gets {"file": ..., "error": "..."}; if the model cannot be loaded the script exits non-zero and
the worker chooses frames as before.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import urllib.request

import numpy as np

MODEL_URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx"
MODEL_SIZE = 3659407
MODEL_SHA256 = "c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d"
INPUT = 416
STRIDES = (8, 16, 32)
PERSON = 0  # COCO class 0
MIN_SCORE = 0.25
NMS_IOU = 0.45
PAD = 114


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def model_ok(path: str) -> bool:
    if not os.path.isfile(path) or os.path.getsize(path) != MODEL_SIZE:
        return False
    return not MODEL_SHA256 or sha256(path) == MODEL_SHA256


def model_path() -> str:
    explicit = os.environ.get("AI_IMPORT_PERSON_MODEL")
    if explicit:
        return explicit
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return os.path.join(base, "angren-ai-import", "yolox_nano.onnx")


def ensure_model(path: str) -> str:
    if model_ok(path):
        return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    log(f"downloading the person model ({MODEL_SIZE // 1024} KB)")
    with urllib.request.urlopen(MODEL_URL, timeout=60) as res, open(tmp, "wb") as out:
        while True:
            chunk = res.read(1 << 16)
            if not chunk:
                break
            out.write(chunk)
    if not model_ok(tmp):
        os.remove(tmp)
        raise RuntimeError("person model failed its size/checksum check")
    os.replace(tmp, path)
    return path


def read_ppm(data: bytes) -> np.ndarray:
    """ffmpeg's binary PPM (P6, maxval 255) -> HxWx3 RGB uint8."""
    if data[:2] != b"P6":
        raise ValueError("not a P6 image")
    values, i = [], 2
    while len(values) < 3:
        while data[i : i + 1].isspace():
            i += 1
        if data[i : i + 1] == b"#":
            i = data.index(b"\n", i) + 1
            continue
        j = i
        while not data[j : j + 1].isspace():
            j += 1
        values.append(int(data[i:j]))
        i = j
    width, height, maxval = values
    if maxval != 255:
        raise ValueError("unexpected PPM depth")
    return np.frombuffer(data, dtype=np.uint8, count=width * height * 3, offset=i + 1).reshape(height, width, 3)


def load(path: str) -> np.ndarray:
    """The frame scaled to fit INPUT x INPUT (aspect kept), decoded by ffmpeg: no OpenCV or Pillow needed."""
    res = subprocess.run(
        [
            os.environ.get("AI_IMPORT_FFMPEG", "ffmpeg"), "-v", "error", "-i", path, "-frames:v", "1",
            "-vf", f"scale={INPUT}:{INPUT}:force_original_aspect_ratio=decrease",
            "-f", "image2pipe", "-c:v", "ppm", "-",
        ],
        capture_output=True,
        timeout=30,
        check=True,
    )
    return read_ppm(res.stdout)


def grid():
    grids, strides = [], []
    for stride in STRIDES:
        size = INPUT // stride
        xv, yv = np.meshgrid(np.arange(size), np.arange(size))
        grids.append(np.stack((xv, yv), 2).reshape(-1, 2))
        strides.append(np.full((size * size, 1), stride))
    return np.concatenate(grids).astype(np.float32), np.concatenate(strides).astype(np.float32)


def nms(boxes: np.ndarray, scores: np.ndarray) -> list:
    order, keep = scores.argsort()[::-1], []
    while order.size:
        i = order[0]
        keep.append(i)
        xx1 = np.maximum(boxes[i, 0], boxes[order[1:], 0])
        yy1 = np.maximum(boxes[i, 1], boxes[order[1:], 1])
        xx2 = np.minimum(boxes[i, 2], boxes[order[1:], 2])
        yy2 = np.minimum(boxes[i, 3], boxes[order[1:], 3])
        inter = np.maximum(0, xx2 - xx1) * np.maximum(0, yy2 - yy1)
        area = lambda b: (b[..., 2] - b[..., 0]) * (b[..., 3] - b[..., 1])  # noqa: E731
        iou = inter / (area(boxes[i]) + area(boxes[order[1:]]) - inter + 1e-9)
        order = order[1:][iou < NMS_IOU]
    return keep


def detect(session, input_name: str, cells, rgb: np.ndarray) -> list:
    h, w = rgb.shape[:2]
    canvas = np.full((INPUT, INPUT, 3), PAD, dtype=np.uint8)
    canvas[:h, :w] = rgb[..., ::-1]  # the model was trained on BGR, unnormalised, padded with 114
    blob = canvas.transpose(2, 0, 1)[None].astype(np.float32)
    out = session.run(None, {input_name: blob})[0][0]
    grids, strides = cells
    xy = (out[:, :2] + grids) * strides
    wh = np.exp(out[:, 2:4]) * strides
    scores = out[:, 4] * out[:, 5 + PERSON]
    hit = scores >= MIN_SCORE
    if not hit.any():
        return []
    xy, wh, scores = xy[hit], wh[hit], scores[hit]
    boxes = np.concatenate([xy - wh / 2, xy + wh / 2], 1)
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, w)
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, h)
    people = []
    for i in nms(boxes, scores)[:5]:
        b = boxes[i]
        area = float((b[2] - b[0]) * (b[3] - b[1])) / float(w * h)
        people.append({"score": round(float(scores[i]), 3), "area": round(area, 4)})
    return people


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("frames", nargs="+")
    args = parser.parse_args()

    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    session = ort.InferenceSession(ensure_model(model_path()), opts, providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    cells = grid()
    results = []
    for frame in args.frames:
        try:
            results.append({"file": frame, "people": detect(session, input_name, cells, load(frame))})
        except Exception as exc:  # one unreadable frame must not stop the others
            results.append({"file": frame, "error": str(exc)[:200]})
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(results, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
