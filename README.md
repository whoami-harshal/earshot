# Earshot

Private speech to text in your browser. No server, no API key, and it works offline once your language is downloaded.

**[Try it: earshot-tan.vercel.app](https://earshot-tan.vercel.app)**

![Earshot showing the transcript of an audio file, with the word being played highlighted](docs/screenshot.png)

- Transcribe live from the microphone, or from an audio or video file.
- 94 language choices, regional variants included. Each is a 30 to 40 MB download, once.
- Click a word to hear it, and export to TXT, SRT or VTT.
- Your audio never leaves the device.

Earshot is built on [TinyASR](https://github.com/dkaraush/tinyasr), which provides the speech models and the engine.
This project adds the app and a small library for using them in any web page.

## Run it

```
npm run dev
```

Then open http://localhost:3000. It needs Node 18 or later, and there is nothing to install.

## Put it on Vercel

Import the repository at [vercel.com/new](https://vercel.com/new) and press Deploy; `vercel.json` already has the settings.
After that, every push to `main` updates the site. To deploy from your computer instead, run `npx vercel --prod`.

## Use it in your own project

Copy `public/tinyasr/` into your project. It has no dependencies and includes TypeScript types.

```js
import { TinyASR } from "./tinyasr/index.js";

const asr = await TinyASR.create();
const { text } = await asr.transcribe(file, { lang: "en" });
```

[Its README](public/tinyasr/README.md) covers the microphone, React, Next.js and hosting the models yourself.

## What's here

| Path | What it is |
| --- | --- |
| `public/tinyasr/` | The reusable speech library. |
| `public/index.html`, `app.js`, `style.css` | The Earshot interface. |
| `public/sw.js` | Lets the site open without a connection after the first visit. |
| `vercel.json` | Hosting settings, including the headers that allow several threads. |
| `dev-server.mjs` | Local server that sends the same headers. |

## Limits

- You choose the spoken language; it is not detected.
- The microphone needs `https://` or `localhost`.
- Accuracy varies by language. TinyASR publishes [its benchmark](https://dkaraush.github.io/tinyasr/benchmark.html).

## Licence

Apache-2.0, the same as TinyASR. See [LICENSE](LICENSE).
