"""Phonalyze local male/female duet vocal separation worker (BS-RoFormer)."""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch
import yaml
from scipy.signal import resample_poly
from audio_separator.separator.roformer.roformer_loader import RoformerLoader


def emit(obj: dict) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def rms_db(x: np.ndarray) -> float:
    r = float(np.sqrt(np.mean(x.astype(np.float64) ** 2)))
    return 20.0 * np.log10(max(r, 1e-9))


def resample_mono(x: np.ndarray, src_sr: int, dst_sr: int, target_len: int | None = None) -> np.ndarray:
    if src_sr == dst_sr and (target_len is None or len(x) == target_len):
        return x.astype(np.float32, copy=False)
    from math import gcd
    g = gcd(src_sr, dst_sr)
    up, down = dst_sr // g, src_sr // g
    y = resample_poly(x.astype(np.float64), up, down).astype(np.float32)
    if target_len is not None:
        if len(y) > target_len:
            y = y[:target_len]
        elif len(y) < target_len:
            y = np.pad(y, (0, target_len - len(y)))
    return y


def run_chunk(model, stereo_chunk: np.ndarray, device: str) -> np.ndarray:
    x = torch.from_numpy(stereo_chunk).unsqueeze(0).to(device)
    with torch.inference_mode():
        with torch.amp.autocast("cuda", enabled=(device == "cuda"), dtype=torch.float16):
            y = model(x)
    return y.squeeze(0).float().cpu().numpy()


def probe_is_duet(model, stereo: np.ndarray, chunk_size: int, male_idx: int, female_idx: int, device: str):
    """Fast ~3s probe on up to 3 active vocal 8s windows to skip solo songs automatically."""
    n = stereo.shape[1]
    mono = stereo[0]
    win = 4410  # 0.1s RMS frames
    n_frames = max(1, n // win)
    energies = np.sqrt(np.mean(mono[: n_frames * win].reshape(n_frames, win) ** 2, axis=1) + 1e-12)
    active_idx = np.where(energies > 0.008)[0]
    if len(active_idx) < 10:
        return False, -90.0, -90.0, "人声有效片段过短，已跳过男女声分离"

    first_s = int(active_idx[0]) * win
    last_s = int(active_idx[-1]) * win
    span = max(chunk_size, last_s - first_s)
    fracs = [0.18, 0.50, 0.80] if span >= chunk_size * 2 else [0.25, 0.70]
    starts = []
    for f in fracs:
        s = int(first_s + f * span - chunk_size * 0.5)
        s = max(0, min(max(0, n - chunk_size), s))
        if all(abs(s - prev) > chunk_size // 3 for prev in starts):
            starts.append(s)

    male_rms_list = []
    female_rms_list = []
    for i, start in enumerate(starts):
        chunk = stereo[:, start : start + chunk_size]
        if chunk.shape[1] < chunk_size:
            chunk = np.pad(chunk, ((0, 0), (0, chunk_size - chunk.shape[1])), mode="constant")
        y = run_chunk(model, chunk, device)
        m = y[male_idx]
        f = y[female_idx]
        male_rms_list.append(float(np.sqrt(np.mean(m.astype(np.float64) ** 2))))
        female_rms_list.append(float(np.sqrt(np.mean(f.astype(np.float64) ** 2))))
        emit({"stage": "probe", "progress": 0.03 + 0.05 * (i + 1) / max(1, len(starts))})

    m_max = max(male_rms_list) if male_rms_list else 0.0
    f_max = max(female_rms_list) if female_rms_list else 0.0
    m_avg = float(np.mean(male_rms_list)) if male_rms_list else 0.0
    f_avg = float(np.mean(female_rms_list)) if female_rms_list else 0.0
    m_db = 20.0 * np.log10(max(m_max, 1e-9))
    f_db = 20.0 * np.log10(max(f_max, 1e-9))
    ratio_max = min(m_max, f_max) / max(max(m_max, f_max), 1e-9)
    ratio_avg = min(m_avg, f_avg) / max(max(m_avg, f_avg), 1e-9)

    is_duet = (m_db > -33.0 and f_db > -33.0) and (ratio_max >= 0.16 or ratio_avg >= 0.14)
    if not is_duet:
        who = "男声" if m_avg >= f_avg else "女声"
        reason = f"检测到单人{who}独唱（男 {m_db:.1f} dB / 女 {f_db:.1f} dB），已自动跳过男女声分离"
        return False, m_db, f_db, reason
    return True, m_db, f_db, "检测到男女合唱，开始完整分离"


def demix_roformer(model, audio_ch_t: np.ndarray, chunk_size: int, num_overlap: int, device: str, base_prog: float):
    C, N = audio_ch_t.shape
    step = chunk_size // num_overlap
    fade_size = chunk_size // 10
    border = chunk_size - step

    if N > 2 * border and border > 0:
        padded = np.pad(audio_ch_t, ((0, 0), (border, border)), mode="reflect")
    else:
        border = 0
        padded = audio_ch_t

    total_len = padded.shape[1]
    window = np.ones(chunk_size, dtype=np.float32)
    if fade_size > 0:
        fade = np.linspace(0.0, 1.0, fade_size, dtype=np.float32)
        window[:fade_size] = fade
        window[-fade_size:] = fade[::-1]

    out = None
    counter = np.zeros(total_len, dtype=np.float32)

    positions = []
    pos = 0
    while pos < total_len:
        positions.append(pos)
        if pos + chunk_size >= total_len:
            break
        pos += step

    total_chunks = max(1, len(positions))
    model.eval()
    for idx, start in enumerate(positions):
        end = start + chunk_size
        chunk = padded[:, start:end]
        orig_len = chunk.shape[1]
        if orig_len < chunk_size:
            mode = "reflect" if orig_len > 1 else "constant"
            chunk = np.pad(chunk, ((0, 0), (0, chunk_size - orig_len)), mode=mode)

        y = run_chunk(model, chunk, device)
        if out is None:
            out = np.zeros((y.shape[0], C, total_len), dtype=np.float32)

        w = window.copy()
        if start == 0:
            w[:fade_size] = 1.0
        if end >= total_len:
            w[-fade_size:] = 1.0

        valid = min(chunk_size, total_len - start)
        out[:, :, start : start + valid] += y[:, :, :valid] * w[:valid]
        counter[start : start + valid] += w[:valid]

        prog = base_prog + (0.92 - base_prog) * (idx + 1) / total_chunks
        emit({"stage": "running", "progress": round(prog, 4), "done": idx + 1, "total": total_chunks})

    out /= np.maximum(counter, 1e-8)[None, None, :]
    if border > 0:
        out = out[:, :, border:-border]
    return out[:, :, :N]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--rate", type=int, required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--overlap", type=int, default=2)
    ap.add_argument("--auto-check", action="store_true")
    args = ap.parse_args()

    emit({"stage": "load", "progress": 0.01})
    with open(args.config, "r", encoding="utf-8") as fh:
        cfg = yaml.load(fh, Loader=yaml.FullLoader)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    res = RoformerLoader().load_model(args.model, cfg, device=device)
    if not res.success:
        emit({"stage": "error", "error": f"加载模型失败：{res.error_message}"})
        return 1
    model = res.model.to(device)
    model.eval()

    vocals = np.fromfile(args.input, dtype=np.float32)
    orig_len = len(vocals)
    if orig_len < 4096:
        emit({"stage": "error", "error": "人声音轨过短，无法进行男女声分离"})
        return 1

    model_sr = int(cfg["audio"].get("sample_rate", 44100))
    vocals_44k = resample_mono(vocals, args.rate, model_sr)
    stereo = np.stack([vocals_44k, vocals_44k], axis=0).astype(np.float32)

    chunk_size = int(cfg["audio"]["chunk_size"])
    instruments = cfg["training"]["instruments"]
    male_idx = instruments.index("male")
    female_idx = instruments.index("female")

    base_prog = 0.05
    if args.auto_check:
        is_duet, m_db, f_db, reason = probe_is_duet(model, stereo, chunk_size, male_idx, female_idx, device)
        if not is_duet:
            emit({"stage": "skipped", "is_duet": False, "male_db": round(m_db, 1), "female_db": round(f_db, 1), "reason": reason})
            return 0
        emit({"stage": "probe", "is_duet": True, "progress": 0.09, "reason": reason})
        base_prog = 0.09

    overlap = max(1, min(4, int(args.overlap)))
    stems = demix_roformer(model, stereo, chunk_size, overlap, device, base_prog)

    male_mono = np.mean(stems[male_idx], axis=0)
    female_mono = np.mean(stems[female_idx], axis=0)
    male_out = resample_mono(male_mono, model_sr, args.rate, orig_len)
    female_out = resample_mono(female_mono, model_sr, args.rate, orig_len)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    male_out.astype(np.float32).tofile(out_dir / "male.f32")
    female_out.astype(np.float32).tofile(out_dir / "female.f32")

    emit({"stage": "done", "is_duet": True, "device": device, "progress": 0.94})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        emit({"stage": "error", "error": str(exc)})
        sys.exit(1)
