export interface Word {
  text: string;
  /** Seconds from the start of the recording. */
  start: number;
  end: number;
  /** Attaches to the previous word without a space (Chinese, Khmer and similar). */
  join?: true;
  /** The model starts a new line or paragraph before this word. */
  break?: "line" | "paragraph";
}
export interface Language { code: string; name: string; pack: string; bytes: number }
export interface Update {
  /** Final words so far. */
  words: Word[];
  /** Words that may still change. */
  partial: Word[];
  /** Everything so far as text, partial words included. */
  text: string;
}
export interface Result { text: string; words: Word[]; duration: number; lang: string }
export interface Download { loaded: number; total: number }

interface CommonOptions {
  /** Language spoken, for example "en", "hi" or "uz-Cyrl". See LANGUAGES. */
  lang: string;
  /** Text with names or terms to expect. */
  hint?: string;
  /** Beam width: 1 is fastest, 4 more thorough. */
  beam?: number;
  onDownload?(progress: Download): void;
}
export interface TranscribeOptions extends CommonOptions {
  onUpdate?(update: Update & { progress: number }): void;
  signal?: AbortSignal;
}
export interface StreamOptions extends CommonOptions {
  onUpdate?(update: Update): void;
  onError?(error: Error): void;
}
export interface ListenOptions extends StreamOptions {
  /** Peak level, 0 to 1, about 25 times a second. */
  onLevel?(peak: number): void;
  /** The microphone was unplugged or its permission withdrawn. */
  onEnded?(): void;
  /** Listen to this instead of the microphone. */
  source?: MediaStream;
  constraints?: MediaTrackConstraints;
}
export interface Session { stop(): Promise<Result>; cancel(): Promise<Result> }

export class TinyASR {
  static create(options?: {
    threads?: number;
    /** Folder or URL with the .gz model files, to host them yourself. */
    modelBaseUrl?: string;
    paragraphs?: boolean;
  }): Promise<TinyASR>;
  static clearDownloads(): Promise<void>;
  private constructor();
  threads: number;
  isDownloaded(lang: string): Promise<boolean>;
  loadModel(lang: string, options?: { onProgress?(progress: Download): void }): Promise<void>;
  unloadModel(lang: string): Promise<void>;
  transcribe(
    input: Blob | ArrayBuffer | AudioBuffer | Float32Array,
    options: TranscribeOptions,
  ): Promise<Result & { elapsed: number }>;
  stream(options: StreamOptions): Promise<Session & { push(pcm: Float32Array): void }>;
  listen(options: ListenOptions): Promise<Session & { mediaStream: MediaStream }>;
  dispose(): void;
}

export const SAMPLE_RATE: 16000;
export const LANGUAGES: Language[];
export function findLanguage(code: string): Language | null;
export function decodeAudio(input: Blob | ArrayBuffer | AudioBuffer | Float32Array): Promise<Float32Array>;

export interface CueOptions { maxChars?: number; maxSeconds?: number; maxGap?: number }
export function toText(words: Word[]): string;
export function toCues(words: Word[], options?: CueOptions): { start: number; end: number; text: string }[];
export function toSRT(words: Word[], options?: CueOptions): string;
export function toVTT(words: Word[], options?: CueOptions): string;
export function timestamp(seconds: number, separator?: string): string;
