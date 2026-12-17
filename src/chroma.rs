//! Pitch class evidence from the full mix, independent of the vocal stem.
use rustfft::{num_complex::Complex32, FftPlanner};
use std::f32::consts::TAU;

// One row per second, sampled four times to retain short chord changes.
// Windowed spectral maxima avoid counting broad-band attacks as pitched notes.
pub fn extract(
    left: &[f32],
    right: &[f32],
    rate: u32,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<[f32; 12]>, String> {
    let rate = rate as usize;
    let width = rate / 4;
    let n = (width + width / 2).next_power_of_two();
    let fft = FftPlanner::new().plan_fft_forward(n);
    let mut buf = vec![Complex32::default(); n];
    let mut scratch = vec![Complex32::default(); fft.get_inplace_scratch_len()];
    let window: Vec<_> = (0..width)
        .map(|i| 0.5 - 0.5 * (TAU * i as f32 / width as f32).cos())
        .collect();
    let bin = rate as f32 / n as f32;
    let mut peaks = Vec::new();
    let mut rows = vec![[0.; 12]; left.len().div_ceil(rate)];
    for (i, (l, r)) in left.chunks(width).zip(right.chunks(width)).enumerate() {
        if i % 64 == 0 && !progress((i * width) as f32 / left.len() as f32) {
            return Err("分析已取消".into());
        }
        if l.len() < width / 2 {
            break;
        }
        buf.fill(Complex32::default());
        for j in 0..l.len() {
            buf[j].re = (l[j] + r[j]) * 0.5 * window[j];
        }
        fft.process_with_scratch(&mut buf, &mut scratch);
        peaks.clear();
        let mut peak = 0f32;
        for k in (54. / bin) as usize..(1550. / bin) as usize {
            let p = buf[k].norm_sqr();
            let a = buf[k - 1].norm_sqr();
            let b = buf[k + 1].norm_sqr();
            if p <= a || p < b || p < 1e-8 {
                continue;
            }
            let hz = (k as f32 + 0.5 * (b - a) / (2. * p - a - b).max(1e-12)) * bin;
            peak = peak.max(p);
            peaks.push((hz, p));
        }
        if peak < (width as f32 * 0.0001).powi(2) {
            continue;
        }
        let mut frame = [0f32; 12];
        for &(hz, p) in &peaks {
            if p < peak * 0.004 {
                continue;
            }
            let note = 69. + 12. * (hz / 440.).log2();
            let pc = note.round() as usize % 12;
            let strength =
                (p / peak).powf(0.4) * (1. - (note - note.round()).abs()) / (1. + hz / 1100.);
            frame[pc] = frame[pc].max(strength);
        }
        let sum = frame.iter().sum::<f32>().max(0.01);
        for (dst, x) in rows[i * width / rate].iter_mut().zip(frame) {
            *dst += x / sum;
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_chord_changes_and_silence() {
        for rate in [8000, 44100, 48000] {
            let signal: Vec<_> = (0..3 * rate)
                .map(|i| {
                    let t = i as f32 / rate as f32;
                    if i < rate {
                        (TAU * 261.63 * t).sin() + (TAU * 329.63 * t).sin()
                    } else if i < 2 * rate {
                        (TAU * 440. * t).sin()
                    } else {
                        0.
                    }
                })
                .collect();
            let a = extract(&signal, &signal, rate, &mut |_| true).unwrap();
            assert!(a[0][0] > 1.5 && a[0][4] > 1.5 && a[1][9] > 3.8);
            assert_eq!(a[2], [0.; 12]);
            assert!(extract(&signal, &signal, rate, &mut |_| false).is_err());
        }
    }
}
