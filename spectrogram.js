// A multiresolution short-time Fourier transform. Each band has the same
// transform size, with longer analysis windows for lower frequencies.
function initSpectrogram(){
  const makeCanvas=()=>typeof document==='undefined'?new OffscreenCanvas(1,1):document.createElement('canvas');
  const N = 256, ROWS = 224, COLS = 128;
  const tau = Math.PI * 2;
  const hann = Float32Array.from({length: N}, (_, i) => (1 - Math.cos(tau * i / N)) * 2 / N);
  const cosine = Float32Array.from({length: N / 2}, (_, i) => Math.cos(tau * i / N));
  const sine = Float32Array.from({length: N / 2}, (_, i) => -Math.sin(tau * i / N));
  const reverse = new Uint8Array(N);
  for (let i = 1; i < N; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) << 7);

  function transform(frame, re, im) {
    im.fill(0);
    for (let i = 0; i < N; i++) re[reverse[i]] = frame[i] * hann[i];
    for (let half = 1; half < N; half *= 2) {
      const step = N / (2 * half);
      for (let i = 0; i < N; i += half * 2) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const z = j + half;
          const r = re[z] * cosine[k] - im[z] * sine[k];
          const s = re[z] * sine[k] + im[z] * cosine[k];
          re[z] = re[j] - r;
          im[z] = im[j] - s;
          re[j] += r;
          im[j] += s;
        }
      }
    }
    for (let i = 0; i <= N / 2; i++) re[i] = re[i] ** 2 + im[i] ** 2;
  }

  // Hann-windowed sinc prevents high harmonics folding into the lower bands.
  function lowpass(stride) {
    if (stride === 1) return [1];
    const radius = 5 * stride;
    return Float32Array.from({length: 2 * radius + 1}, (_, i) => {
      const t = Math.PI * (i - radius) / stride;
      return (t ? Math.sin(t) / t : 1) * (1 + Math.cos(t / 5)) / (2 * stride);
    });
  }

  globalThis.createSpectrogram = function createSpectrogram(samples, sampleRate) {
    let lastPalette;
    const rgba=new Uint8ClampedArray(256*4);
    const rgb=new Uint32Array(rgba.buffer);
    function recolor(stops){
      const key=stops.join('');
      if(key===lastPalette)return;
      lastPalette=key;
      lastView=null;
      cache.clear();
      const colors=stops.map(hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)));
      for(let i=0;i<256;i++){
        const pos=i*(colors.length-1)/255;
        const j=Math.min(colors.length-2,Math.floor(pos));
        for(let k=0;k<3;k++){
          rgba[i*4+k]=colors[j][k]+(colors[j+1][k]-colors[j][k])*(pos-j);
        }
        rgba[i*4+3]=255;
      }
    }
    const duration = samples.length / sampleRate;
    // Keep a fixed display gain as the timeline moves. Short probes of the
    // whole track lift quiet recordings without changing playback volume.
    let peak = 0;
    const step = Math.max(128, Math.ceil(samples.length / 512));
    for (let i = 0; i < samples.length; i += step) {
      const end = Math.min(samples.length, i + 128);
      for (let j = i; j < end; j++) peak = Math.max(peak, Math.abs(samples[j]));
    }
    const gainDb = Math.max(0, Math.min(24, 20 * Math.log10(0.6 / (peak || 1))));
    const bands = [1500, 4200, 11000].map(rate => {
      const stride = Math.max(1, Math.floor(sampleRate / rate));
      return {stride, taps: lowpass(stride), rows: []};
    });
    for (let y = 0; y < ROWS; y++) {
      const hz = 4096 * (65 / 4096) ** ((y + 0.5) / ROWS);
      const mid = Math.max(0, Math.min(1, (hz - 340) / 160));
      const high = Math.max(0, Math.min(1, (hz - 1020) / 420));
      [1 - mid, mid - high, high].forEach((weight, i) => {
        const pos = hz * N * bands[i].stride / sampleRate;
        if (weight > 0 && pos < N / 2) {
          const bin = Math.floor(pos);
          bands[i].rows.push({y, bin, fraction: pos - bin, weight});
        }
      });
    }
    const re = new Float32Array(N), im = new Float32Array(N);
    const power = new Float32Array(COLS * ROWS);
    const cache = new Map();

    function tile(index, density) {
      const key = density + ':' + index;
      if (cache.has(key)) {
        const saved = cache.get(key);
        cache.delete(key);
        cache.set(key, saved);
        return saved;
      }
      const canvas = makeCanvas();
      canvas.width = COLS;
      canvas.height = ROWS;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(COLS, ROWS);
      const rgba = new Uint32Array(pixels.data.buffer);
      power.fill(0);
      for (const {stride, taps, rows} of bands) {
        // Consecutive windows overlap. Filter each input sample only once
        // per band, skipping gaps at the wide zoom levels.
        const hop = sampleRate / (stride * density);
        const start = (index * COLS + 0.5) * hop;
        const frame = new Float32Array(N);
        let previous = -Infinity;
        for (let x = 0; x < COLS; x++) {
          const offset = Math.round(start + x * hop) - N / 2;
          const fresh = Math.min(N, offset - previous);
          if (fresh < N) frame.copyWithin(0, fresh);
          for (let j = N - fresh; j < N; j++) {
            const i = (offset + j) * stride - (taps.length >> 1);
            let value = 0;
            const end = Math.min(taps.length, samples.length - i);
            for (let k = Math.max(0, -i); k < end; k++) value += samples[i + k] * taps[k];
            frame[j] = value;
          }
          previous = offset;
          transform(frame, re, im);
          for (const row of rows) {
            const a = re[row.bin], b = re[row.bin + 1];
            power[row.y * COLS + x] += (a + (b - a) * row.fraction) * row.weight;
          }
        }
      }
      for (let i = 0; i < rgba.length; i++) {
        const db = 10 * Math.log10(power[i] + 1e-12) + gainDb;
        rgba[i] = rgb[Math.max(0, Math.min(255, Math.round((db + 70) * 255 / 59)))];
      }
      ctx.putImageData(pixels, 0, 0);
      cache.set(key, canvas);
      if (cache.size > 32) cache.delete(cache.keys().next().value);
      return canvas;
    }

    // Compose whole tiles before cropping the fractional view. This avoids
    // seams and allows continuous scrolling with one drawImage per frame.
    const strip = makeCanvas();
    strip.height = ROWS;
    let lastView;
    function draw(ctx, x, y, width, height, startSeconds, endSeconds, stops) {
      recolor(stops);
      const span = endSeconds - startSeconds;
      if (span <= 0 || width <= 0 || height <= 0) return;
      ctx.save();
      ctx.fillStyle = stops[0];
      ctx.fillRect(x, y, width, height);
      const start = Math.max(0, startSeconds), end = Math.min(duration, endSeconds);
      if (end > start) {
        const density = Math.min(256, 2 ** Math.round(Math.log2(Math.min(width, 2048) / span)));
        const first = Math.floor(start * density / COLS);
        const last = Math.ceil(end * density / COLS);
        const view = [density, first, last].join(':');
        if (lastView !== view) {
          strip.width = (last - first) * COLS;
          const target = strip.getContext('2d');
          for (let i = first; i < last; i++) target.drawImage(tile(i, density), (i - first) * COLS, 0);
          lastView = view;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(strip, start * density - first * COLS, 0, (end - start) * density, ROWS,
          x + (start - startSeconds) / span * width, y, (end - start) / span * width, height);
      }
      ctx.restore();
    }
    return {draw};
  };
}
initSpectrogram();
