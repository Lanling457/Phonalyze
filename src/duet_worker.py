"""Phonalyze local male/female duet vocal separation worker (G1 Enhanced Pipeline).

Stages (gracefully degrades if optional enhancement models are absent):
  1. Optional De-reverb (Sucial Dereverb-Echo Mel-Band RoFormer v2) for cleaner articulation.
  2. Gender-Aware Anchor (aufr33 / Sucial BS-RoFormer) for fast 3s duet probe & male/female reference.
  3. Optional Chorus Enhancement (MelBandRoformer-Duet PIT, overlap=4):
     - Sub-chunk STFT-magnitude 2-state Viterbi PIT unscrambling guided by Stage 2 (fixes mid-chunk swaps).
     - Anchor-guarded asymmetric anti-stealing gate (keeps full E2 chorus quality, blocks female slot-stealing).
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch
import yaml
from scipy.ndimage import uniform_filter1d
from scipy.signal import resample_poly, stft
from audio_separator.separator.roformer.roformer_loader import RoformerLoader


def emit(obj: dict) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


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
    arr = y.squeeze(0).float().cpu().numpy()
    if arr.ndim == 2:
        arr = arr[None, :, :]
    return arr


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
        emit({"stage": "probe", "progress": round(0.03 + 0.05 * (i + 1) / max(1, len(starts)), 4)})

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


def demix_roformer(model, audio_ch_t: np.ndarray, chunk_size: int, num_overlap: int, device: str,
                   prog_start: float, prog_end: float, label: str):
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

        prog = prog_start + (prog_end - prog_start) * (idx + 1) / total_chunks
        emit({"stage": "running", "label": label, "progress": round(prog, 4), "done": idx + 1, "total": total_chunks})

    out /= np.maximum(counter, 1e-8)[None, None, :]
    if border > 0:
        out = out[:, :, border:-border]
    return out[:, :, :N]


def load_duet_pit_model(ckpt_path: str, cfg_path: str, device: str):
    """Load MelBandRoformer-Duet (works around audio_separator ignoring mlp_expansion_factor in MaskEstimator)."""
    from audio_separator.separator.uvr_lib_v5.roformer.mel_band_roformer import MelBandRoformer, MaskEstimator

    with open(cfg_path, "r", encoding="utf-8") as fh:
        cfg = yaml.load(fh, Loader=yaml.FullLoader)
    m_args = dict(cfg["model"])
    m_args["use_torch_checkpoint"] = False
    model = MelBandRoformer(**m_args)
    exp = int(m_args.get("mlp_expansion_factor", 4))
    if exp != 4:
        dim_inputs = tuple(2 * int(f) * model.audio_channels for f in model.num_freqs_per_band.tolist())
        model.mask_estimators = torch.nn.ModuleList([
            MaskEstimator(
                dim=int(m_args["dim"]),
                dim_inputs=dim_inputs,
                depth=int(m_args.get("mask_estimator_depth", 1)),
                mlp_expansion_factor=exp,
            )
            for _ in range(int(m_args.get("num_stems", 2)))
        ])
    sd = torch.load(ckpt_path, map_location="cpu", weights_only=True)
    if isinstance(sd, dict) and "state_dict" in sd:
        sd = sd["state_dict"]
    model.load_state_dict(sd, strict=True)
    return model.to(device).eval(), cfg


def unscramble_chunk_spectral_viterbi(s0: np.ndarray, s1: np.ndarray,
                                      rm: np.ndarray, rf: np.ndarray,
                                      sr: int, switch_cost: float = 3.5):
    """Phase-invariant sub-chunk STFT-magnitude 2-state Viterbi PIT alignment against (rm, rf)."""
    L = s0.shape[1]
    nperseg = 2048
    noverlap = 1024  # ~23.2ms hop at 44.1kHz

    def mag(x):
        mono = np.mean(x, axis=0)
        _, _, Z = stft(mono, fs=sr, nperseg=nperseg, noverlap=noverlap, boundary="zeros", padded=True)
        return np.abs(Z[4:210, :]).astype(np.float64)

    M0, M1 = mag(s0), mag(s1)
    MR, FR = mag(rm), mag(rf)
    T = min(M0.shape[1], M1.shape[1], MR.shape[1], FR.shape[1])
    M0, M1, MR, FR = M0[:, :T], M1[:, :T], MR[:, :T], FR[:, :T]

    L0 = np.log1p(M0 * 20.0)
    L1 = np.log1p(M1 * 20.0)
    LM = np.log1p(MR * 20.0)
    LF = np.log1p(FR * 20.0)

    straight = np.sum(L0 * LM + L1 * LF, axis=0)
    swapped = np.sum(L1 * LM + L0 * LF, axis=0)

    energy_rms = np.sqrt(np.mean(MR ** 2 + FR ** 2, axis=0) + 1e-12)
    active = np.clip((20.0 * np.log10(energy_rms) + 52.0) / 14.0, 0.0, 1.0)
    score = (straight - swapped) / (np.maximum(straight, swapped) + 1e-6) * active

    c0 = np.maximum(0.0, -score)
    c1 = np.maximum(0.0, score)

    dp = np.zeros((T, 2), dtype=np.float64)
    back = np.zeros((T, 2), dtype=np.int32)
    dp[0, 0], dp[0, 1] = c0[0], c1[0]
    for t in range(1, T):
        pen = switch_cost * (0.25 if active[t] < 0.2 else 1.0)
        for s in (0, 1):
            stay = dp[t - 1, s]
            sw = dp[t - 1, 1 - s] + pen
            if stay <= sw:
                dp[t, s] = stay + (c0[t] if s == 0 else c1[t])
                back[t, s] = s
            else:
                dp[t, s] = sw + (c0[t] if s == 0 else c1[t])
                back[t, s] = 1 - s

    states = np.zeros(T, dtype=np.float32)
    cur = int(np.argmin(dp[-1]))
    states[-1] = cur
    for t in range(T - 2, -1, -1):
        cur = int(back[t + 1, cur])
        states[t] = cur

    t_f = np.linspace(0.0, L - 1, T)
    alpha = np.interp(np.arange(L, dtype=np.float64), t_f, states).astype(np.float32)
    fade = max(1, int(round(sr * 0.060)))
    alpha = uniform_filter1d(alpha, size=fade, mode="nearest")[None, :]

    m_out = (1.0 - alpha) * s0 + alpha * s1
    f_out = alpha * s0 + (1.0 - alpha) * s1
    return m_out, f_out


def demix_pit_v2(model, audio_ch_t: np.ndarray, ref_male_ch_t: np.ndarray, ref_female_ch_t: np.ndarray,
                 chunk_size: int, num_overlap: int, sr: int, device: str,
                 prog_start: float, prog_end: float, label: str):
    """Overlap-add PIT Duet RoFormer with sub-chunk spectral Viterbi unscrambling."""
    C, N = audio_ch_t.shape
    step = chunk_size // num_overlap
    fade_size = chunk_size // 10
    border = chunk_size - step

    def pad_arr(a):
        return np.pad(a, ((0, 0), (border, border)), mode="reflect") if (N > 2 * border and border > 0) else a

    if not (N > 2 * border and border > 0):
        border = 0
    padded = pad_arr(audio_ch_t)
    ref_m_pad = pad_arr(ref_male_ch_t)
    ref_f_pad = pad_arr(ref_female_ch_t)

    total_len = padded.shape[1]
    window = np.ones(chunk_size, dtype=np.float32)
    if fade_size > 0:
        fade = np.linspace(0.0, 1.0, fade_size, dtype=np.float32)
        window[:fade_size] = fade
        window[-fade_size:] = fade[::-1]

    out = np.zeros((2, C, total_len), dtype=np.float32)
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
        rm = ref_m_pad[:, start:end]
        rf = ref_f_pad[:, start:end]
        orig_len = chunk.shape[1]
        if orig_len < chunk_size:
            mode = "reflect" if orig_len > 1 else "constant"
            chunk = np.pad(chunk, ((0, 0), (0, chunk_size - orig_len)), mode=mode)
            rm = np.pad(rm, ((0, 0), (0, chunk_size - orig_len)), mode=mode)
            rf = np.pad(rf, ((0, 0), (0, chunk_size - orig_len)), mode=mode)

        y = run_chunk(model, chunk, device)
        m_c, f_c = unscramble_chunk_spectral_viterbi(y[0], y[1], rm, rf, sr)

        w = window.copy()
        if start == 0:
            w[:fade_size] = 1.0
        if end >= total_len:
            w[-fade_size:] = 1.0

        valid = min(chunk_size, total_len - start)
        out[0, :, start : start + valid] += m_c[:, :valid] * w[:valid]
        out[1, :, start : start + valid] += f_c[:, :valid] * w[:valid]
        counter[start : start + valid] += w[:valid]

        prog = prog_start + (prog_end - prog_start) * (idx + 1) / total_chunks
        emit({"stage": "running", "label": label, "progress": round(prog, 4), "done": idx + 1, "total": total_chunks})

    out /= np.maximum(counter, 1e-8)[None, None, :]
    if border > 0:
        out = out[:, :, border:-border]
    return out[:, :, :N]


def apply_anti_stealing_gate(e2_m: np.ndarray, e2_f: np.ndarray,
                             ref_m: np.ndarray, ref_f: np.ndarray, sr: int):
    """
    Anchor-guarded asymmetric anti-stealing gate (1D mono arrays):
    - Keeps 100% pure E2 whenever both singers are active (no geometric-mean thinning).
    - Ducks stolen leakage ONLY when anchor is highly confident target singer is silent (<-36 dB)
      while opposite singer dominates (>14 dB margin).
    """
    n = min(len(e2_m), len(e2_f), len(ref_m), len(ref_f))
    hop = max(1, sr // 50)  # 20ms
    nf = (n + hop - 1) // hop
    pad = nf * hop - n

    def fdb(x):
        arr = x[:n].astype(np.float64)
        if pad:
            arr = np.pad(arr, (0, pad))
        rms = np.sqrt(np.mean(arr.reshape(nf, hop) ** 2, axis=1) + 1e-12)
        return 20.0 * np.log10(rms)

    rm_db = fdb(ref_m)
    rf_db = fdb(ref_f)

    m_active = np.clip((rm_db - (-42.0)) / 8.0, 0.0, 1.0)
    f_not_dom = np.clip((22.0 - (rf_db - rm_db)) / 8.0, 0.0, 1.0)
    gm_f = uniform_filter1d(np.maximum(m_active, f_not_dom), size=4, mode="nearest")

    f_active = np.clip((rf_db - (-42.0)) / 8.0, 0.0, 1.0)
    m_not_dom = np.clip((22.0 - (rm_db - rf_db)) / 8.0, 0.0, 1.0)
    gf_f = uniform_filter1d(np.maximum(f_active, m_not_dom), size=4, mode="nearest")

    t_f = (np.arange(nf) + 0.5) * hop
    t_s = np.arange(n, dtype=np.float64)
    gm = np.interp(t_s, t_f, gm_f).astype(np.float32)
    gf = np.interp(t_s, t_f, gf_f).astype(np.float32)

    stolen_to_m = (1.0 - gm) * e2_m[:n]
    stolen_to_f = (1.0 - gf) * e2_f[:n]
    m_clean = gm * e2_m[:n] + 0.7 * stolen_to_f
    f_clean = gf * e2_f[:n] + 0.7 * stolen_to_m
    return np.clip(m_clean, -0.99, 0.99), np.clip(f_clean, -0.99, 0.99)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--rate", type=int, required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--dereverb-model", default="")
    ap.add_argument("--dereverb-config", default="")
    ap.add_argument("--duet-model", default="")
    ap.add_argument("--duet-config", default="")
    ap.add_argument("--overlap", type=int, default=2)
    ap.add_argument("--duet-overlap", type=int, default=4)
    ap.add_argument("--auto-check", action="store_true")
    args = ap.parse_args()

    emit({"stage": "load", "progress": 0.01})
    with open(args.config, "r", encoding="utf-8") as fh:
        cfg = yaml.load(fh, Loader=yaml.FullLoader)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    loader = RoformerLoader()

    vocals = np.fromfile(args.input, dtype=np.float32)
    orig_len = len(vocals)
    if orig_len < 4096:
        emit({"stage": "error", "error": "人声音轨过短，无法进行男女声分离"})
        return 1

    model_sr = int(cfg["audio"].get("sample_rate", 44100))
    vocals_44k = resample_mono(vocals, args.rate, model_sr)
    stereo = np.stack([vocals_44k, vocals_44k], axis=0).astype(np.float32)

    has_dereverb = bool(args.dereverb_model and args.dereverb_config
                        and Path(args.dereverb_model).is_file() and Path(args.dereverb_config).is_file())
    has_duet = bool(args.duet_model and args.duet_config
                    and Path(args.duet_model).is_file() and Path(args.duet_config).is_file())

    chunk_size = int(cfg["audio"]["chunk_size"])
    instruments = cfg["training"]["instruments"]
    male_idx = instruments.index("male")
    female_idx = instruments.index("female")

    # Load gender-aware anchor model (aufr33 / Sucial)
    res = loader.load_model(args.model, cfg, device=device)
    if not res.success:
        emit({"stage": "error", "error": f"加载模型失败：{res.error_message}"})
        return 1
    anchor_model = res.model.to(device).eval()

    base_prog = 0.04
    if args.auto_check:
        is_duet, m_db, f_db, reason = probe_is_duet(anchor_model, stereo, chunk_size, male_idx, female_idx, device)
        if not is_duet:
            emit({"stage": "skipped", "is_duet": False, "male_db": round(m_db, 1), "female_db": round(f_db, 1), "reason": reason})
            return 0
        emit({"stage": "probe", "is_duet": True, "progress": 0.09, "reason": reason})
        base_prog = 0.09

    overlap = max(1, min(4, int(args.overlap)))
    work_stereo = stereo

    # Stage 1: Optional De-reverb (free anchor VRAM temporarily if needed, reload or run on CPU/GPU cleanly)
    if has_dereverb:
        del anchor_model
        if device == "cuda":
            torch.cuda.empty_cache()
        emit({"stage": "load", "progress": base_prog, "label": "正在加载去混响模型…"})
        with open(args.dereverb_config, "r", encoding="utf-8") as fh:
            dv_cfg = yaml.load(fh, Loader=yaml.FullLoader)
        res_dv = loader.load_model(args.dereverb_model, dv_cfg, device=device)
        if not res_dv.success:
            emit({"stage": "error", "error": f"加载去混响模型失败：{res_dv.error_message}"})
            return 1
        dv_model = res_dv.model.to(device).eval()
        dv_end = base_prog + (0.16 if has_duet else 0.28)
        dv_stems = demix_roformer(
            dv_model, stereo, int(dv_cfg["audio"]["chunk_size"]), overlap, device,
            base_prog, dv_end, "第 1/3 步 · 去混响提清人声" if has_duet else "第 1/2 步 · 去混响提清人声",
        )
        dv_insts = dv_cfg["training"]["instruments"]
        dry_idx = 0
        for i, name in enumerate(dv_insts):
            low = str(name).lower()
            if "dry" in low or "noreverb" in low or "no_reverb" in low:
                dry_idx = i
                break
        work_stereo = dv_stems[dry_idx]
        del dv_model
        if device == "cuda":
            torch.cuda.empty_cache()
        base_prog = dv_end

        # Reload anchor model for Stage 2
        res = loader.load_model(args.model, cfg, device=device)
        if not res.success:
            emit({"stage": "error", "error": f"加载男女声锚定模型失败：{res.error_message}"})
            return 1
        anchor_model = res.model.to(device).eval()

    # Stage 2: Gender-Aware Anchor (aufr33 / Sucial)
    anchor_end = (base_prog + 0.18) if has_duet else 0.92
    anchor_label = (
        ("第 2/3 步 · 男女声定位" if has_dereverb else "第 1/2 步 · 男女声定位")
        if has_duet
        else ("第 2/2 步 · 男女声 AI 分离" if has_dereverb else "男女声 AI 分离")
    )
    anchor_stems = demix_roformer(anchor_model, work_stereo, chunk_size, overlap, device, base_prog, anchor_end, anchor_label)
    ref_male_st = anchor_stems[male_idx]
    ref_female_st = anchor_stems[female_idx]
    del anchor_model
    if device == "cuda":
        torch.cuda.empty_cache()

    # Stage 3: Optional Chorus Enhancement (MelBandRoformer-Duet PIT v2 + Anti-Stealing Gate)
    if has_duet:
        emit({"stage": "load", "progress": anchor_end, "label": "正在加载合唱增强模型…"})
        duet_model, duet_cfg = load_duet_pit_model(args.duet_model, args.duet_config, device)
        duet_overlap = max(2, min(6, int(args.duet_overlap)))
        duet_label = "第 3/3 步 · 合唱精细分离" if has_dereverb else "第 2/2 步 · 合唱精细分离"
        e2_stems = demix_pit_v2(
            duet_model, work_stereo, ref_male_st, ref_female_st,
            int(duet_cfg["audio"]["chunk_size"]), duet_overlap, model_sr, device,
            anchor_end, 0.91, duet_label,
        )
        del duet_model
        if device == "cuda":
            torch.cuda.empty_cache()

        ref_m_mono = np.mean(ref_male_st, axis=0)
        ref_f_mono = np.mean(ref_female_st, axis=0)
        e2_m_mono = np.mean(e2_stems[0], axis=0)
        e2_f_mono = np.mean(e2_stems[1], axis=0)
        male_mono, female_mono = apply_anti_stealing_gate(e2_m_mono, e2_f_mono, ref_m_mono, ref_f_mono, model_sr)
    else:
        male_mono = np.mean(ref_male_st, axis=0)
        female_mono = np.mean(ref_female_st, axis=0)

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
