// The published TinyASR model packs and the languages inside each one.
// Files: https://huggingface.co/TelegramMessenger/TinyASR (Apache-2.0), pinned to one revision
// so a later upload there can't change or break a deployed site.

export const MODEL_REVISION = "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239";
export const MODEL_BASE_URL =
  `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${MODEL_REVISION}/models/`;

// file name -> download size in bytes (gzip)
export const FILE_BYTES = {
  "silero_vad.onnx.gz": 1936861,
  "tinypar.tpar.gz": 714826,
};

// pack id -> [download bytes, { language code: English name }]
const CATALOGUE = {
  "en-ru-uk": [33400935, { en: "English", ru: "Russian", uk: "Ukrainian" }],
  "en-es-it-pt": [32201841, { es: "Spanish", it: "Italian", pt: "Portuguese" }],
  "fr-de": [32274593, { fr: "French", de: "German" }],
  "hi-mr-ur": [31845582, {
    hi: "Hindi", "hi-Deva": "Hindi (Devanagari only)",
    mr: "Marathi", "mr-Deva": "Marathi (Devanagari only)", ur: "Urdu",
  }],
  "ar": [31288180, {
    ar: "Arabic", "ar-EG": "Arabic (Egypt)", "ar-Levantine": "Arabic (Levantine)",
    "ar-Gulf": "Arabic (Gulf)", "ar-IQ": "Arabic (Iraq)", "ar-MA": "Arabic (Morocco)",
    "ar-DZ": "Arabic (Algeria)", "ar-TN": "Arabic (Tunisia)", "ar-LY": "Arabic (Libya)",
    "ar-SD": "Arabic (Sudan)", "ar-YE": "Arabic (Yemen)", "ar-MR": "Arabic (Mauritania)",
  }],
  "zh": [37248428, { "zh-Hans": "Chinese (Simplified)", "zh-Hant": "Chinese (Traditional)" }],
  "yue": [39728127, { yue: "Cantonese" }],
  "ja": [38764152, { ja: "Japanese", "ja-Hira": "Japanese (Hiragana)", "ja-Kana": "Japanese (Katakana)" }],
  "ko": [37771646, { ko: "Korean" }],
  "vi": [36794068, { vi: "Vietnamese" }],
  "th-lo": [36804870, { th: "Thai", lo: "Lao" }],
  "id-ms": [31307736, { id: "Indonesian", ms: "Malay" }],
  "bn": [35834382, { bn: "Bengali" }],
  "ta-te-kn-ml": [38749394, { ta: "Tamil", te: "Telugu", kn: "Kannada", ml: "Malayalam" }],
  "gu-bn-pa-si-or-as": [38290793, {
    gu: "Gujarati", pa: "Punjabi", si: "Sinhala", or: "Odia", as: "Assamese",
  }],
  "fa": [35815690, { fa: "Persian" }],
  "tr-az": [31313496, { tr: "Turkish", az: "Azerbaijani" }],
  "pl-cs-sk": [31813763, { pl: "Polish", cs: "Czech", sk: "Slovak" }],
  "nl-sv-no-da-is-af": [38278216, {
    nl: "Dutch", sv: "Swedish", "no-Bokmål": "Norwegian (Bokmål)", "no-Nynorsk": "Norwegian (Nynorsk)",
    da: "Danish", is: "Icelandic", af: "Afrikaans",
  }],
  "bg-sr-hr-bs-sl-mk": [36792910, {
    bg: "Bulgarian", sr: "Serbian (Cyrillic)", sr_latn: "Serbian (Latin)", hr: "Croatian",
    bs: "Bosnian", sl: "Slovenian", mk: "Macedonian",
  }],
  "hu-fi-et": [37774766, { hu: "Hungarian", fi: "Finnish", et: "Estonian" }],
  "ro-sq": [36809390, { ro: "Romanian", sq: "Albanian" }],
  "el": [35845004, { el: "Greek" }],
  "he": [37799563, { he: "Hebrew" }],
  "ka-hy": [36813389, { ka: "Georgian", hy: "Armenian" }],
  "lt-lv": [36807639, { lt: "Lithuanian", lv: "Latvian" }],
  "be": [36771925, { be: "Belarusian" }],
  "uz": [34192838, { "uz-Latn": "Uzbek (Latin)", "uz-Latin-Russian": "Uzbek (Latin, mixed with Russian)", "uz-Cyrl": "Uzbek (Cyrillic)" }],
  "kk-ky": [37766858, { kk: "Kazakh", ky: "Kyrgyz" }],
  "tt-ba": [37754681, { tt: "Tatar", ba: "Bashkir" }],
  "tg": [36742394, { tg: "Tajik" }],
  "tk": [36778359, { tk: "Turkmen" }],
  "mn": [36715471, { mn: "Mongolian" }],
  "ku": [36787158, { "ku-Kurmanji": "Kurdish (Kurmanji)", "ku-Sorani": "Kurdish (Sorani)" }],
  "my": [35838550, { my: "Burmese" }],
  "en-km": [30127841, { km: "Khmer" }],
  "am": [36730123, { am: "Amharic" }],
};

/** Every language on offer, sorted by name: { code, name, pack, bytes }. */
export const LANGUAGES = [];
for (const [pack, [bytes, langs]] of Object.entries(CATALOGUE)) {
  FILE_BYTES[`${pack}.tzf.gz`] = bytes;
  for (const [code, name] of Object.entries(langs)) LANGUAGES.push({ code, name, pack, bytes });
}
LANGUAGES.sort((a, b) => a.name.localeCompare(b.name, "en"));

/** Finds a language by code: exact first ("uz-Cyrl"), then by its base ("en-US" -> "en", "uz" -> "uz-Latn"). */
export function findLanguage(code) {
  const want = String(code || "").toLowerCase();
  if (!want) return null;
  const base = want.split(/[-_]/)[0];
  return LANGUAGES.find((l) => l.code.toLowerCase() === want)
    || LANGUAGES.find((l) => l.code.toLowerCase() === base)
    || Object.values(CATALOGUE).flatMap(([, langs]) => Object.keys(langs))
      .filter((c) => c.toLowerCase().split(/[-_]/)[0] === base)
      .map((c) => LANGUAGES.find((l) => l.code === c))[0]
    || null;
}
