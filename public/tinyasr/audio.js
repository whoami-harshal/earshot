// Getting audio into the shape the model wants: mono Float32Array, 16 kHz, -1..1.

export const SAMPLE_RATE = 16000;

/** Decodes any audio or video the browser can play (File, Blob, ArrayBuffer), or converts an AudioBuffer. */
export async function decodeAudio(input) {
  if (input instanceof Float32Array) return input;
  let audio = input;
  if (!(typeof AudioBuffer !== "undefined" && input instanceof AudioBuffer)) {
    const data = input instanceof ArrayBuffer ? input.slice(0) : await input.arrayBuffer();
    try {
      audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(data);  // also resamples
    } catch {
      throw new Error("This browser can't read audio from that file. Try MP3, WAV, M4A or MP4.");
    }
  } else if (audio.sampleRate !== SAMPLE_RATE) {
    const ctx = new OfflineAudioContext(audio.numberOfChannels, Math.ceil(audio.duration * SAMPLE_RATE), SAMPLE_RATE);
    const src = ctx.createBufferSource();
    src.buffer = audio; src.connect(ctx.destination); src.start();
    audio = await ctx.startRendering();
  }
  const mono = audio.getChannelData(0).slice(), channels = audio.numberOfChannels;
  for (let c = 1; c < channels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i];
  }
  if (channels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= channels;
  return mono;
}

// Resamples the device rate to 16 kHz with a windowed-sinc low-pass filter (no aliasing), in 40 ms chunks.
const PROCESSOR = `
const OUT = 16000, CHUNK = 640, HALF = 24, PHASES = 128;
registerProcessor("tinyasr-mic", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / OUT;
    const cut = Math.min(1, 1 / this.ratio) * 0.94;
    this.table = Array.from({ length: PHASES + 1 }, (_, p) => {
      const t = new Float32Array(2 * HALF);
      let sum = 0;
      for (let k = 0; k < 2 * HALF; k++) {
        const d = k - HALF + 1 - p / PHASES, a = Math.PI * d * cut;
        t[k] = (d === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos(Math.PI * Math.max(-1, Math.min(1, d / HALF))));
        sum += t[k];
      }
      return t.map((v) => v / sum);
    });
    this.buf = new Float32Array(2 * HALF);  // starts with silence, so the first sample has its history
    this.pos = HALF;
    this.out = new Float32Array(CHUNK);
    this.n = 0;
    this.port.onmessage = () => { this.send(); this.port.postMessage(null); };
  }
  send() {
    if (this.n) this.port.postMessage(this.out.slice(0, this.n));
    this.n = 0;
  }
  process([input]) {
    if (!input.length) return true;
    const len = input[0].length, buf = new Float32Array(this.buf.length + len);
    buf.set(this.buf);
    for (const ch of input) for (let i = 0; i < len; i++) buf[this.buf.length + i] += ch[i] / input.length;
    let pos = this.pos;
    for (; Math.floor(pos) + HALF < buf.length; pos += this.ratio) {
      const i = Math.floor(pos), t = this.table[Math.round((pos - i) * PHASES)];
      let v = 0;
      for (let k = 0; k < 2 * HALF; k++) v += buf[i - HALF + 1 + k] * t[k];
      this.out[this.n++] = v;
      if (this.n === CHUNK) this.send();
    }
    const drop = Math.max(0, Math.floor(pos) - HALF);
    this.buf = buf.slice(drop);
    this.pos = pos - drop;
    return true;
  }
});`;

/**
 * Opens the microphone. onChunk gets 16 kHz mono chunks; onEnded fires if the device goes away.
 * Pass a MediaStream as `source` to capture that instead (a call, a shared tab).
 */
export async function openMicrophone({ onChunk, onEnded, source, constraints }) {
  if (!source && !navigator.mediaDevices?.getUserMedia) {
    throw new Error("The microphone needs a secure page: use https:// or localhost.");
  }
  const stream = source || await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true, ...constraints },
  });
  const release = () => { if (!source) stream.getTracks().forEach((t) => t.stop()); };
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([PROCESSOR], { type: "text/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
    if (ctx.state === "suspended") await ctx.resume();
  } catch (err) {
    release();
    ctx.close();
    throw err;
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(ctx, "tinyasr-mic", { numberOfOutputs: 0 });
  let flushed;
  node.port.onmessage = ({ data }) => (data ? onChunk(data) : flushed?.());
  const input = ctx.createMediaStreamSource(stream);
  input.connect(node);
  const track = stream.getAudioTracks()[0];
  const ended = () => onEnded?.();
  track?.addEventListener("ended", ended);

  return {
    stream,
    /** Stops capturing; resolves once the last chunk has been delivered. */
    async close() {
      track?.removeEventListener("ended", ended);
      input.disconnect();
      await new Promise((resolve) => {
        flushed = resolve;
        node.port.postMessage("flush");
        setTimeout(resolve, 500);
      });
      release();
      await ctx.close();
    },
  };
}
