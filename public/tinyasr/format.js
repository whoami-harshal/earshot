// Turning recognized words into text and subtitles.

/** Words as plain text, with the model's line and paragraph breaks. */
export function toText(words) {
  let out = "";
  words.forEach((w, i) => {
    if (i) out += w.break === "paragraph" ? "\n\n" : w.break === "line" ? "\n" : w.join ? "" : " ";
    out += w.text;
  });
  return out;
}

const SENTENCE_END = /[.!?…。？！।۔؟።]["'”’»)]*$/;
const width = (s) => [...s].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(c) ? 2 : 1), 0);

/** Groups words into subtitle cues: { start, end, text }. */
export function toCues(words, { maxChars = 80, maxSeconds = 6, maxGap = 0.8 } = {}) {
  const cues = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    cues.push({
      start: group[0].start,
      end: Math.max(group[group.length - 1].end, group[0].start + 0.2),
      text: toText(group.map((w) => ({ ...w, break: undefined }))),
    });
    group = [];
  };
  for (const w of words) {
    if (group.length) {
      const last = group[group.length - 1];
      const long = width(toText(group)) + width(w.text) + 1 > maxChars || w.end - group[0].start > maxSeconds;
      if (w.break || w.start - last.end > maxGap || SENTENCE_END.test(last.text) || (long && !w.join)
        || (long && group.length > maxChars / 2)) flush();
    }
    group.push(w);
  }
  flush();
  return cues;
}

/** 3723.5 -> "01:02:03,500" */
export function timestamp(seconds, separator = ",") {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${separator}${p(ms % 1000, 3)}`;
}

export const toSRT = (words, options) => toCues(words, options)
  .map((c, i) => `${i + 1}\n${timestamp(c.start)} --> ${timestamp(c.end)}\n${c.text}\n`).join("\n");

export const toVTT = (words, options) => "WEBVTT\n\n" + toCues(words, options)
  .map((c) => `${timestamp(c.start, ".")} --> ${timestamp(c.end, ".")}\n${c.text}\n`).join("\n");
