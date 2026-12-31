// Runs the TinyASR WebAssembly engine off the main thread. index.js is the only thing that talks to it.
// Self-contained on purpose (no imports), so every bundler can emit it as is.
//
// Threading and the C API calls follow the official demo (github.com/dkaraush/tinyasr, Apache-2.0).

let x;             // the engine's exports
let memory;        // its memory (replaced views after growth: always read memory.buffer fresh)
let helpers = 0;   // extra threads running
let vad, para;     // Silero voice detection and paragraph model bytes, shared by every pack
const packs = new Map();     // pack id -> { ptr, users }
const sessions = new Map();  // live session id -> { ptr, pack }
const aborted = new Set();   // file jobs asked to stop

// ---- memory helpers -------------------------------------------------------------------------------------------
const bytes = () => new Uint8Array(memory.buffer);
function readString(ptr) {
  if (!ptr) return "";
  const m = bytes();
  let end = ptr;
  while (m[end]) end++;
  return new TextDecoder().decode(m.slice(ptr, end));  // slice: TextDecoder refuses shared memory
}
function withBytes(data, fn) {
  const n = data.length, ptr = x.tinyasr_alloc(n);
  if (!ptr) throw new Error("Out of memory");
  bytes().set(data, ptr);
  try { return fn(ptr, n); } finally { x.tinyasr_dealloc(ptr, n); }
}
const withString = (s, fn) => withBytes(new TextEncoder().encode(s + "\0"), fn);
const withPcm = (pcm, fn) =>
  withBytes(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), (ptr) => fn(ptr, pcm.length));
/** Calls fn(errPtr, errLen); a falsy result becomes an exception with the engine's own reason. */
function checked(fn, fallback) {
  return withBytes(new Uint8Array(512), (err, n) => {
    const result = fn(err, n);
    if (!result) throw new Error(readString(err) || fallback);
    return result;
  });
}

// ---- threads --------------------------------------------------------------------------------------------------
// One parallel step at a time: ctl = [step, count, next task, helpers done, task, ctx].
const SPINS = 2000;
const HELPER = `onmessage = (ev) => {
  const w = ev.data;
  const e = new WebAssembly.Instance(w.module, { env: { memory: w.memory, now: () => performance.now() / 1000,
    parallel_for: () => { throw new Error("nested parallel step"); } } }).exports;
  e.__stack_pointer.value = w.stackTop;
  e.__wasm_init_tls(w.tls);
  postMessage("up");
  const ctl = w.ctl;
  let seen = 0;
  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) if (k > ${SPINS}) Atomics.wait(ctl, 0, seen);
    seen = Atomics.load(ctl, 0);
    const n = ctl[1], task = ctl[4], ctx = ctl[5];
    for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; e.tinyasr_web_task(task, ctx, i); }
    Atomics.add(ctl, 3, 1);
    Atomics.notify(ctl, 3);
  }
};`;

const now = () => performance.now() / 1000;

async function compile(urls) {
  // The relaxed-SIMD build is faster with the same results; browsers without it reject the module.
  let failure;
  for (const url of urls) {
    try { return await WebAssembly.compile(await fetchBytes(url)); } catch (err) { failure = err; }
  }
  throw failure;
}
async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status})`);
  return res.arrayBuffer();
}

async function startThreaded(urls, threads) {
  const module = await compile(urls);
  const shared = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });  // limits set by the build
  const ctl = new Int32Array(new SharedArrayBuffer(64));
  const count = threads - 1;
  let runTask;
  const parallel_for = (n, task, ctx) => {
    ctl[1] = n; ctl[4] = task; ctl[5] = ctx;
    Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
    Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
    for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
    for (let k = 0, done; (done = Atomics.load(ctl, 3)) < count; k++) if (k > SPINS) Atomics.wait(ctl, 3, done, 1);
  };
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: shared, now, parallel_for } });
  runTask = exports.tinyasr_web_task;

  const src = URL.createObjectURL(new Blob([HELPER], { type: "text/javascript" }));
  const started = [];
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("threads did not start in time")), 10000);
      let up = 0;
      for (let i = 0; i < count; i++) {
        const w = new Worker(src);
        started.push(w);
        w.onerror = (ev) => { ev.preventDefault(); reject(new Error(ev.message || "a thread failed to start")); };
        w.onmessage = () => { if (++up === count) resolve(); };
        const stack = 1 << 20;
        w.postMessage({
          module, memory: shared, ctl,
          stackTop: exports.tinyasr_alloc(stack) + stack,
          tls: exports.tinyasr_alloc(exports.__tls_size.value),
        });
      }
    });
  } catch (err) {
    started.forEach((w) => w.terminate());
    throw err;
  } finally {
    clearTimeout(timer);
    URL.revokeObjectURL(src);
  }
  x = exports; memory = shared; helpers = count;
}

async function startSingle(urls) {
  const { exports } = await WebAssembly.instantiate(await compile(urls), { env: { now } });
  x = exports; memory = exports.memory; helpers = 0;
}

// ---- recognition ----------------------------------------------------------------------------------------------
function loadPack(id, data) {
  if (packs.has(id)) return;
  const ptr = withBytes(new Uint8Array(data), (a, an) => withBytes(vad, (v, vn) =>
    checked((e, en) => x.tinyasr_load(a, an, v, vn, e, en), `Could not load the ${id} model`)));
  if (para) withBytes(para, (p, n) => withBytes(new Uint8Array(512), (e, en) => {
    if (!x.tinyasr_set_para(ptr, p, n, e, en)) console.warn("TinyASR paragraphs are off:", readString(e));
  }));
  if (helpers) x.tinyasr_set_parallel_for(ptr, x.tinyasr_web_parallel_for(), 0, helpers + 1);
  packs.set(id, { ptr, users: 0 });
}
function pack(id) {
  const p = packs.get(id);
  if (!p) throw new Error(`The ${id} model is not loaded`);
  return p;
}
/** The pack's own spelling of a language code; a pack with a single language needs no match. */
function modelLang(ptr, lang) {
  const codes = Array.from({ length: x.tinyasr_lang_count(ptr) }, (_, i) => readString(x.tinyasr_lang(ptr, i)));
  return codes.find((c) => c.toLowerCase() === lang.toLowerCase()) ?? (codes.length === 1 ? codes[0] : lang);
}
function setHint(fn, ptr, hint) {
  if (hint) withString(hint, (h) => fn(ptr, h, 0, 0, 0));
}

function openSession({ sid, pack: id, lang, beam, hint }) {
  const p = pack(id);
  const ptr = withString(modelLang(p.ptr, lang), (l) =>
    checked((e, en) => x.tinyasr_session_new(p.ptr, l, x.tinyasr_clock(), beam, 0, e, en), "Could not start listening"));
  setHint(x.tinyasr_session_set_context, ptr, hint);
  p.users++;
  sessions.set(sid, { ptr, pack: p });
}
function closeSession({ sid, discard }) {
  const s = sessions.get(sid);
  if (!s) return [];
  sessions.delete(sid);
  try { return discard ? [] : JSON.parse(readString(x.tinyasr_session_finish(s.ptr)) || "[]"); }
  finally { x.tinyasr_session_free(s.ptr); s.pack.users--; }
}

// Lets queued messages in (an abort, live audio) between steps of a long file.
const channel = new MessageChannel();
const breathe = () => new Promise((resolve) => { channel.port1.onmessage = resolve; channel.port2.postMessage(0); });
let fileQueue = Promise.resolve();  // one file at a time: they would only slow each other down

async function transcribe({ sid, pack: id, lang, beam, hint, pcm }) {
  const p = pack(id), seconds = pcm.length / 16000;
  const f = withString(modelLang(p.ptr, lang), (l) =>
    checked((e, en) => x.tinyasr_file_new(p.ptr, l, beam, e, en), "Could not start transcribing"));
  p.users++;
  try {
    setHint(x.tinyasr_file_set_context, f, hint);
    const drain = async () => {
      for (;;) {
        if (aborted.has(sid)) return false;
        const json = x.tinyasr_file_next(f);
        if (!json) return true;
        postMessage({
          sid, events: [{ type: "commit", words: JSON.parse(readString(json)) }],
          progress: Math.min(1, x.tinyasr_file_position(f) / seconds),
        });
        await breathe();
      }
    };
    const step = 16000 * 5;
    for (let at = 0; at < pcm.length; at += step) {
      withPcm(pcm.subarray(at, at + step), (ptr, n) => x.tinyasr_file_push(f, ptr, n));
      if (!await drain()) return;
      await breathe();
    }
    x.tinyasr_file_finish(f);
    await drain();
  } finally {
    x.tinyasr_file_free(f);
    p.users--;
    aborted.delete(sid);
  }
}

const calls = {
  async init({ urls, threads, vad: v, para: p }) {
    vad = new Uint8Array(v);
    para = p && new Uint8Array(p);
    if (threads > 1) {
      try { await startThreaded(urls.threaded, threads); }
      catch (err) { console.warn("TinyASR is using one thread:", err); }
    }
    if (!x) await startSingle(urls.single);
    return { threads: helpers + 1 };
  },
  load: ({ pack: id, data }) => loadPack(id, data),
  unload({ pack: id }) {
    const p = packs.get(id);
    if (!p) return;
    if (p.users) throw new Error(`The ${id} model is in use`);
    packs.delete(id);
    x.tinyasr_free(p.ptr);
  },
  open: openSession,
  close: closeSession,
  file(m) {
    const job = fileQueue.then(() => transcribe(m));
    fileQueue = job.catch(() => {});
    return job;
  },
};

onmessage = async ({ data: m }) => {
  if (m.type === "push") {  // live audio: no reply, only events
    const s = sessions.get(m.sid);
    if (!s) return;
    try {
      const events = JSON.parse(withPcm(m.pcm, (p, n) => readString(x.tinyasr_session_push(s.ptr, p, n))) || "[]");
      if (events.length) postMessage({ sid: m.sid, events });
    } catch (err) { postMessage({ sid: m.sid, error: String(err?.message || err) }); }
    return;
  }
  if (m.type === "abort") { aborted.add(m.sid); return; }
  try { postMessage({ id: m.id, result: await calls[m.type](m) }); }
  catch (err) { postMessage({ id: m.id, error: String(err?.message || err) }); }
};
