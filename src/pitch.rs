//! Offline predominant melody tracking. All frequencies stay continuous until
//! display/export. A silent frame keeps its timestamp and has zero Hz.
use rayon::prelude::*;
use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use serde::Serialize;
use std::{
    borrow::Cow,
    f32::consts::{PI, TAU},
    sync::{Arc, OnceLock},
};

const HOP_MS: usize = 16;
const WINDOW_SECS: f64 = 0.060;
pub const HOP: f64 = HOP_MS as f64 / 1000.0;
const MIN_HZ: f32 = 58.0;
const MAX_HZ: f32 = 1250.0;
const HARMONICS: [f32; 11] = [0., 1., 0.82, 0.7, 0.57, 0.48, 0.41, 0.36, 0.32, 0.28, 0.25];
const BLOCK: usize = 128;
const WORKERS: usize = 4;
const CHOICES: usize = 6;

#[derive(Debug, Serialize, Clone, Copy, Default)]
pub struct Frame {
    pub time: f64,
    pub hz: f32,
    pub confidence: f32,
}

// Share a bounded pool across files. Short recordings and single-core hosts
// can run directly on the caller's analysis thread.
fn pool() -> Option<&'static rayon::ThreadPool> {
    static POOL: OnceLock<Option<rayon::ThreadPool>> = OnceLock::new();
    POOL.get_or_init(|| {
        let cores = std::thread::available_parallelism().ok()?.get();
        if cores <= 2 {
            return None;
        }
        rayon::ThreadPoolBuilder::new()
            .num_threads((cores - 1).min(WORKERS))
            .thread_name(|i| format!("pitch-{i}"))
            .build()
            .ok()
    })
    .as_ref()
}

struct Plan {
    step: usize,
    rate: f64,
    taps: Vec<f32>,
    window: Vec<f32>,
    fft: Arc<dyn Fft<f32>>,
}

impl Plan {
    fn new(sample_rate: u32) -> Self {
        let step = ((sample_rate as f64 / 10000.).round() as usize).max(1);
        let rate = sample_rate as f64 / step as f64;
        // Low pass before decimation to keep high partials out of the F0 band.
        // The final zero tap of the windowed sinc can be omitted.
        let half = (step * 4) as i32;
        let mut taps: Vec<_> = (-half..half)
            .map(|i| {
                let x = PI * i as f32 / step as f32;
                let sinc = if i == 0 {
                    1.
                } else {
                    (0.86 * x).sin() / (0.86 * x)
                };
                sinc * (1. + (0.25 * x).cos())
            })
            .collect();
        let gain = taps.iter().sum::<f32>();
        for tap in &mut taps {
            *tap /= gain;
        }
        let n = (WINDOW_SECS * rate).round() as usize;
        let window = (0..n)
            .map(|i| 0.5 - 0.5 * (TAU * i as f32 / n as f32).cos())
            .collect();
        let size = (n + n.div_ceil(2)).next_power_of_two();
        let fft = FftPlanner::new().plan_fft_forward(size);
        Self {
            step,
            rate,
            taps,
            window,
            fft,
        }
    }

    fn decimate<'a>(&self, input: &'a [f32], start: usize, end: usize) -> Cow<'a, [f32]> {
        if self.step == 1 {
            return Cow::Borrowed(&input[start..end]);
        }
        let half = self.taps.len() / 2;
        let output = (start..end)
            .map(|i| {
                let center = i * self.step;
                let samples = &input[center.saturating_sub(half)..(center + half).min(input.len())];
                let taps = &self.taps[half.saturating_sub(center)..];
                samples.iter().zip(taps).map(|(x, h)| x * h).sum()
            })
            .collect();
        Cow::Owned(output)
    }

    // Each block owns its overlapping PCM margin and reuses a single workspace.
    // All positions use the original timeline, including at block boundaries.
    fn block(&self, samples: &[f32], first: usize, rows: &mut [Row]) {
        let n = samples.len().div_ceil(self.step);
        let len = self.window.len().min(n);
        let start = |i: usize| {
            let center = (i as f64 * HOP * self.rate).round() as usize;
            center.saturating_sub(len / 2).min(n - len)
        };
        let left = start(first);
        let right = start(first + rows.len() - 1) + len;
        let signal = self.decimate(samples, left, right);
        let mut work = Workspace::new(self);
        for (i, row) in rows.iter_mut().enumerate() {
            let offset = start(first + i) - left;
            work.measure(self, &signal[offset..offset + len], row);
        }
    }
}

struct Peak {
    hz: f32,
    energy: f32,
    weight: f32,
}

#[derive(Clone, Copy, Default)]
struct Candidate {
    hz: f32,
    confidence: f32,
    score: f32,
    prev: u8,
    octave_support: bool,
}

#[derive(Clone, Default)]
struct Row {
    choices: [Candidate; CHOICES],
    len: usize,
    vocal: bool,
}

struct Workspace {
    fft: Vec<Complex32>,
    scratch: Vec<Complex32>,
    power: Vec<f32>,
    peaks: Vec<Peak>,
    candidates: Vec<Candidate>,
}

impl Workspace {
    fn new(plan: &Plan) -> Self {
        let n = plan.fft.len();
        Self {
            fft: vec![Complex32::default(); n],
            scratch: vec![Complex32::default(); plan.fft.get_inplace_scratch_len()],
            power: vec![0.; n / 2],
            peaks: Vec::with_capacity(n / 4),
            candidates: Vec::with_capacity(48),
        }
    }

    fn measure(&mut self, plan: &Plan, samples: &[f32], row: &mut Row) {
        let mean = samples.iter().sum::<f32>() / samples.len() as f32;
        let mut energy = 0.;
        self.fft.fill(Complex32::default());
        for ((z, x), w) in self.fft.iter_mut().zip(samples).zip(&plan.window) {
            z.re = (x - mean) * w;
            energy += z.re * z.re;
        }
        if !energy.is_finite() || energy < plan.window.len() as f32 * 3e-8 {
            return;
        }
        plan.fft
            .process_with_scratch(&mut self.fft, &mut self.scratch);

        let bin = plan.rate as f32 / self.fft.len() as f32;
        let first = (MIN_HZ / bin) as usize;
        let last = ((0.43 * plan.rate as f32).min(4200.) / bin) as usize;
        let mut total = 0.;
        for i in first - 1..=last + 1 {
            self.power[i] = self.fft[i].norm_sqr();
            total += self.power[i];
        }
        // Peak height for a single sinusoid under a Hann window.
        let unit = total * 2. * plan.window.len() as f32 / (3. * self.fft.len() as f32);
        if unit < 1e-8 || !unit.is_finite() {
            return;
        }
        self.peaks.clear();
        for i in first..=last {
            let p = self.power[i];
            if p < unit * 0.001 || p < self.power[i - 1] || p <= self.power[i + 1] {
                continue;
            }
            // Sub-bin interpolation of a parabola in log power.
            let left = ((self.power[i - 1] + 1e-24) / p).ln();
            let right = ((self.power[i + 1] + 1e-24) / p).ln();
            let offset = 0.5 * (left - right) / (left + right).min(-f32::EPSILON);
            let hz = (i as f32 + offset) * bin;
            if hz < MIN_HZ - 1. {
                continue;
            }
            let energy = (p * (0.25 * (right - left) * offset).exp() / unit).min(1.);
            self.peaks.push(Peak {
                hz,
                energy,
                weight: 0.,
            });
        }
        self.peaks
            .sort_unstable_by(|a, b| b.energy.total_cmp(&a.energy));
        if self.peaks.is_empty() || self.peaks[0].energy < 0.08 {
            return;
        }
        self.peaks.truncate(24);
        for peak in &mut self.peaks {
            peak.weight = peak.energy.powf(0.4);
        }
        self.candidates.clear();
        for p in self.peaks.iter().take(12) {
            for divisor in 1..=4 {
                let root = p.hz / divisor as f32;
                if !(MIN_HZ..=MAX_HZ).contains(&root) {
                    continue;
                }
                let Some(candidate) = evaluate(root, &self.peaks, row.vocal) else {
                    continue;
                };
                let hz = candidate.hz;
                if let Some(old) = self
                    .candidates
                    .iter_mut()
                    .find(|c| (c.hz - hz).abs() < 0.012 * hz)
                {
                    if candidate.score > old.score {
                        *old = candidate;
                    }
                } else {
                    self.candidates.push(candidate);
                }
            }
        }
        self.candidates
            .sort_unstable_by(|a, b| b.score.total_cmp(&a.score));
        row.len = self.candidates.len().min(CHOICES);
        row.choices[..row.len].copy_from_slice(&self.candidates[..row.len]);
    }
}

// Match at most one peak per harmonic and use the partials to refine F0.
fn evaluate(root: f32, peaks: &[Peak], vocal: bool) -> Option<Candidate> {
    let mut mask = 0u16;
    let mut odd = 0.;
    let mut second = 0.;
    let mut third = 0.;
    let mut fourth = 0.;
    let mut fifth = 0.;
    let mut upper_thirds = 0.;
    let (mut score, mut explained, mut weight, mut weighted_hz) = (0., 0., 0., 0.);
    for p in peaks {
        let h = (p.hz / root + 0.5) as usize;
        if h == 0 || h >= HARMONICS.len() || mask & (1 << h) != 0 {
            continue;
        }
        let err = (p.hz - h as f32 * root).abs() / (0.31 * root).min(8. + 0.016 * p.hz);
        if err > 1. {
            continue;
        }
        let fit = 1. - err * err * 0.85;
        if h % 2 == 1 {
            odd += fit * p.energy;
        }
        match h {
            2 => second = fit * p.energy,
            3 => third = fit * p.energy,
            4 => fourth = fit * p.energy,
            5 => fifth = fit * p.energy,
            6 | 9 => upper_thirds += fit * p.energy,
            _ => {}
        }
        mask |= 1 << h;
        score += fit * p.weight * HARMONICS[h];
        explained += fit * p.energy;
        let w = fit * p.energy / (1. + p.hz / 1000.);
        weighted_hz += w * p.hz;
        weight += w * h as f32;
    }
    if explained < 0.15 || (vocal && (explained < 0.32 || mask.count_ones() < 2)) {
        return None;
    }
    // A missing H1 is common on vowel formants. A strong H2 plus a
    // resolved H3 establishes the 3:2 relationship even if H1 is below
    // the peak floor. Pure octave jumps lack that intervening partial.
    let pair = second > 0.15 * explained
        && third > 0.012 * explained
        && mask & 16 != 0
        && odd < 0.5 * explained;
    // A bright vowel can put most of its energy into H4. In that case
    // H2 misses the normal pair threshold, and H2/H4 alone look like a
    // strong note one octave higher. Require the intervening H3 too.
    // Below eight cycles/window, broad neighbouring peaks can fit a
    // fictitious subharmonic of two simultaneous voices.
    let resolved = vocal && root * WINDOW_SECS as f32 >= 8.;
    let bright = resolved
        && fourth > 0.25 * explained
        && second > 0.035 * explained
        && third > 0.009 * explained
        && third < 0.25 * fourth
        && odd < 0.35 * explained;
    // With overlapping voices, H3 can also look like H2 of a note a fifth
    // higher. That higher series cannot explain H2, H4 or H5 of this root.
    // Require independent support on both sides, not just a strong H3.
    let third_series = third > 0.4 * explained
        && second > 0.0015 * third
        && fourth.min(fifth) > 0.003 * third
        && fourth + fifth > 0.02 * third;
    if mask & 2 == 0 {
        // A missing fundamental needs evidence from both odd and even harmonics.
        if mask & 0xAAAA == 0 || mask & 0x5555 == 0 {
            return None;
        }
        if !pair && !third_series && !bright {
            score *= 0.89;
        }
    }
    let hz = weighted_hz / weight;
    // A bass instrument can coincide with a subharmonic of the melody.
    // Only bias toward the vocal range in a mix.
    if bright {
        score *= 1.52;
    } else if resolved
        && third > 0.65 * explained
        && second > 0.005 * third
        && (fourth > 0.0025 * third || (second > 0.01 * third && third > 0.78 * explained))
        && upper_thirds < 0.01 * third
    {
        // A dominant third can survive even after H1 has vanished.
        // Guard against a higher voice with its own harmonic series.
        score *= 1.45;
    } else if pair || third_series {
        score *= 1.32;
    } else if vocal {
        // Weak odd partials distinguish the real fundamental from a dominant
        // second harmonic. Never halve a pitch on even partials alone.
        if mask & 4 != 0
            && odd < 0.5 * explained
            && odd > 0.006 * explained
            && (mask & 2 != 0 || (mask & 0xAAAA).count_ones() >= 2)
        {
            score *= 1.26;
        }
    } else if explained < 0.97 {
        if hz < 170. {
            score *= 0.4 + 0.6 * hz / 170.;
        }
        if peaks[0].hz > root * 1.5 && peaks[0].energy > explained * 0.65 {
            score *= 0.88;
        }
    }
    Some(Candidate {
        hz,
        confidence: ((explained.sqrt() - 0.24) / 0.75).min(1.),
        score,
        prev: 0,
        octave_support: second > 0.025 * explained
            && odd > 0.004 * explained
            && odd < 0.4 * explained
            && third + fourth > 0.015 * explained,
    })
}

fn distance(a: f32, b: f32) -> f32 {
    (12. * (a / b).log2()).abs()
}

// Viterbi in log space. Convert each candidate's local score to a path cost.
// Normalizing the row keeps fine intonation differences meaningful on long tracks.
fn track(rows: &mut [Row]) {
    let mut previous: &[Candidate] = &[];
    for row in rows {
        let reference = row.choices[0].score;
        let current = &mut row.choices[..row.len];
        let mut minimum = f32::INFINITY;
        for c in current.iter_mut() {
            let mut cost = if previous.is_empty() {
                0.
            } else {
                f32::INFINITY
            };
            for (i, p) in previous.iter().enumerate() {
                let jump = (distance(c.hz, p.hz) - 0.15).max(0.);
                let trial = p.score + (0.28 * jump.min(2.) + 0.09 * jump).min(2.);
                if trial < cost {
                    c.prev = i as u8;
                    cost = trial;
                }
            }
            c.score = cost + (reference / c.score).ln();
            minimum = minimum.min(c.score);
        }
        for c in current.iter_mut() {
            c.score -= minimum;
        }
        previous = current;
    }
}

fn trace(rows: &[Row]) -> Vec<Frame> {
    let mut result = vec![Frame::default(); rows.len()];
    let mut best = None;
    for (i, row) in rows.iter().enumerate().rev() {
        let frame = &mut result[i];
        frame.time = i as f64 * HOP;
        if row.len == 0 {
            best = None;
            continue;
        }
        let index = best.unwrap_or_else(|| {
            row.choices[..row.len]
                .iter()
                .position(|c| c.score == 0.)
                .unwrap_or(0)
        });
        let c = row.choices[index];
        frame.hz = c.hz;
        frame.confidence = c.confidence;
        best = Some(c.prev as usize);
    }
    // Remove isolated spikes without flattening intentional vibrato.
    for i in 1..result.len().saturating_sub(1) {
        let (a, b, c) = (result[i - 1], result[i], result[i + 1]);
        if a.hz == 0. && c.hz == 0. {
            result[i].hz = 0.;
            result[i].confidence = 0.;
        } else if a.hz > 0.
            && c.hz > 0.
            && distance(a.hz, c.hz) < 0.8
            && (b.hz == 0. || (distance(a.hz, b.hz) > 1. && distance(c.hz, b.hz) > 1.))
        {
            result[i].hz = (a.hz * c.hz).sqrt();
            result[i].confidence = 0.7 * a.confidence.min(c.confidence);
        }
    }
    result
}

/// Analyze normalized mono PCM. Progress callbacks run on the calling thread.
/// Returning false from any callback cancels the operation.
pub fn analyze(
    samples: &[f32],
    sample_rate: u32,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<Frame>, String> {
    detect(samples, sample_rate, None, progress)
}

pub(crate) fn vocals(
    samples: &[f32],
    left: &[f32],
    right: &[f32],
    rate: u32,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<Frame>, String> {
    detect(samples, rate, Some((left, right)), progress)
}

fn detect(
    samples: &[f32],
    sample_rate: u32,
    mix: Option<(&[f32], &[f32])>,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<Frame>, String> {
    if sample_rate < 4000 {
        return Err("采样率过低，无法检测音高".into());
    }
    let mut report = |p| {
        if progress(p) {
            Ok(())
        } else {
            Err(String::from("分析已取消"))
        }
    };
    report(0.)?;
    let count = (samples.len() * 1000).div_ceil(sample_rate as usize * HOP_MS);
    let plan = Plan::new(sample_rate);
    let mut rows = vec![Row::default(); count];
    if mix.is_some() {
        for row in &mut rows {
            row.vocal = true;
        }
    }
    let batch_size = BLOCK * WORKERS;
    for (batch_index, batch) in rows.chunks_mut(batch_size).enumerate() {
        let first = batch_index * batch_size;
        let workers = if batch.len() > BLOCK { pool() } else { None };
        if let Some(workers) = workers {
            workers.install(|| {
                batch
                    .par_chunks_mut(BLOCK)
                    .enumerate()
                    .for_each(|(i, part)| {
                        plan.block(samples, first + i * BLOCK, part);
                    });
            });
        } else {
            plan.block(samples, first, batch);
        }
        report(0.96 * (first + batch.len()) as f32 / count as f32)?;
    }
    let mut energy = Vec::new();
    if let Some((left, right)) = mix {
        energy.resize(count, (0., 0.));
        // Reject faint stem bleed before path tracking. Compare against the
        // stereo residual so that off-centre instruments still count.
        for (i, row) in rows.iter_mut().enumerate() {
            if row.len == 0 {
                continue;
            }
            let center = (i as f64 * HOP * sample_rate as f64).round() as usize;
            let radius = sample_rate as usize / 50;
            let start = center.saturating_sub(radius);
            let end = (center + radius).min(samples.len());
            let (mut voice, mut backing) = (0., 0.);
            for j in (start..end).step_by(4) {
                let v = samples[j];
                voice += v * v;
                backing += (left[j] - v).powi(2) + (right[j] - v).powi(2);
            }
            energy[i] = (voice, backing * 0.5);
            if voice < 0.025 * backing || voice < (end - start) as f32 * 0.000001 {
                row.len = 0;
            }
        }
    }
    track(&mut rows);
    report(0.99)?;
    let mut frames = trace(&rows);
    if mix.is_some() {
        for (frame, row) in frames.iter_mut().zip(&rows) {
            if row.len == 0 {
                frame.hz = 0.;
                frame.confidence = 0.;
            }
        }
        repair_octaves(&mut frames, &rows);
        reject_bleed(&mut frames, &energy);
    }
    report(1.)?;
    Ok(frames)
}

// A jump larger than a fifth in one hop may be a switch to another
// source. Keep vibrato, slides and adjacent grace notes in the same run.
fn phrases(frames: &[Frame]) -> Vec<std::ops::Range<usize>> {
    let mut runs = Vec::new();
    let mut i = 0;
    while i < frames.len() {
        let start = i;
        i += 1;
        if frames[start].hz == 0. {
            continue;
        }
        while i < frames.len()
            && frames[i].hz > 0.
            && distance(frames[i - 1].hz, frames[i].hz) <= 7.5
        {
            i += 1;
        }
        runs.push(start..i);
    }
    runs
}

// Look on each side separately, without joining notes across the gap.
fn has_anchor(sides: [&[Frame]; 2], hz: f32, length: usize) -> bool {
    sides.iter().any(|side| {
        let mut consecutive = 0;
        side.iter().any(|f| {
            if f.hz > 0. && distance(f.hz, hz) < 1.5 {
                consecutive += 1;
            } else {
                consecutive = 0;
            }
            consecutive >= length
        })
    })
}

// Separation can suppress odd harmonics for part of a vowel. Check the
// whole excursion against a stable neighbour and the original candidates.
// Pure even harmonics alone are not evidence for halving the pitch.
fn repair_octaves(frames: &mut [Frame], rows: &[Row]) {
    let mut corrections = Vec::new();
    for span in phrases(frames) {
        if span.len() < 2 || span.len() > 24 {
            continue;
        }
        let root = frames[span.start].hz * 0.5;
        if root < MIN_HZ
            || frames[span.clone()]
                .iter()
                .any(|f| distance(f.hz * 0.5, root) > 1.2)
        {
            continue;
        }
        let before = &frames[span.start.saturating_sub(32)..span.start];
        let after = &frames[span.end..(span.end + 32).min(frames.len())];
        let mut lower = 0;
        let mut upper = 0;
        for f in before.iter().chain(after).filter(|f| f.hz > 0.) {
            if distance(f.hz, root) < 1.5 {
                lower += 1
            }
            if distance(f.hz, 2. * root) < 4. {
                upper += 1
            }
        }
        // Require 256 ms of lower pitch within the surrounding second,
        // including an uninterrupted 128 ms anchor.
        if lower < 16 || lower <= upper * 2 || !has_anchor([before, after], root, 8) {
            continue;
        }
        let supported = span
            .clone()
            .filter(|&i| {
                let row = &rows[i];
                row.choices[..row.len]
                    .iter()
                    .any(|c| c.octave_support && distance(c.hz, frames[i].hz * 0.5) < 0.45)
            })
            .count();
        if supported >= 2 && supported * 3 >= span.len() {
            corrections.push(span);
        }
    }
    for span in corrections {
        for f in &mut frames[span] {
            f.hz *= 0.5;
        }
    }
}

fn clear(run: &mut [Frame]) {
    for f in run {
        f.hz = 0.;
        f.confidence = 0.;
    }
}

fn reject_bleed(frames: &mut [Frame], energy: &[(f32, f32)]) {
    let mut runs = phrases(frames);
    runs.retain(|span| {
        if span.len() < 4 {
            clear(&mut frames[span.clone()]);
            false
        } else {
            true
        }
    });
    // Nearby notes across a consonant can support a short syllable. A
    // remote instrument in the same time window cannot provide that support.
    let connected = |a: &std::ops::Range<usize>, b: &std::ops::Range<usize>| {
        b.start - a.end < 10 && distance(frames[a.end - 1].hz, frames[b.start].hz) < 5.5
    };
    let mut remove = Vec::new();
    for (i, span) in runs.iter().enumerate() {
        if span.len() > 28 {
            continue;
        }
        let local = &frames[span.clone()];
        let before = &frames[span.start.saturating_sub(24)..span.start];
        let after = &frames[span.end..(span.end + 24).min(frames.len())];
        let sustained = has_anchor([before, after], local[local.len() / 2].hz, 9);
        let joined = (i > 0 && connected(&runs[i - 1], span))
            || runs.get(i + 1).is_some_and(|next| connected(span, next));
        if sustained || (joined && span.len() > 8) {
            continue;
        }
        if !joined
            && span.len() <= 6
            && local.iter().map(|f| f.confidence).sum::<f32>() < 0.65 * span.len() as f32
        {
            remove.push(span);
            continue;
        }
        let (voice, backing) = energy[span.clone()]
            .iter()
            .fold((0., 0.), |(v, b), &(x, y)| (v + x, b + y));
        // Rigid, detached tones are common during instrumental fills.
        // Keep steady singing when prominent or continued by nearby notes.
        let flat = local
            .windows(2)
            .filter(|p| distance(p[0].hz, p[1].hz) < 0.025)
            .count();
        if flat * 5 >= (local.len() - 1) * 3 && voice < backing * 0.32 {
            remove.push(span);
            continue;
        }
        if span.len() > 16 || joined {
            continue;
        }
        // Periodic instruments can have high pitch confidence. Require
        // more separation for brief, disconnected fragments.
        let threshold = 0.22 - 0.017 * span.len().saturating_sub(8) as f32;
        if voice < backing * threshold {
            remove.push(span);
        }
    }
    for span in remove {
        clear(&mut frames[span.clone()]);
    }

    // Several short fragments in an otherwise empty passage can prop
    // each other up. Evaluate their combined evidence across brief gaps.
    let remaining = phrases(frames);
    for group in remaining.chunk_by(|a, b| b.start - a.end < 25) {
        let span = group[0].start..group[group.len() - 1].end;
        if span.len() > 48 || group.len() < 2 {
            continue;
        }
        let mut voice = 0.;
        let mut backing = 0.;
        let mut confidence = 0.;
        let mut count = 0.;
        for i in span.clone().filter(|&i| frames[i].hz > 0.) {
            voice += energy[i].0;
            backing += energy[i].1;
            confidence += frames[i].confidence;
            count += 1.;
        }
        if voice < 0.16 * backing && confidence < 0.8 * count {
            clear(&mut frames[span]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    fn render(rate: u32, seconds: f64, mut sample: impl FnMut(f64) -> f64) -> Vec<f32> {
        (0..(seconds * rate as f64).round() as usize)
            .map(|i| sample(i as f64 / rate as f64) as f32)
            .collect()
    }

    fn cents(hz: f32, reference: f64) -> f64 {
        1200. * (hz as f64 / reference).log2().abs()
    }

    #[test]
    fn vocals_keep_real_octaves_and_recover_weak_fundamentals() {
        for hz in [110., 220., 440.] {
            let stem = render(44100, 0.5, |t| {
                let a = TAU * hz * t;
                0.035 * a.sin()
                    + 0.42 * (2. * a).sin()
                    + 0.028 * (3. * a).sin()
                    + 0.15 * (4. * a).sin()
            });
            let frames = vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap();
            assert!(
                frames.iter().all(|f| cents(f.hz, hz) < 10.),
                "{hz} {:?}",
                frames[4]
            );
        }
    }

    #[test]
    fn formant_with_missing_first_partial_does_not_jump_an_octave() {
        for root in [155.56, 312.15, 393.0] {
            let stem = render(44100, 0.78, |t| {
                let a = TAU * root * t;
                let first = if (0.12..0.64).contains(&t) { 0. } else { 0.06 };
                first * a.sin()
                    + 0.41 * (2. * a).sin()
                    + 0.075 * (3. * a).sin()
                    + 0.085 * (4. * a).sin()
                    + 0.028 * (10. * a).sin()
                    + 0.023 * (12. * a).sin()
            });
            for frames in [
                vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap(),
                analyze(&stem, 44100, &mut |_| true).unwrap(),
            ] {
                assert!(
                    frames.iter().all(|f| cents(f.hz, root) < 12.),
                    "{root} {:?}",
                    frames[24]
                );
            }
        }
    }

    #[test]
    fn third_harmonic_with_lower_harmony_does_not_raise_the_lead_by_a_fifth() {
        for root in [196., 293.66, 369.99, 466.16] {
            let stem = render(44100, 0.7, |t| {
                let a = TAU * root * t;
                let b = 0.751 * a;
                // H3 of the lead nearly coincides with H4 of a second voice.
                0.08 * (2. * a).sin()
                    + 0.4 * (3. * a).sin()
                    + 0.16 * (4. * a).sin()
                    + 0.11 * (5. * a).sin()
                    + 0.06 * (2. * b).sin()
                    + 0.14 * (3. * b).sin()
                    + 0.05 * (5. * b).sin()
                    + 0.075 * (6. * b).sin()
            });
            for frames in [
                vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap(),
                analyze(&stem, 44100, &mut |_| true).unwrap(),
            ] {
                assert!(
                    frames.iter().all(|f| cents(f.hz, root) < 8.),
                    "{root} {:?}",
                    frames[12]
                );
            }
        }
    }

    #[test]
    fn real_fifth_above_a_quieter_harmony_keeps_its_pitch() {
        let stem = render(48000, 1., |t| {
            let a = TAU * 369.99 * t;
            let lead = if t < 0.4 { a } else { 1.5 * a };
            0.15 * lead.sin()
                + 0.4 * (2. * lead).sin()
                + 0.09 * (3. * lead).sin()
                + 0.045 * ((2. * a).sin() + (4. * a).sin() + (5. * a).sin())
        });
        let frames = vocals(&stem, &stem, &stem, 48000, &mut |_| true).unwrap();
        assert!(frames[..23].iter().all(|f| cents(f.hz, 369.99) < 10.));
        assert!(frames[27..].iter().all(|f| cents(f.hz, 554.985) < 10.));
    }

    #[test]
    fn genuine_octave_change_survives_a_weak_intervening_peak() {
        let stem = render(44100, 1., |t| {
            let a = TAU * 312. * t;
            let n = if (0.25..=0.75).contains(&t) { 2. } else { 1. };
            0.45 * (n * a).sin() + 0.12 * (2. * n * a).sin() + 0.023 * (3. * a).sin()
        });
        let f = vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap();
        assert!(f[20..43].iter().all(|f| cents(f.hz, 624.) < 10.));
        assert!(f[50..].iter().all(|f| cents(f.hz, 312.) < 10.));
    }

    #[test]
    fn dominant_third_resists_a_brief_fifth_from_a_second_voice() {
        // H2, H3 and another singer at 1.5x alone are ambiguous. Let the
        // surrounding voiced frames establish which singer is the lead.
        let stem = render(44100, 0.65, |t| {
            let a = TAU * 414. * t;
            let voice = if (0.20..0.40).contains(&t) {
                0.085 * (1.5 * a).sin()
            } else {
                0.18 * a.sin() + 0.12 * (4. * a).sin()
            };
            0.5 * (3. * a).sin() + 0.08 * (2. * a).sin() + voice
        });
        let f = vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap();
        assert!(f.iter().all(|f| cents(f.hz, 414.) < 12.), "{:?}", f[18]);
    }

    #[test]
    fn short_true_octave_between_lower_notes_survives() {
        let stem = render(44100, 1., |t| {
            let a = TAU * 250. * t;
            let n = if (0.36..0.56).contains(&t) { 2. } else { 1. };
            0.4 * (n * a).sin() + 0.16 * (2. * n * a).sin()
        });
        let f = vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap();
        assert!(f[25..33].iter().all(|f| cents(f.hz, 500.) < 10.));
        assert!(f[37..].iter().all(|f| cents(f.hz, 250.) < 10.));
    }

    #[test]
    fn bright_fourth_partial_keeps_the_fundamental_with_a_weak_second() {
        for hz in [220., 293.66, 369.99] {
            let stem = render(44100, 0.6, |t| {
                let a = TAU * hz * t;
                0.14 * (2. * a).sin() + 0.08 * (3. * a).sin() + 0.5 * (4. * a).sin()
            });
            let frames = vocals(&stem, &stem, &stem, 44100, &mut |_| true).unwrap();
            assert!(
                frames.iter().all(|f| cents(f.hz, hz) < 12.),
                "{hz} {:?}",
                frames[12]
            );
        }
    }

    #[test]
    fn octave_repair_needs_both_context_and_lower_partial_support() {
        for (anchor, support) in [(true, true), (true, false), (false, true)] {
            let mut frames = vec![
                Frame {
                    hz: if anchor { 300. } else { 450. },
                    confidence: 0.9,
                    ..Default::default()
                };
                60
            ];
            let mut rows = vec![Row::default(); frames.len()];
            for i in 24..36 {
                frames[i].hz = 600. + (i - 24) as f32;
                rows[i].len = 1;
                rows[i].choices[0].hz = 300.;
                rows[i].choices[0].octave_support = support && i % 2 == 0;
            }
            repair_octaves(&mut frames, &rows);
            assert_eq!(frames[34].hz, if anchor && support { 305. } else { 610. });
        }
    }

    #[test]
    fn short_leaks_inside_a_voiced_run_do_not_split_the_lead() {
        let mut frames = vec![
            Frame {
                hz: 250.,
                confidence: 0.94,
                ..Default::default()
            };
            80
        ];
        let mut energy = vec![(1., 1.); 80];
        for f in &mut frames[20..31] {
            f.hz = 770.;
        }
        energy[20..31].fill((0.12, 1.));
        for f in &mut frames[40..45] {
            f.hz = 280.;
        }
        energy[40..45].fill((0.08, 1.));
        for f in &mut frames[55..61] {
            f.hz = 525.;
        }
        reject_bleed(&mut frames, &energy);
        assert!(frames[20..31]
            .iter()
            .all(|f| f.hz == 0. && f.confidence == 0.));
        assert!(frames[40..45].iter().all(|f| f.hz == 280.));
        assert!(frames[55..61].iter().all(|f| f.hz == 525.));
    }

    #[test]
    fn weak_isolated_cluster_is_not_a_phrase() {
        let mut frames = vec![Frame::default(); 160];
        let mut energy = vec![(0.11, 1.); 160];
        for span in [10..28, 32..45, 90..108, 112..125] {
            for f in &mut frames[span] {
                f.hz = 370.;
                f.confidence = 0.72;
            }
        }
        energy[90..].fill((1., 1.));
        reject_bleed(&mut frames, &energy);
        assert!(frames[..90].iter().all(|f| f.hz == 0.));
        assert_eq!(frames.iter().filter(|f| f.hz > 0.).count(), 31);
    }

    #[test]
    fn isolated_bleed_preserves_clear_attacks_and_connected_notes() {
        let mut frames = vec![Frame::default(); 110];
        let mut energy = vec![(0.16, 1.); 110];
        for span in [1..3, 10..16, 30..37, 50..56, 70..77, 80..95] {
            for f in &mut frames[span] {
                f.hz = 523.;
                f.confidence = 0.99;
            }
        }
        energy[50..56].fill((1., 1.));
        reject_bleed(&mut frames, &energy);
        assert!(frames[..50]
            .iter()
            .all(|f| f.hz == 0. && f.confidence == 0.));
        assert_eq!(frames.iter().filter(|f| f.hz > 0.).count(), 28);
    }

    #[test]
    fn vocal_gate_rejects_leaked_instrument_in_rest() {
        let mix = render(44100, 1., |t| {
            0.4 * (TAU * 330. * t).sin() + 0.12 * (TAU * 660. * t).sin()
        });
        let stem: Vec<_> = mix
            .iter()
            .enumerate()
            .map(|(i, x)| if i < 22050 { 0.06 * x } else { *x })
            .collect();
        let frames = vocals(&stem, &mix, &mix, 44100, &mut |_| true).unwrap();
        assert!(frames[..29].iter().all(|f| f.hz == 0.));
        assert!(frames[34..].iter().all(|f| cents(f.hz, 330.) < 10.));
    }

    #[test]
    fn single_tones_across_sample_rates() {
        for rate in [8000, 16000, 24000, 44100, 48000, 96000] {
            for hz in [65.41, 110., 261.63, 440., 880., 1100.] {
                let samples = render(rate, 0.25, |t| 0.4 * (TAU * hz * t).sin());
                let frames = analyze(&samples, rate, &mut |_| true).unwrap();
                assert_eq!(frames.len(), 16);
                for (i, f) in frames.iter().enumerate() {
                    assert_eq!(f.time, i as f64 * HOP);
                    assert!(
                        cents(f.hz, hz) < 3.,
                        "{rate} Hz, expected {hz} Hz, got {f:?}"
                    );
                    assert!((0.95..=1.).contains(&f.confidence));
                }
            }
        }
    }

    #[test]
    fn weak_or_missing_fundamental() {
        for base in [0., 0.08] {
            let samples = render(48000, 0.3, |t| {
                let p = TAU * 110. * t;
                base * p.sin() + 0.45 * (2. * p).sin() + 0.36 * (3. * p).sin()
            });
            let frames = analyze(&samples, 48000, &mut |_| true).unwrap();
            assert!(frames.iter().all(|f| cents(f.hz, 110.) < 3.));
        }
    }

    #[test]
    fn glide_and_vibrato_across_processing_blocks() {
        let samples = render(44100, 9., |t| {
            0.6 * (TAU * (220. * t + 12. * t * t) + 1.2 * (TAU * 5. * t).sin()).sin()
        });
        let frames = analyze(&samples, 44100, &mut |_| true).unwrap();
        for f in &frames[2..frames.len() - 2] {
            let target = 220. + 24. * f.time + 6. * (TAU * 5. * f.time).cos();
            assert!(cents(f.hz, target) < 5., "expected {target}, got {f:?}");
        }
    }

    #[test]
    fn lead_against_bass_and_chords() {
        let samples = render(48000, 2., |t| {
            let p = TAU * 440. * t + 0.95 * (TAU * 5. * t).sin();
            0.28 * p.sin()
                + 0.1 * (2. * p).sin()
                + 0.06 * (3. * p).sin()
                + 0.12 * (TAU * 82.41 * t).sin()
                + 0.06 * (TAU * 261.63 * t).sin()
                + 0.05 * (TAU * 329.63 * t).sin()
        });
        let frames = analyze(&samples, 48000, &mut |_| true).unwrap();
        let correct = frames.iter().filter(|f| cents(f.hz, 440.) < 30.).count();
        assert!(correct * 100 >= frames.len() * 95);
    }

    #[test]
    fn silence_dc_and_broadband_noise() {
        for level in [0., 0.1, f32::NAN] {
            let samples = vec![level; 44100];
            let frames = analyze(&samples, 44100, &mut |_| true).unwrap();
            assert!(frames.iter().all(|f| f.hz == 0. && f.confidence == 0.));
        }
        let mut seed = 7_u64;
        let noise = render(44100, 2., |_| {
            seed = (seed * 16807) % 2147483647;
            (seed as f64 / 2147483647. - 0.5) * 0.04
        });
        let frames = analyze(&noise, 44100, &mut |_| true).unwrap();
        assert!(frames.iter().filter(|f| f.hz != 0.).count() < 3);
    }

    #[test]
    fn progress_and_cancellation() {
        let samples = vec![0.; 48000 * 10];
        let mut progress = Vec::new();
        let result = analyze(&samples, 48000, &mut |p| {
            progress.push(p);
            true
        })
        .unwrap();
        assert_eq!(result.len(), 625);
        assert_eq!(progress.first(), Some(&0.));
        assert_eq!(progress.last(), Some(&1.));
        assert!(progress.windows(2).all(|p| p[0] <= p[1]));
        let mut calls = 0;
        assert!(analyze(&samples, 48000, &mut |_| {
            calls += 1;
            calls < 2
        })
        .is_err());
        assert_eq!(calls, 2);
        assert!(analyze(&[], 48000, &mut |_| true).unwrap().is_empty());
        assert!(analyze(&[], 0, &mut |_| true).is_err());
    }
}
