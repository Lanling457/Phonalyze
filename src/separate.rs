//! CPU-only, model-free estimate of a centred vocal. All masks are real and
//! use the phase of the original mid channel. This is a heuristic: a centred
//! melodic instrument can pass through, especially in a mono recording.

use rayon::prelude::*;
use rustfft::{num_complex::Complex32 as Complex, Fft, FftPlanner};
use std::f32::consts::TAU;

const OVERLAP: usize = 8;
const BLOCK: usize = 192;
const BANDS: usize = 32;
const EPS: f32 = 1e-15;

struct Frame {
    mid: Vec<Complex>,
    magnitude: Vec<f32>,
    centre: Vec<f32>,
    descriptor: [f32; BANDS],
}

struct Analysis {
    window: Vec<f32>,
    hop: usize,
    bin_hz: f32,
    bands: Vec<usize>,
    passband: Vec<f32>,
    radius: usize,
}

fn ramp(x: f32) -> f32 {
    x.clamp(0.0, 1.0)
}

impl Analysis {
    fn new(rate: u32) -> Self {
        let n = (rate as usize / 16).next_power_of_two();
        let hop = n / OVERLAP;
        let bin_hz = rate as f32 / n as f32;
        let bins = (n / 2).min((10_000. / bin_hz).ceil() as usize);
        let mut bands = Vec::with_capacity(bins);
        let mut passband = Vec::with_capacity(bins);
        for k in 0..bins {
            let hz = k as f32 * bin_hz;
            bands.push((((1. + hz / 80.).ln() * 6.6) as usize).min(BANDS - 1));
            // Allow low male fundamentals but favour upper harmonics over bass.
            let low = ramp((hz - 53.) / 39.) * (0.41 + 0.59 * ramp((hz - 90.) / 75.));
            passband.push(low * ramp((10_000. - hz) / 3600.));
        }
        Self {
            window: (0..n)
                .map(|i| 0.5 - 0.5 * (TAU * i as f32 / n as f32).cos())
                .collect(),
            hop,
            bin_hz,
            bands,
            passband,
            radius: (7.5 * rate as f32 / hop as f32).round() as usize,
        }
    }

    fn analyse(
        &self,
        left: &[f32],
        right: &[f32],
        t: usize,
        fft: &dyn Fft<f32>,
        work: &mut [Complex],
    ) -> Frame {
        let n = self.window.len();
        let (data, scratch) = work.split_at_mut(n);
        data.fill(Complex::default());
        let end = (t + 1) * self.hop;
        let lo = end.saturating_sub(n);
        let hi = end.min(left.len());
        // Pack mid and side into one complex transform of two real signals.
        for i in lo..hi {
            let j = n + i - end;
            let z = Complex::new(left[i] + right[i], left[i] - right[i]);
            data[j] = z * (0.5 * self.window[j]);
        }
        fft.process_with_scratch(data, scratch);
        let bins = self.bands.len();
        let mut frame = Frame {
            mid: Vec::with_capacity(bins),
            magnitude: Vec::with_capacity(bins),
            centre: Vec::with_capacity(bins),
            descriptor: [0.; BANDS],
        };
        for k in 0..bins {
            let a = data[k];
            let b = data[(n - k) % n].conj();
            let mid = (a + b) * 0.5;
            let mid_power = mid.norm_sqr();
            let side_power = (a - b).norm_sqr() * 0.25;
            let centre = mid_power / (mid_power + 6.0 * side_power + EPS);
            frame.mid.push(mid);
            frame.centre.push(centre);
            frame.magnitude.push(mid_power.sqrt() * centre);
            // Match accompaniment using stereo width, bass and coarse timbre.
            // Downweight the region where the vocal would otherwise match itself.
            let band = self.bands[k];
            let weight = if (7..=23).contains(&band) { 0.12 } else { 1. };
            frame.descriptor[band] += weight * mid_power + 2. * side_power;
        }
        let mut norm = EPS;
        for v in &mut frame.descriptor {
            *v = v.sqrt().sqrt();
            norm += *v * *v;
        }
        let scale = norm.sqrt().recip();
        for v in &mut frame.descriptor {
            *v *= scale;
        }
        frame
    }
}

// Five non-local matches, separated in time so that one sustained note
// cannot account for all five votes for the repeating background.
fn neighbours(frames: &[Frame], t: usize, radius: usize) -> Option<[usize; 5]> {
    let mut best = [(0.54, 0usize); 5];
    let range = t.saturating_sub(radius)..(t + radius + 1).min(frames.len());
    for i in range.step_by(3) {
        if i.abs_diff(t) < radius / 10 {
            continue;
        }
        let score: f32 = frames[t]
            .descriptor
            .iter()
            .zip(&frames[i].descriptor)
            .map(|(x, y)| x * y)
            .sum();
        if score <= best[4].0 {
            continue;
        }
        let mut at = best
            .iter()
            .position(|&(s, j)| s > 0.54 && i.abs_diff(j) < radius / 20)
            .unwrap_or(4);
        if score <= best[at].0 {
            continue;
        }
        while at > 0 && score > best[at - 1].0 {
            best[at] = best[at - 1];
            at -= 1;
        }
        best[at] = (score, i);
    }
    (best[4].0 > 0.54).then(|| best.map(|(_, j)| j))
}

fn median([a, b, c, d, e]: [f32; 5]) -> f32 {
    let lower = a.min(b).max(c.min(d));
    let upper = a.max(b).min(c.max(d));
    lower.min(upper).max(e.min(lower.max(upper)))
}

#[derive(Clone, Copy)]
struct Peak {
    bin: f32,
    weight: f32,
}

/// Look for one stack of partials, allowing a weak or missing fundamental.
/// Pitch is used to shape the mask only; no signal is resynthesized.
fn lead(magnitude: &[f32], salience: &[f32], bin_hz: f32) -> Option<f32> {
    let mut peaks = Vec::new();
    let end = (magnitude.len() - 1).min((4600. / bin_hz) as usize);
    for k in 2..end {
        let a = magnitude[k - 1];
        let b = magnitude[k];
        let c = magnitude[k + 1];
        if b < a || b <= c || b < 1e-6 {
            continue;
        }
        // Hann-windowed sinusoid, interpolated to a fraction of a bin.
        let bin = k as f32 + 2. * (c - a) / (a + 2. * b + c);
        peaks.push(Peak {
            bin,
            weight: b.sqrt() * salience[k],
        });
    }
    if peaks.len() > 20 {
        peaks.select_nth_unstable_by(20, |a, b| b.weight.total_cmp(&a.weight));
        peaks.truncate(20);
    }
    let mut best = 0.;
    let mut pitch = None;
    for peak in &peaks {
        for divisor in 1..=4 {
            let root = peak.bin / divisor as f32;
            let hz = root * bin_hz;
            if !(76.0..=1150.).contains(&hz) {
                continue;
            }
            let mut used = 0u32;
            let mut score = 0.;
            for p in &peaks {
                let h = (p.bin / root).round();
                if !(1.0..=16.).contains(&h) {
                    continue;
                }
                let bit = 1 << (h as u32);
                let tolerance = (0.85 + 0.014 * p.bin).min(0.27 * root);
                let error = (p.bin - h * root).abs() / tolerance;
                if error < 1. && used & bit == 0 {
                    score += p.weight * (1. - 0.7 * error * error) / (0.85 + 0.15 * h);
                    used |= bit;
                }
            }
            if used & 2 == 0 {
                if used.count_ones() < 2 || used & 0xaaaa == 0 {
                    continue;
                }
                score *= 0.78;
            }
            score *= 0.52 + 0.48 * ramp((hz - 76.) / 95.);
            if score > best {
                best = score;
                pitch = Some(root);
            }
        }
    }
    pitch
}

// A narrow, nearly sinusoidal melody in a mono mix can resemble a vocal.
// Give it less priority when there is very little upper-harmonic energy.
// Bypass that penalty for a lone clean tone or strong stereo separation.
fn support(frame: &Frame, pitch: f32, bin_hz: f32) -> f32 {
    let mut band = EPS;
    let mut upper = 0.;
    let mut side = 0.;
    let mut fundamental = 0.;
    for (k, &m) in frame.magnitude.iter().enumerate() {
        let bin = k as f32;
        let hz = bin * bin_hz;
        if (80.0..=4000.).contains(&hz) {
            let power = m * m;
            band += power;
            upper += power * ramp((hz - 1.28 * pitch * bin_hz) / 100.);
            side += (frame.mid[k].norm_sqr() - power).max(0.);
            if (bin - pitch).abs() < 2.1 {
                fundamental += power;
            }
        }
    }
    let partials = ramp(((upper / band).sqrt() - 0.18) / 0.4);
    let isolated = ramp((fundamental / band - 0.95) * 25.);
    partials.max(isolated).max(ramp(3. * side / band))
}

fn mask(frames: &[Frame], t: usize, analysis: &Analysis) -> Vec<f32> {
    let frame = &frames[t];
    let mag = &frame.magnitude;
    let matches = neighbours(frames, t, analysis.radius);
    let last = mag.len() - 1;
    let times = [
        t.saturating_sub(5),
        t.saturating_sub(2),
        t,
        (t + 2).min(frames.len() - 1),
        (t + 5).min(frames.len() - 1),
    ];
    let mut evidence = Vec::with_capacity(mag.len());
    let mut salience = Vec::with_capacity(mag.len());
    for k in 0..mag.len() {
        // Horizontal ridges favour sustained notes. Vertical ridges are
        // short, broadband attacks such as drum hits.
        let h = median(times.map(|i| frames[i].magnitude[k])) + 0.16 * mag[k];
        let v = median([
            mag[k.saturating_sub(7)],
            mag[k.saturating_sub(3)],
            mag[k],
            mag[(k + 3).min(last)],
            mag[(k + 7).min(last)],
        ]);
        let sustain = h * h / (h * h + 2.3 * v * v + EPS);
        let novel = if let Some(other) = matches {
            let bg = median(other.map(|i| frames[i].magnitude[k]));
            let fg = (mag[k] - 0.8 * bg).max(0.);
            fg * fg / (fg * fg + 0.75 * bg * bg + EPS)
        } else {
            1.
        };
        let fresh = 0.23 + 0.77 * novel;
        evidence.push((sustain, fresh));
        salience.push(fresh * (0.2 + 0.8 * sustain));
    }
    let pitch = lead(mag, &salience, analysis.bin_hz);
    let support = pitch.map_or(0., |root| support(frame, root, analysis.bin_hz));
    for k in 0..mag.len() {
        let bin = k as f32;
        let harmonic = if let Some(root) = pitch {
            let nearest = (bin / root).round().max(1.);
            let width = (1.8 + 0.012 * bin).min(root * 0.28);
            let delta = (bin - nearest * root) / width;
            1. / (1. + delta.powi(4))
        } else {
            0.
        };
        // Keep air and consonants in the upper bands, and let a strong
        // harmonic stack survive even over a sustained accompaniment.
        let (tonal, fresh) = evidence[k];
        let hz = bin * analysis.bin_hz;
        let body = ramp((hz - 360.) / 350.);
        let air = ramp((hz - 2700.) / 2400.);
        let ridge = (0.21 + 0.16 * body + 0.29 * air) * salience[k] + 0.22 * body * fresh;
        let gate = support + (1. - support) * (0.25 + 0.55 * body);
        let voice = (0.41 + 0.59 * tonal) * (0.70 + 0.30 * fresh) * gate;
        let gain = ridge + harmonic * (voice - ridge);
        salience[k] = gain * frame.centre[k] * analysis.passband[k];
    }
    salience
}

/// Estimate a mono vocal stem aligned to the input. For mono pass the same
/// slice twice. Subtract this stem from each original channel for the backing.
pub fn separate(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<f32>, String> {
    if left.len() != right.len() || !(4000..=384000).contains(&sample_rate) {
        return Err("左右声道长度不同或采样率无效".into());
    }
    if !progress(0.) {
        return Err("已取消分离".into());
    }
    let a = Analysis::new(sample_rate);
    let n = a.window.len();
    let mut planner = FftPlanner::<f32>::new();
    let forward = planner.plan_fft_forward(n);
    let inverse = planner.plan_fft_inverse(n);
    let count = left.len().div_ceil(a.hop) + OVERLAP - 1;
    let mut output = vec![0.; left.len()];
    let mut frames = Vec::new();
    let mut first = 0;
    // Bound spectral storage by the neighbourhood, independent of song length.
    for start in (0..count).step_by(BLOCK) {
        let end = (start + BLOCK).min(count);
        let lo = start.saturating_sub(a.radius + 1);
        let hi = (end + a.radius + 1).min(count);
        frames.drain(..lo - first);
        first = lo;
        let next: Vec<_> = (lo + frames.len()..hi)
            .into_par_iter()
            .map_init(
                || vec![Complex::default(); n + forward.get_inplace_scratch_len()],
                |work, t| a.analyse(left, right, t, &*forward, work),
            )
            .collect();
        frames.extend(next);
        let from = start.saturating_sub(1);
        let until = (end + 1).min(count);
        let masks: Vec<_> = (from..until)
            .into_par_iter()
            .map(|i| mask(&frames, i - lo, &a))
            .collect();
        let waves: Vec<_> = (start..end)
            .into_par_iter()
            .map_init(
                || vec![Complex::default(); n + inverse.get_inplace_scratch_len()],
                |work, t| {
                    let (data, scratch) = work.split_at_mut(n);
                    data.fill(Complex::default());
                    let mid = &frames[t - lo].mid;
                    let cur = &masks[t - from];
                    let prev = &masks[(t - from).saturating_sub(1)];
                    let next = &masks[(t - from + 1).min(masks.len() - 1)];
                    // Smooth the gain only. Conjugate symmetry yields a real frame.
                    for k in 1..mid.len() - 1 {
                        let gain = 0.50 * cur[k]
                            + 0.18 * (prev[k] + next[k])
                            + 0.07 * (cur[k - 1] + cur[k + 1]);
                        data[k] = mid[k] * gain;
                        data[n - k] = data[k].conj();
                    }
                    inverse.process_with_scratch(data, scratch);
                    // Periodic Hann analysis and synthesis with eightfold overlap
                    // has a constant squared-window sum of 3, including the ends.
                    let scale = 1. / (3. * n as f32);
                    data.iter()
                        .zip(&a.window)
                        .map(|(z, w)| z.re * w * scale)
                        .collect::<Vec<_>>()
                },
            )
            .collect();
        for (index, wave) in waves.iter().enumerate() {
            let finish = (start + index + 1) * a.hop;
            for i in finish.saturating_sub(n)..finish.min(output.len()) {
                output[i] += wave[i + n - finish];
            }
        }
        if !progress(end as f32 / count as f32) {
            return Err("已取消分离".into());
        }
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn energy(samples: &[f32]) -> f32 {
        samples.iter().map(|x| x * x).sum()
    }

    fn quality(target: &[f32], signal: &[f32]) -> f32 {
        let error: f32 = target
            .iter()
            .zip(signal)
            .map(|(x, y)| (x - y).powi(2))
            .sum();
        10. * (energy(target) / error.max(EPS)).log10()
    }

    #[test]
    fn rejects_invalid_input_and_honours_cancellation() {
        assert!(separate(&[], &[0.], 44100, &mut |_| true).is_err());
        assert!(separate(&[], &[], 0, &mut |_| true).is_err());
        assert!(separate(&[], &[], 48000, &mut |_| false).is_err());
        let silent = vec![0.; 48000 * 3];
        let mut calls = 0;
        let result = separate(&silent, &silent, 48000, &mut |p| {
            calls += 1;
            p == 0.
        });
        assert!(result.is_err());
        assert_eq!(calls, 2);
    }

    #[test]
    fn silence_preserves_exact_length_and_endpoints() {
        for n in [0, 1, 8193] {
            let input = vec![0.; n];
            let mut points = Vec::new();
            let stem = separate(&input, &input, 44100, &mut |p| {
                points.push(p);
                true
            })
            .unwrap();
            assert_eq!(input, stem);
            assert_eq!(points.first(), Some(&0.));
            assert_eq!(points.last(), Some(&1.));
            assert!(points.windows(2).all(|w| w[0] <= w[1]));
        }
    }

    #[test]
    fn preserves_centre_phase_rejects_panned_instruments() {
        let rate = 48000u32;
        let mut left = Vec::new();
        let mut right = Vec::new();
        let mut voice = Vec::new();
        for i in 0..rate * 2 {
            let t = TAU * i as f32 / rate as f32;
            let pitch = 292. * t + 0.58 * (5. * t).sin();
            let v = 0.21 * pitch.sin() + 0.09 * (pitch * 2.).sin() + 0.06 * (pitch * 3.).sin();
            left.push(v + 0.45 * (430. * t).sin());
            right.push(v + 0.45 * (740. * t).sin());
            voice.push(v);
        }
        let stem = separate(&left, &right, rate, &mut |_| true).unwrap();
        let sdr = quality(&voice, &stem);
        assert!(sdr > 14., "centre reconstruction {sdr} dB");
    }

    #[test]
    fn mono_repeating_chord_and_percussion() {
        let rate = 44100u32;
        let mut mix = Vec::new();
        let mut voice = Vec::new();
        let mut phase = 0f32;
        let mut seed = 7u32;
        for i in 0..rate * 10 + 73 {
            let seconds = i as f32 / rate as f32;
            let t = TAU * seconds;
            let note =
                [230., 310., 282., 375., 258., 337., 288., 307.][(seconds * 1.75) as usize % 8];
            phase = (phase + TAU / rate as f32 * (note + 2.5 * (5. * t).sin())) % TAU;
            let v = 0.16 * phase.sin() + 0.09 * (phase * 2.).sin() + 0.07 * (phase * 3.).sin();
            let chord = 0.22 * (147. * t).sin() + 0.11 * (185. * t).sin() + 0.15 * (220. * t).sin();
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let hit =
                (seed as i32 as f32 / i32::MAX as f32) * 0.35 * (-42. * (seconds % 0.5)).exp();
            voice.push(v);
            mix.push(v + chord + hit);
        }
        let stem = separate(&mix, &mix, rate, &mut |_| true).unwrap();
        let before = quality(&voice, &mix);
        let after = quality(&voice, &stem);
        assert_eq!(stem.len(), mix.len());
        assert!(
            after > before + 7.,
            "mixture {before} dB, estimate {after} dB"
        );
    }
}
