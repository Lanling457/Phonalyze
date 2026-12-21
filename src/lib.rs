mod chroma;
pub mod mdx;
pub mod pitch;
pub mod separate;

use serde::Serialize;
use std::{path::Path, time::Instant};

#[derive(Serialize)]
struct ResultInfo {
    frames: Vec<pitch::Frame>,
    chroma: Vec<[f32; 12]>,
    hop: f64,
    elapsed_ms: u128,
    has_voice: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    backend: Option<String>,
}

/// The UI sends planar little-endian PCM directly, never base64. Return
/// a 4-byte JSON length, padded JSON and an optional aligned f32 vocal stem.
pub fn process(
    home: &Path,
    mode: &str,
    rate: u32,
    channels: usize,
    bytes: Vec<u8>,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<u8>, String> {
    let start = Instant::now();
    // A cached analysis sends the original channel planes followed by the
    // isolated vocal. Reuse that estimate when upgrading the pitch detector.
    let planes = channels.saturating_add(usize::from(mode == "stem"));
    if !(1..=2).contains(&channels)
        || !(8000..=96000).contains(&rate)
        || bytes.is_empty()
        || !bytes.len().is_multiple_of(4 * planes)
        || bytes.len() > 512 * 1024 * 1024
    {
        return Err("音频为空、格式无效或解码后的音频过长，请分段导入".into());
    }
    let pcm: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    drop(bytes);
    if !pcm.iter().all(|x| x.is_finite()) {
        return Err("音频含有非数值采样".into());
    }
    let (mix, stem) = pcm.split_at(pcm.len() / planes * channels);
    let (left, second) = mix.split_at(mix.len() / channels);
    let right = if channels == 1 { left } else { second };
    let split = if matches!(mode, "dry" | "stem") {
        0.0
    } else {
        0.8
    };
    let mut on_stem = |p: f32| progress(p * split);
    let signal = match mode {
        "dsp" => separate::separate(left, right, rate, &mut on_stem)?,
        "stem" => stem.to_vec(),
        "mdx" if rate == 44100 => mdx::separate(home, left, right, &mut on_stem)?,
        "dry" => left.iter().zip(right).map(|(l, r)| (l + r) * 0.5).collect(),
        _ => return Err("不支持的分析模式或采样率".into()),
    };
    let frames = if mode != "dry" {
        pitch::vocals(&signal, left, right, rate, &mut |v| {
            progress(split + v * (0.94 - split))
        })?
    } else {
        pitch::analyze(&signal, rate, &mut |v| progress(0.94 * v))?
    };
    let chroma = chroma::extract(left, right, rate, &mut |v| progress(0.94 + 0.06 * v))?;
    if !progress(1.) {
        return Err("分析已取消".into());
    }
    let info = ResultInfo {
        chroma,
        frames,
        hop: pitch::HOP,
        elapsed_ms: start.elapsed().as_millis(),
        has_voice: mode != "dry",
        backend: if mode == "mdx" {
            let b = mdx::last_backend();
            (!b.is_empty()).then(|| b.to_owned())
        } else {
            None
        },
    };
    let mut out = vec![0; 4];
    serde_json::to_writer(&mut out, &info).map_err(|e| e.to_string())?;
    while !out.len().is_multiple_of(4) {
        out.push(b' ')
    }
    let len = (out.len() - 4) as u32;
    out[..4].copy_from_slice(&len.to_le_bytes());
    if info.has_voice {
        out.reserve(signal.len() * 4);
        for v in signal {
            out.extend_from_slice(&v.to_le_bytes())
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transport() {
        let input: Vec<u8> = (0..44100)
            .flat_map(|i| {
                (i as f32 * 440. * std::f32::consts::TAU / 44100.)
                    .sin()
                    .to_le_bytes()
            })
            .collect();
        for mode in ["dry", "dsp"] {
            let stereo = [input.clone(), input.clone()].concat();
            let result = process(Path::new("."), mode, 44100, 2, stereo, &mut |_| true).unwrap();
            let n = u32::from_le_bytes(result[..4].try_into().unwrap()) as usize;
            assert_eq!(n % 4, 0);
            let info: serde_json::Value = serde_json::from_slice(&result[4..4 + n]).unwrap();
            assert_eq!(info["frames"].as_array().unwrap().len(), 63);
            assert_eq!(
                result.len() - 4 - n,
                if mode == "dry" { 0 } else { input.len() }
            );
        }
        for input in [vec![], vec![1, 2], f32::NAN.to_le_bytes().to_vec()] {
            assert!(process(Path::new("."), "dry", 44100, 1, input, &mut |_| true).is_err());
        }
    }
}
