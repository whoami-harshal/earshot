// TinyASR in the browser: private, on-device speech recognition with no server and no dependencies.
//
//   import { TinyASR } from "./tinyasr/index.js";
//   const asr = await TinyASR.create();
//   const { text } = await asr.transcribe(file, { lang: "en" });
//
// See README.md for live microphone use, React, Next.js and self-hosting the models.

import { decodeAudio, openMicrophone, SAMPLE_RATE } from "./audio.js";
import { FILE_BYTES, findLanguage, LANGUAGES, MODEL_BASE_URL } from "./models.js";
import { toText } from "./format.js";

export { decodeAudio, SAMPLE_RATE } from "./audio.js";
export { findLanguage, LANGUAGES } from "./models.js";
export { timestamp, toCues, toSRT, toText, toVTT } from "./format.js";

const CACHE = "tinyasr-models";
const WASM = {
  threaded: [
    new URL("./wasm/tinyasr-mt-relaxed.wasm", import.meta.url).href,
    new URL("./wasm/tinyasr-mt.wasm", import.meta.url).href,
  ],
  single: [
    new URL("./wasm/tinyasr-relaxed.wasm", import.meta.url).href,
    new URL("./wasm/tinyasr.wasm", import.meta.url).href,
  ],
};

const openCache = () => (globalThis.caches ? caches.open(CACHE).catch(() => null) : null);
const abortError = () => new DOMException("Transcription cancelled", "AbortError");

/** Builds up the words of one recording from the engine's events. */
class Transcript {
  words = [];
  partial = [];
  #break;

  apply(events) {
    for (const e of events) {
      if (e.type === "partial") {
        this.partial = this.#clean([...e.open, ...e.tail], false);
      } else if (e.type === "commit" || e.type === "replace") {
        if (e.type === "replace") { this.words = []; this.#break = undefined; }
        this.words = this.words.concat(this.#clean(e.words, true));  // a new array: callers keep the old one
        this.partial = [];
      }
    }
    return this;
  }
  // The engine sends breaks as "\n" / "\n\n" words; here they become a `break` on the word that follows.
  #clean(list, keep) {
    const out = [];
    let brk = this.#break;
    for (const w of list) {
      if (/^\n+$/.test(w.text)) { brk = w.text.length > 1 ? "paragraph" : "line"; continue; }
      const word = { text: w.text, start: w.start, end: w.end };
      if (w.join) word.join = true;
      if (brk) word.break = brk;
      brk = undefined;
      out.push(word);
    }
    if (keep) this.#break = brk;
    return out;
  }
  snapshot() {
    return { words: this.words, partial: this.partial, text: toText([...this.words, ...this.partial]) };
  }
}

export class TinyASR {
  /** Threads in use: 1 unless the page is cross-origin isolated (see README). */
  threads = 1;
  #worker;
  #base;
  #calls = new Map();
  #streams = new Map();
  #packs = new Map();
  #next = 1;
  #dead = null;

  /**
   * Starts the engine (about 3.5 MB on the first visit). Language packs download when first used.
   * options: { threads, modelBaseUrl, paragraphs }
   */
  static async create(options = {}) {
    const asr = new TinyASR();
    await asr.#start(options);
    return asr;
  }

  async #start({ threads, modelBaseUrl = MODEL_BASE_URL, paragraphs = true }) {
    this.#base = new URL(modelBaseUrl.replace(/\/?$/, "/"), document.baseURI).href;
    const isolated = globalThis.crossOriginIsolated && typeof SharedArrayBuffer === "function";
    const count = isolated ? Math.max(1, Math.min(threads ?? 4, navigator.hardwareConcurrency || 1)) : 1;
    const [vad, para] = await Promise.all([
      this.#file("silero_vad.onnx.gz"),
      paragraphs ? this.#file("tinypar.tpar.gz").catch(() => null) : null,
    ]);
    this.#worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.#worker.onmessage = ({ data }) => this.#receive(data);
    this.#worker.onerror = (ev) => this.#die(new Error(ev.message || "The speech engine failed to start"));
    try {
      ({ threads: this.threads } = await this.#call("init", { urls: WASM, threads: count, vad, para }));
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  /** Whether a language's pack is already on this device. */
  async isDownloaded(lang) {
    const cache = await openCache();
    return !!await cache?.match(this.#base + `${this.#language(lang).pack}.tzf.gz`);
  }

  /** Downloads (once) and loads the pack for a language. onProgress({ loaded, total }) in bytes. */
  loadModel(lang, { onProgress } = {}) {
    const { pack } = this.#language(lang);
    let entry = this.#packs.get(pack);
    if (!entry) {
      entry = { listeners: new Set() };
      entry.promise = this.#file(`${pack}.tzf.gz`, (p) => entry.listeners.forEach((fn) => fn(p)))
        .then((data) => this.#call("load", { pack, data }, [data]))
        .catch((err) => { this.#packs.delete(pack); throw err; });
      this.#packs.set(pack, entry);
    }
    if (onProgress) entry.listeners.add(onProgress);
    return entry.promise.finally(() => entry.listeners.delete(onProgress));
  }

  /** Frees a pack's memory (about 120 MB). It stays downloaded. */
  async unloadModel(lang) {
    const { pack } = this.#language(lang);
    const entry = this.#packs.get(pack);
    if (!entry) return;
    await entry.promise;
    await this.#call("unload", { pack });
    this.#packs.delete(pack);
  }

  /**
   * Transcribes a recording: File, Blob, ArrayBuffer, AudioBuffer, or 16 kHz mono Float32Array.
   * options: { lang, onUpdate({ words, text, progress }), onDownload, hint, beam, signal }
   */
  async transcribe(input, { lang, onUpdate, onDownload, hint, beam = 0, signal } = {}) {
    const language = this.#language(lang);
    const stop = () => { if (signal?.aborted) throw abortError(); };
    stop();
    const [decoded] = await Promise.all([decodeAudio(input), this.loadModel(lang, { onProgress: onDownload })]);
    stop();
    const pcm = decoded === input ? decoded.slice() : decoded;  // the worker takes ownership of what it is sent
    const duration = pcm.length / SAMPLE_RATE;
    const transcript = new Transcript(), sid = this.#next++;
    this.#streams.set(sid, ({ events, progress }) => {
      transcript.apply(events);
      if (!signal?.aborted) onUpdate?.({ ...transcript.snapshot(), progress });
    });
    const abort = () => this.#worker.postMessage({ type: "abort", sid });
    signal?.addEventListener("abort", abort);
    const began = performance.now();
    try {
      await this.#call("file", { sid, pack: language.pack, lang: language.code, beam, hint, pcm }, [pcm.buffer]);
      stop();
    } finally {
      signal?.removeEventListener("abort", abort);
      this.#streams.delete(sid);
    }
    const { words, text } = transcript.snapshot();
    return { text, words, duration, lang: language.code, elapsed: (performance.now() - began) / 1000 };
  }

  /**
   * Live recognition for audio you supply: push(Float32Array 16 kHz mono), then stop().
   * options: { lang, onUpdate({ words, partial, text }), onError, onDownload, hint, beam }
   */
  async stream({ lang, onUpdate, onError, onDownload, hint, beam = 1 } = {}) {
    const language = this.#language(lang);
    await this.loadModel(lang, { onProgress: onDownload });
    const transcript = new Transcript(), sid = this.#next++;
    let samples = 0, closing;
    this.#streams.set(sid, ({ events, error }) => {
      if (error) return onError?.(new Error(error));
      transcript.apply(events);
      onUpdate?.(transcript.snapshot());
    });
    try {
      await this.#call("open", { sid, pack: language.pack, lang: language.code, beam, hint });
    } catch (err) {
      this.#streams.delete(sid);
      throw err;
    }
    const close = async (discard) => {
      try {
        const events = await this.#call("close", { sid, discard });
        transcript.apply(events);
      } finally {
        this.#streams.delete(sid);
      }
      const { words, text } = transcript.snapshot();
      return { text, words, duration: samples / SAMPLE_RATE, lang: language.code };
    };
    return {
      push: (pcm) => {
        if (closing) return;
        samples += pcm.length;
        const copy = pcm.slice();
        this.#worker.postMessage({ type: "push", sid, pcm: copy }, [copy.buffer]);
      },
      /** Finishes the last words and returns { text, words, duration, lang }. */
      stop: () => (closing ??= close(false)),
      /** Ends without finishing the last words. */
      cancel: () => (closing ??= close(true)),
    };
  }

  /**
   * Listens to the microphone, or to a MediaStream given as `source`.
   * options: those of stream(), plus onLevel(peak 0..1), onEnded, source, constraints
   */
  async listen({ onLevel, onEnded, source, constraints, ...options } = {}) {
    const session = await this.stream(options);
    let mic;
    try {
      mic = await openMicrophone({
        source, constraints, onEnded,
        onChunk: (pcm) => {
          if (onLevel) {
            let peak = 0;
            for (const v of pcm) peak = Math.max(peak, Math.abs(v));
            onLevel(Math.min(1, peak));
          }
          session.push(pcm);
        },
      });
    } catch (err) {
      await session.cancel();
      throw err;
    }
    let stopping;
    const end = async (finish) => { await mic.close(); return finish(); };
    return {
      mediaStream: mic.stream,
      stop: () => (stopping ??= end(session.stop)),
      cancel: () => (stopping ??= end(session.cancel)),
    };
  }

  /** Shuts the engine down and frees its memory. */
  dispose() {
    this.#die(new Error("TinyASR was shut down"));
  }

  /** Deletes every downloaded pack from this device. */
  static async clearDownloads() {
    await globalThis.caches?.delete(CACHE);
  }

  #language(code) {
    const found = findLanguage(code);
    if (!found) {
      throw new Error(code ? `TinyASR has no model for "${code}"` : 'Say which language is spoken, for example { lang: "en" }');
    }
    return found;
  }

  #call(type, message, transfer = []) {
    if (this.#dead) return Promise.reject(this.#dead);
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#calls.set(id, { resolve, reject });
      this.#worker.postMessage({ id, type, ...message }, transfer);
    });
  }

  #receive(m) {
    if (m.sid) return this.#streams.get(m.sid)?.(m);
    const call = this.#calls.get(m.id);
    this.#calls.delete(m.id);
    if (m.error) call?.reject(new Error(m.error));
    else call?.resolve(m.result);
  }

  #die(reason) {
    if (this.#dead) return;
    this.#dead = reason;
    this.#worker?.terminate();
    for (const { reject } of this.#calls.values()) reject(reason);
    this.#calls.clear();
    this.#streams.clear();
  }

  // Fetches a model file (kept compressed in Cache Storage) and unpacks it.
  async #file(name, onProgress) {
    const url = this.#base + name, cache = await openCache();
    let blob = await (await cache?.match(url))?.blob();
    if (!blob) {
      let res;
      try { res = await fetch(url); } catch { throw new Error(`Could not download ${name}. Check your connection.`); }
      if (!res.ok) throw new Error(`Could not download ${name} (HTTP ${res.status})`);
      const total = FILE_BYTES[name] || Number(res.headers.get("content-length")) || 0;
      const reader = res.body.getReader(), parts = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        loaded += value.length;
        onProgress?.({ loaded, total: Math.max(total, loaded) });
      }
      blob = new Blob(parts);
      try {
        await cache?.put(url, new Response(blob));
        for (const old of await cache?.keys() ?? []) {  // drop the same file from an older model revision
          if (old.url !== url && old.url.endsWith("/" + name)) await cache.delete(old);
        }
      } catch (err) { console.warn("TinyASR could not keep the download:", err); }  // storage full or blocked
    }
    const magic = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    if (magic[0] !== 0x1f || magic[1] !== 0x8b) return blob.arrayBuffer();  // a server already unpacked it
    return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
}
