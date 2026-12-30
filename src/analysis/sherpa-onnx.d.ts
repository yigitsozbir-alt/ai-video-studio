/** The parts of sherpa-onnx-node that are used here. The package has no types of its own. */
declare module 'sherpa-onnx-node' {
  interface Waveform {
    sampleRate: number;
    samples: Float32Array;
  }

  export class OfflineStream {
    acceptWaveform(wave: Waveform): void;
  }

  export interface OfflineRecognizerConfig {
    featConfig: { sampleRate: number; featureDim: number };
    modelConfig: {
      whisper?: {
        encoder: string;
        decoder: string;
        language: string;
        task: 'transcribe' | 'translate';
        tailPaddings: number;
      };
      omnilingual?: { model: string };
      tokens: string;
      numThreads: number;
      provider: 'cpu';
      debug: 0 | 1;
    };
  }

  export interface OfflineRecognizerResult {
    text: string;
    lang?: string;
    tokens?: string[];
    timestamps?: number[];
  }

  export class OfflineRecognizer {
    static createAsync(config: OfflineRecognizerConfig): Promise<OfflineRecognizer>;
    createStream(): OfflineStream;
    setConfig(config: OfflineRecognizerConfig): void;
    decodeAsync(stream: OfflineStream): Promise<OfflineRecognizerResult>;
  }

  export class Vad {
    constructor(
      config: {
        sileroVad: {
          model: string;
          threshold: number;
          minSpeechDuration: number;
          minSilenceDuration: number;
          maxSpeechDuration: number;
          windowSize: number;
        };
        sampleRate: number;
        numThreads: number;
        debug: 0 | 1;
      },
      bufferSizeInSeconds: number,
    );
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    /** `start` counts samples from the beginning. */
    front(enableExternalBuffer?: boolean): { start: number; samples: Float32Array };
    pop(): void;
    flush(): void;
  }

  export class AudioTagging {
    constructor(config: {
      model: { ced: string; numThreads: number; provider: 'cpu'; debug: 0 | 1 };
      labels: string;
      topK: number;
    });
    createStream(): OfflineStream;
    compute(stream: OfflineStream, topK?: number): Array<{ name: string; index: number; prob: number }>;
  }
}
