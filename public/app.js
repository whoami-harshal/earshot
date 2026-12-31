// The page. Everything about speech lives in ./tinyasr; this file is only the interface.
import { TinyASR, LANGUAGES, SAMPLE_RATE, decodeAudio, findLanguage, toSRT, toText, toVTT } from "./tinyasr/index.js";

const $ = (id) => document.getElementById(id);
const ui = Object.fromEntries(["language", "pack", "clock", "trace", "record", "open", "cancel", "file", "status",
  "progress", "source", "undo", "exports", "clear", "player", "empty", "transcript"].map((id) => [id, $(id)]));

let asr;
let mode = "starting";       // starting, ready, preparing, recording, finishing, transcribing
let job = null;              // AbortController of the file being transcribed
let mic = null;
let current = blank();       // the transcript on screen
let previous = null;         // what Clear or a new file replaced

function blank() {
  return { title: "Transcript", words: [], partial: [], duration: 0, peaks: [], url: null };
}

// ---- status -----------------------------------------------------------------------------------------------------
function setMode(next, message, isError = false) {
  mode = next;
  const idle = mode === "ready";
  document.body.classList.toggle("recording", mode === "recording");
  ui.record.disabled = !(idle || mode === "recording");
  ui.record.lastElementChild.textContent = mode === "recording" ? "Stop" : "Record";
  ui.open.disabled = ui.language.disabled = ui.clear.disabled = ui.undo.disabled = !idle;
  ui.cancel.hidden = mode !== "transcribing";
  if (idle) ui.progress.hidden = true;
  if (message !== undefined) say(message, isError);
}
function say(message, isError = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle("error", isError);
}
function progress(value) {
  ui.progress.hidden = false;
  ui.progress.value = value;
}
const mb = (bytes) => (bytes / 1e6).toFixed(0);
const showDownload = ({ loaded, total }) => {
  progress(loaded / total);
  say(loaded < total ? `Downloading language: ${mb(loaded)} of ${mb(total)} MB` : "Loading language…");
};
const clock = (s) => {
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
function explain(err) {
  if (err.name === "NotAllowedError") return "Microphone access is blocked. Allow it in your browser's site settings, then press Record.";
  if (err.name === "NotFoundError") return "No microphone found. Connect one, then press Record.";
  if (err.name === "NotReadableError") return "Another app is using the microphone. Close it, then press Record.";
  return err.message;
}

// ---- language ---------------------------------------------------------------------------------------------------
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private window */ } },
};
for (const l of LANGUAGES) ui.language.add(new Option(l.name, l.code));
ui.language.value = (findLanguage(store.get("language")) || findLanguage(navigator.language) || findLanguage("en")).code;
const lang = () => ui.language.value;

async function describePack() {
  const l = findLanguage(lang());
  const saved = await asr.isDownloaded(l.code);
  if (l.code === lang()) ui.pack.textContent = saved ? "Saved on this device" : `${mb(l.bytes)} MB download, once`;
}
let loadedLang = null;
/** Keeps a single pack in memory: each one takes about 120 MB. */
async function prepare() {
  const next = findLanguage(lang());
  if (loadedLang && loadedLang.pack !== next.pack) await asr.unloadModel(loadedLang.code);
  loadedLang = next;
  await asr.loadModel(next.code, { onProgress: showDownload });
  ui.progress.hidden = true;
  describePack();
}
ui.language.onchange = () => { store.set("language", lang()); describePack(); };

// ---- transcript -------------------------------------------------------------------------------------------------
const PAUSE = 1.6;  // a longer silence starts a new block
let drawn = { count: 0, last: null, spans: [] };
const partialEl = Object.assign(document.createElement("span"), { className: "partial" });

function addBlock(start) {
  const block = document.createElement("div"), time = document.createElement("time"), p = document.createElement("p");
  block.className = "block";
  time.textContent = clock(start);
  p.dir = "auto";
  block.append(time, p);
  ui.transcript.append(block);
  return p;
}
function render() {
  const { words, partial } = current;
  // Words are only ever appended, except when the engine revises a finished recording: then draw it all again.
  if (drawn.count > words.length || (drawn.count && words[drawn.count - 1] !== drawn.last)) {
    ui.transcript.replaceChildren();
    drawn = { count: 0, last: null, spans: [] };
  }
  partialEl.remove();
  let p = ui.transcript.lastElementChild?.lastElementChild;
  if (p && !p.childNodes.length) { p.parentElement.remove(); p = null; }  // it only held unfinished words
  const place = (w, before) => {
    if (!p || !before || w.break || w.start - before.end > PAUSE) { p = addBlock(w.start); return ""; }
    return w.join ? "" : " ";
  };
  for (let i = drawn.count; i < words.length; i++) {
    const gap = place(words[i], words[i - 1]);
    const span = document.createElement("span");
    span.textContent = words[i].text;
    span.dataset.i = i;
    p.append(gap, span);
    drawn.spans.push(span);
  }
  drawn.count = words.length;
  drawn.last = words[words.length - 1] || null;
  if (partial.length) {
    const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 80;
    if (!p) p = addBlock(partial[0].start);
    partialEl.textContent = (p.childNodes.length ? " " : "") + toText(partial.map((w) => ({ ...w, break: undefined })));
    p.append(partialEl);
    if (atEnd && mode === "recording") scrollTo(0, document.documentElement.scrollHeight);
  }
  const has = words.length > 0;
  ui.empty.hidden = has || partial.length > 0;
  ui.exports.hidden = !has;
  ui.undo.hidden = !previous || has;
  ui.source.textContent = current.title;
  ui.transcript.classList.toggle("playable", !!current.url);
  ui.player.hidden = !current.url;
}
function show(next) {
  if (!ui.player.paused) ui.player.pause();
  current = next;
  if (current.url) ui.player.src = current.url; else ui.player.removeAttribute("src");
  ui.clock.textContent = clock(current.duration);
  ui.transcript.replaceChildren();
  drawn = { count: 0, last: null, spans: [] };
  render();
  draw();
}
/** Puts the current transcript aside (it can be brought back) and shows another. */
function replaceWith(next) {
  if (current.words.length) {
    if (previous?.url) URL.revokeObjectURL(previous.url);
    previous = current;
  } else if (current.url) URL.revokeObjectURL(current.url);
  show(next);
}
ui.clear.onclick = () => { replaceWith(blank()); say("Cleared."); };
ui.undo.onclick = () => { const back = previous; previous = null; show(back); say("Previous transcript restored."); };

// ---- level trace ------------------------------------------------------------------------------------------------
const PEAKS_PER_SECOND = 25;
function draw() {
  const { clientWidth: w, clientHeight: h } = ui.trace, scale = devicePixelRatio || 1;
  if (!w) return;
  ui.trace.width = w * scale; ui.trace.height = h * scale;
  const g = ui.trace.getContext("2d"), css = getComputedStyle(document.documentElement);
  g.scale(scale, scale);
  const step = 3, bars = Math.floor(w / step), { peaks, duration } = current;
  const live = !current.url;
  const from = live ? Math.max(0, peaks.length - bars) : 0;
  const played = live ? -1 : (ui.player.currentTime / (duration || 1)) * bars;
  const ink = css.getPropertyValue("--ink"), quiet = css.getPropertyValue("--trace");
  for (let i = 0; i < bars; i++) {
    let peak = 0;
    if (live) peak = peaks[from + i] ?? -1;
    else for (let k = Math.floor((i / bars) * peaks.length), end = ((i + 1) / bars) * peaks.length; k < end; k++) peak = Math.max(peak, peaks[k]);
    const tall = peak < 0 ? 1 : Math.max(2, Math.sqrt(peak) * (h - 20));
    g.globalAlpha = peak < 0 ? 0.35 : 1;
    g.fillStyle = i < played || (live && mode === "recording") ? ink : quiet;
    g.fillRect(i * step, (h - tall) / 2, 2, tall);
  }
  ui.trace.classList.toggle("seekable", !live);
}
let queued = false;
function drawSoon() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; draw(); });
}
function peaksOf(pcm) {
  const size = SAMPLE_RATE / PEAKS_PER_SECOND, out = [];
  for (let i = 0; i < pcm.length; i += size) {
    let peak = 0;
    for (let k = i, end = Math.min(i + size, pcm.length); k < end; k++) peak = Math.max(peak, Math.abs(pcm[k]));
    out.push(Math.min(1, peak));
  }
  return out;
}
new ResizeObserver(drawSoon).observe(ui.trace);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawSoon);

// ---- recording --------------------------------------------------------------------------------------------------
const shift = (words, by) => (by ? words.map((w) => ({ ...w, start: w.start + by, end: w.end + by })) : words);

async function record() {
  setMode("preparing", "Getting ready…");
  try {
    await prepare();
    // Another recording continues the transcript; after a file, it starts a new one.
    if (current.url) replaceWith(blank());
    const take = current, offset = take.duration, before = take.words;
    let loudest = 0, shifted = [], seen = [];
    const update = ({ words, partial }) => {
      // Shift each word once, so that render() can tell appended words from revised ones.
      if (words[seen.length - 1] !== seen[seen.length - 1]) { shifted = []; seen = []; }
      shifted.push(...shift(words.slice(seen.length), offset).map((w) => ({ ...w })));
      seen = words.slice();
      take.words = before.concat(shifted);
      take.partial = shift(partial, offset);
      render();
    };
    mic = await asr.listen({
      lang: lang(),
      onUpdate: update,
      onError: (err) => stop(err.message),
      onEnded: () => stop("The microphone was disconnected."),
      onLevel(peak) {
        take.peaks.push(peak);
        loudest = Math.max(loudest, peak);
        take.duration += 1 / PEAKS_PER_SECOND;
        ui.clock.textContent = clock(take.duration);
        if (loudest < 0.002 && take.duration - offset > 3) say("No sound yet. Check that the right microphone is on and not muted.");
        else if (ui.status.textContent.startsWith("No sound")) say("Listening…");
        drawSoon();
      },
    });
    mic.update = update;
    setMode("recording", "Listening…");
  } catch (err) {
    setMode("ready", explain(err), true);
  }
}
async function stop(problem) {
  if (mode !== "recording") return;
  const session = mic;
  mic = null;
  setMode("finishing", "Finishing the last words…");
  try {
    const { words } = await session.stop();
    session.update({ words, partial: [] });
    setMode("ready", problem || (current.words.length ? "Done." : "No speech was heard."), !!problem);
  } catch (err) {
    setMode("ready", explain(err), true);
  }
  drawSoon();
}
ui.record.onclick = () => (mode === "recording" ? stop() : record());

// ---- files ------------------------------------------------------------------------------------------------------
async function transcribe(file) {
  if (mode !== "ready") return;
  job = new AbortController();
  const { signal } = job;
  setMode("preparing", "Reading the file…");
  try {
    const pcm = await decodeAudio(file);
    await prepare();
    const take = { title: file.name || "Recording", words: [], partial: [], duration: pcm.length / SAMPLE_RATE, peaks: peaksOf(pcm), url: URL.createObjectURL(file) };
    replaceWith(take);
    setMode("transcribing", "Transcribing…");
    progress(0);
    const { words, elapsed, duration } = await asr.transcribe(pcm, {
      lang: lang(), signal,
      onUpdate(u) {
        take.words = u.words;
        progress(u.progress);
        render();
      },
    });
    take.words = words;
    render();
    setMode("ready", words.length
      ? `Done in ${elapsed.toFixed(1)} s, ${Math.round(duration / elapsed)}× faster than playing it. Select a word to hear it.`
      : "No speech was found in that file.");
  } catch (err) {
    setMode("ready", err.name === "AbortError" ? "Cancelled." : explain(err), err.name !== "AbortError");
  }
  job = null;
}
ui.open.onclick = () => ui.file.click();
ui.cancel.onclick = () => job?.abort();
ui.file.onchange = () => { const [f] = ui.file.files; ui.file.value = ""; if (f) transcribe(f); };

let dragDepth = 0;
const hasFile = (ev) => ev.dataTransfer?.types.includes("Files");
addEventListener("dragenter", (ev) => { if (hasFile(ev)) { dragDepth++; document.body.classList.add("dropping"); } });
addEventListener("dragleave", (ev) => { if (hasFile(ev) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dropping"); } });
addEventListener("dragover", (ev) => ev.preventDefault());
addEventListener("drop", (ev) => {
  ev.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dropping");
  const [f] = ev.dataTransfer.files;
  if (f && mode !== "ready") say("Finish what's running first, then drop the file again.");
  else if (f) transcribe(f);
});

// ---- playback ---------------------------------------------------------------------------------------------------
ui.transcript.addEventListener("click", (ev) => {
  const i = ev.target.dataset?.i;
  if (i === undefined || !current.url || !getSelection().isCollapsed) return;
  ui.player.currentTime = current.words[i].start;
  ui.player.play();
});
ui.trace.addEventListener("click", (ev) => {
  if (current.url) ui.player.currentTime = (ev.offsetX / ui.trace.clientWidth) * current.duration;
});
let nowEl = null;
ui.player.addEventListener("timeupdate", () => {
  const t = ui.player.currentTime, { words } = current;
  let lo = 0, hi = words.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (words[mid].start <= t) lo = mid + 1; else hi = mid; }
  const next = drawn.spans[lo - 1] || null;
  if (next !== nowEl) { nowEl?.classList.remove("now"); next?.classList.add("now"); nowEl = next; }
  drawSoon();
});

// ---- export -----------------------------------------------------------------------------------------------------
ui.exports.addEventListener("click", async (ev) => {
  const kind = ev.target.dataset.export;
  if (!kind) return;
  const { words, title } = current;
  if (kind === "copy") {
    try { await navigator.clipboard.writeText(toText(words)); say("Copied."); }
    catch { say("The browser blocked copying. Select the text and copy it instead.", true); }
    return;
  }
  const body = { txt: toText, srt: toSRT, vtt: toVTT }[kind](words);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type: "text/plain;charset=utf-8" }));
  link.download = `${title.replace(/\.[^.]+$/, "")}.${kind}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  say(`Saved ${link.download}.`);
});

// ---- start ------------------------------------------------------------------------------------------------------
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});  // lets the page open offline
addEventListener("beforeunload", (ev) => { if (mode === "recording" || mode === "transcribing") ev.preventDefault(); });
render();
try {
  asr = await TinyASR.create();
  await describePack();
  setMode("ready", "Ready.");
} catch (err) {
  setMode("starting", `Could not start: ${err.message} Reload the page to try again.`, true);
}
