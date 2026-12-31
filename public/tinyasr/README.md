# tinyasr: speech to text in the browser

Copy this folder into any project. It has no dependencies, needs no server and no API key.
Audio stays on the device. It runs [TinyASR](https://github.com/dkaraush/tinyasr) in a Web Worker.

## Transcribe a file

```js
import { TinyASR, toSRT } from "./tinyasr/index.js";

const asr = await TinyASR.create();          // create once and reuse

const { text, words } = await asr.transcribe(file, {
  lang: "en",
  onDownload: ({ loaded, total }) => {},     // first use of a language only
  onUpdate: ({ text, progress }) => {},      // progress is 0 to 1
});

const subtitles = toSRT(words);              // also toVTT, toText, toCues
```

`file` can be a File, Blob, ArrayBuffer, AudioBuffer, or a 16 kHz mono `Float32Array`.
Pass `signal` from an `AbortController` to cancel.

## Listen to the microphone

```js
const mic = await asr.listen({
  lang: "hi",
  onUpdate: ({ words, partial, text }) => {},  // partial words may still change
  onLevel: (peak) => {},                       // 0 to 1, for a meter
});
const { text } = await mic.stop();
```

To transcribe a call or a shared tab, pass its `MediaStream` as `source`.
If you already have audio samples, use `asr.stream()`, then `push(samples)` and `stop()`.

## React

```jsx
import { useEffect, useRef, useState } from "react";
import { TinyASR } from "./tinyasr/index.js";

let engine;
const getEngine = () => (engine ??= TinyASR.create());

export function Dictate({ lang = "en" }) {
  const mic = useRef(null);
  const [on, setOn] = useState(false);
  const [text, setText] = useState("");
  useEffect(() => () => { mic.current?.cancel(); }, []);

  async function toggle() {
    if (mic.current) {
      const result = await mic.current.stop();
      mic.current = null;
      setText(result.text);
      setOn(false);
    } else {
      const asr = await getEngine();
      mic.current = await asr.listen({ lang, onUpdate: (u) => setText(u.text) });
      setOn(true);
    }
  }
  return <><button onClick={toggle}>{on ? "Stop" : "Dictate"}</button><p>{text}</p></>;
}
```

In Next.js, start the file with `"use client"`. If a bundler has trouble with the worker or the `.wasm` files,
put this folder in `public/` and load it untouched:

```js
const { TinyASR } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "/tinyasr/index.js");
```

## Good to know

- **Secure page:** the microphone only works on `https://` or `localhost`.
- **Speed:** with these two headers on your pages it uses up to 4 threads. Without them it still works, on one.
  ```
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  ```
  They also block embeds and images from other sites that don't allow it, so leave them out if something breaks.
- **Languages:** `LANGUAGES` lists every `{ code, name, pack, bytes }`. The language must be chosen; it is not detected.
- **Downloads:** each language is 30 to 40 MB, fetched once from Hugging Face and kept in the browser.
  `asr.isDownloaded(lang)` checks for it, and `TinyASR.clearDownloads()` removes everything.
- **Memory:** a loaded language takes about 120 MB. Free it with `asr.unloadModel(lang)`, or everything with `asr.dispose()`.
- **Hosting the models yourself:** put the `.gz` files from
  [the model page](https://huggingface.co/TelegramMessenger/TinyASR/tree/main/models) in a folder and use
  `TinyASR.create({ modelBaseUrl: "/models/" })`.
- **Browsers:** needs WebAssembly SIMD and `DecompressionStream` (Safari 16.4 or later, and current Chrome, Edge and Firefox).

## Credits

The engine (`wasm/`, from [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr) at commit
`c2e03f26442ab2e4b9e14c3919a85eede2f86d84`) and the models are Apache-2.0. See `LICENSE`.
