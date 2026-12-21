registerProcessor('phonalyze-pcm', class extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.block = new Float32Array(options.processorOptions.size);
    this.count = 0;
    this.active = true;
    this.port.onmessage = () => { this.active = false; };
  }
  process(inputs) {
    const channel = inputs[0][0];
    if (!this.active) return false;
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.block[this.count++] = channel[i];
      if (this.count === this.block.length) {
        this.port.postMessage(this.block);
        this.count = 0;
      }
    }
    return true;
  }
});
