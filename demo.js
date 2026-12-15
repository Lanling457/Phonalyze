// 暮色回声 • original score in A minor, 4/4, 75 BPM.
// Render the audio and pitch automation together, so the graph stays in sync
// even during slurs, vibrato, and the spaces between phrases.
globalThis.createDemo = function createDemo() {
  const sampleRate = 24000, hop = 0.01, beat = 0.8, bar = 4 * beat;
  const stride = Math.round(hop * sampleRate);
  const samples = new Float32Array(Math.round(17 * bar * sampleRate));
  const duration = samples.length / sampleRate;
  const frames = [];
  const tau = Math.PI * 2;
  const frequency = midi => 440 * 2 ** ((midi - 69) / 12);
  const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  let seed = 15437;
  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return seed / 2147483648;
  }

  // Pairs of eighth-note offset and MIDI pitch within each bar. Zero is a breath.
  const melody = [
    [0,0, 1.6,64, 2.9,67, 4,69, 6.45,67, 7.2,0],
    [0,71, 1.5,69, 2.55,67, 4.35,64, 5.5,62, 6.7,0],
    [0,60, 0.9,64, 2,67, 4.2,64, 5.1,62, 5.9,64, 7.1,0, 7.6,67],
    [0.6,69, 2.55,72, 3.65,71, 4.4,69, 7.5,0],
    [0.15,65, 1.55,64, 2.4,62, 4.1,60, 4.95,62, 6.4,0, 7,65],
    [0,67, 1.9,69, 2.95,67, 4.55,64, 5.65,62, 7.25,0],
    [0,64, 1,67, 2.6,71, 4.1,72, 6.1,71],
    [0,69, 1.45,67, 2.3,64, 4.4,59, 6.6,0],
    [0.5,64, 1.45,67, 2.6,69, 4.2,72, 5.55,74, 6.45,72],
    [0,71, 1.6,69, 2.6,67, 4.6,64, 5.55,62, 6.65,0, 7.4,67],
    [0.35,69, 1.15,71, 2.15,76, 4.65,74, 5.95,71, 7.1,0, 7.6,67],
    [0.6,69, 2.6,72, 3.7,71, 4.5,69, 7.35,0],
    [0,74, 1.45,72, 2.6,69, 4.05,65, 5.55,67, 6.65,69],
    [0,71, 1.9,69, 2.9,67, 4.5,62, 6,64, 7.1,0],
    [0,64, 1.55,67, 2.6,71, 4.1,74, 5.8,71, 6.7,67, 7.5,0],
    [0,72, 1.5,71, 2.55,67, 3.75,69, 7.9,0],
  ];
  const notes = [];
  melody.forEach((line, b) => {
    for (let i = 0; i < line.length; i += 2) {
      notes.push({ at: b * bar + line[i] * beat / 2, midi: line[i + 1] });
    }
  });

  // One continuous, breath-shaped voice. The same automation points drive the
  // oscillator frequency (linearly interpolated per sample) and the display.
  function lead() {
    const gain = new Float32Array(samples.length / stride);
    let n = 0;
    for (let i = 0; i < gain.length; ++i) {
      const time = i * stride / sampleRate;
      while (notes[n + 1]?.at <= time) n++;
      const { at, midi } = notes[n];
      if (!midi) {
        frames.push({ time, hz: 0, confidence: 0 });
        continue;
      }
      const prev = notes[n - 1].midi, next = notes[n + 1].midi;
      const age = time - at, left = notes[n + 1].at - time;
      const glide = interval => 0.089 + 0.018 * Math.abs(interval);
      let pitch = midi;
      if (!prev) pitch -= (0.7 + 0.55 * Math.cos(n)) * smooth(1 - age / 0.135);
      else pitch += (prev - midi) * (1 - smooth(0.55 + age / glide(prev - midi)));
      if (!next) pitch -= 0.42 * smooth(1 - left / 0.113);
      else pitch += (next - midi) * smooth(0.55 - left / glide(next - midi));
      const wobble = tau * 5.18 * time + 0.53 * Math.sin(4.8 * time);
      pitch += (0.045 + 0.13 * smooth((age - 0.09) / 0.35)) * Math.sin(wobble)
        + 0.055 * Math.cos(time * 14.1) + 0.019 * Math.sin(time * 47.2)
        + 0.12 * Math.sin(23 * age) * Math.exp(-6 * age);
      const attack = prev ? 0.79 + 0.21 * smooth(age / 0.09) : smooth(age / 0.102);
      const release = next ? 0.79 + 0.21 * smooth(left / 0.08) : smooth(left / 0.14);
      gain[i] = attack * release * (0.234 + 0.021 * Math.sin(3.5 * time)
        + 0.009 * Math.sin(wobble) + 0.021 * Math.sin(1.1 * n));
      frames.push({ time, hz: frequency(pitch), confidence: 1 });
    }
    const reed = new Float32Array(8192);
    for (let i = 0; i < reed.length; i++) {
      const p = tau * i / reed.length;
      reed[i] = Math.sin(p) + 0.25 * Math.sin(2*p + 0.4) + 0.13 * Math.sin(3*p)
        + 0.063 * Math.sin(4*p) + 0.036 * Math.sin(5*p + 0.7);
    }
    let phase = 0, air = 0;
    for (let i = 0; i < frames.length - 1; i++) {
      const f = frames[i].hz || frames[i + 1].hz;
      if (!f) continue;
      const delta = ((frames[i + 1].hz || f) - f) / stride;
      const swell = (gain[i + 1] - gain[i]) / stride;
      for (let j = 0; j < stride; j++) {
        phase += (f + j * delta) * reed.length / sampleRate;
        air += 0.29 * (noise() - air);
        samples[i * stride + j] = (gain[i] + j * swell) * (reed[phase & 8191] + air * 0.033);
      }
    }
  }

  // Soft electric piano. The brief upper partials decay into a mellow sustain.
  function keys() {
    const chords = [
      [41,57,60,64,67], [43,55,59,62,69], [40,55,59,62,64], [45,55,59,60,64],
      [38,53,57,60,64], [43,52,57,59,62], [36,52,55,59,62], [40,52,57,59,62],
    ];
    const sine = Float32Array.from({length: 8192}, (_, i) => Math.sin(tau * i / 8192));
    function strike(at, midi, level, length, bass = false) {
      const start = Math.round(at * sampleRate), count = Math.round(length * sampleRate);
      const speed = frequency(midi) * sine.length / sampleRate;
      const decay = Math.exp(-(bass ? 0.67 : 1.17) / sampleRate);
      const tint = Math.exp(-4.6 / sampleRate);
      let fundamental = level, bell = bass ? 0.09 : 0.46;
      for (let i = 0; i < count; ++i) {
        const p = i * speed;
        const wave = sine[p & 8191] + (0.19 + bell) * sine[(p * 2.003) & 8191]
          + 0.12 * sine[(p * 3.007) & 8191] + bell * 0.52 * sine[(p * 4.035) & 8191];
        samples[start + i] += wave * fundamental * Math.min(1, i / 280, (count - i) / 6500);
        fundamental *= decay;
        bell *= tint;
      }
    }
    for (let b = 0; b < 16; b++) {
      const chord = chords[b === 14 ? 2 : b === 15 ? 3 : b % 8];
      const t = b * bar;
      strike(t, chord[0], 0.17, b === 15 ? 4.5 : bar, true);
      for (let k = 1; k < 5; k++) strike(t + 0.031 * k, chord[k], 0.059, 3.7);
      strike(t + 1.55 * beat, chord[2] + 12, 0.032, 2.6);
      strike(t + 2 * beat, chord[4], 0.043, 2.8);
      strike(t + 2.54 * beat, chord[1] + 12, 0.034, 2.7);
      if (b < 15) strike(t + 3.04 * beat, chord[3], 0.037, 2.3);
      if (b >= 4 && b < 15) strike(t + 2.53 * beat, chord[0] + 12, 0.085, 1.03, true);
    }
  }

  function percussion() {
    const kick = new Float32Array(sampleRate * 0.45);
    const rim = new Float32Array(sampleRate * 0.24);
    const hat = new Float32Array(sampleRate * 0.11);
    let last = 0, low = 0;
    for (let i = 0; i < kick.length; i++) {
      const t = i / sampleRate, s = noise();
      low += 0.38 * (s - low);
      kick[i] = Math.sin(tau * 49 * t + 10 * (1 - Math.exp(-48 * t))) * Math.exp(-12 * t);
      if (i < rim.length) rim[i] = low * Math.exp(-23 * t)
        + 0.22 * Math.sin(tau * 191 * t) * Math.exp(-32 * t);
      if (i < hat.length) hat[i] = (s - last) * Math.exp(-54 * t);
      last = s;
    }
    function play(sound, at, gain) {
      const offset = Math.round(sampleRate * at);
      for (let i = 0; i < sound.length; ++i) samples[offset + i] += sound[i] * gain;
    }
    for (let b = 2; b < 15; b++) {
      const t = b * bar;
      for (let h = 0; h < 8; h++) {
        play(hat, t + beat * h / 2 + (h % 2 ? 0.027 : 0), 0.015 + 0.012 * (h % 2) + noise() * 0.004);
      }
      if (b < 4) continue;
      play(kick, t, 0.25);
      play(kick, t + beat * (b % 2 ? 2.54 : 2), 0.18);
      if (b > 7 && b % 2 === 0) play(kick, t + 1.54 * beat, 0.14);
      play(rim, t + beat + 0.023, 0.116);
      play(rim, t + 3 * beat + 0.018, 0.132);
    }
  }

  function space() {
    const wet = new Float32Array(samples.length);
    const echo = Math.round(0.75 * beat * sampleRate);
    for (let i = echo; i < samples.length; i++) wet[i] = samples[i - echo] * 0.165;
    // Four damped resonators followed by short diffusion delays.
    const delay = new Float32Array(1193);
    for (const size of [727, 863, 1013, 1193]) {
      delay.fill(0);
      let state = 0, j = 0;
      for (let i = 0; i < samples.length; ++i) {
        state += 0.66 * (delay[j] - state);
        delay[j] = samples[i] * 0.049 + state * 0.79;
        wet[i] += state;
        if (++j === size) j = 0;
      }
    }
    for (const size of [347, 157, 59]) {
      delay.fill(0);
      let j = 0;
      for (let i = 0; i < samples.length; ++i) {
        const x = wet[i] + 0.57 * delay[j];
        wet[i] = delay[j] - 0.57 * x;
        delay[j] = x;
        if (++j === size) j = 0;
      }
    }
    for (let i = 0; i < samples.length; i++) samples[i] += wet[i];
  }

  lead();
  const voice = samples.slice();
  keys();
  space();
  percussion();
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const scale = 0.91 / peak;
  for (let i = 0; i < samples.length; i++) {
    const level = scale * smooth((samples.length - i) / sampleRate);
    samples[i] *= level;
    voice[i] *= level;
  }
  return { samples, voice, sampleRate, duration, frames, hop };
};
