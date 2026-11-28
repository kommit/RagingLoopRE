import type { SoundRegistryData, UserSettings } from '@ragingloop/core';

interface DecodedClipEntry {
  buffer: AudioBuffer;
  loopStartSec?: number;
  loopEndSec?: number;
}

type WasmOggDecoderInstance = {
  ready: Promise<void>;
  decodeFile(data: Uint8Array): Promise<{
    channelData: Float32Array[];
    samplesDecoded: number;
    sampleRate: number;
  }>;
  free(): void;
};

/**
 * Web Audio API engine matching `SoundController.cs` + WASM `ogg-vorbis` fallback for Safari.
 * Provides BGM seamless sample-accurate looping & fades, overlapping SE, per-character Voice channels,
 * `#SoundEffect(Voice, group)` filter chain, and real-time `AnalyserNode` RMS level for lip-sync!
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private bgmGain: GainNode | null = null;
  private seGain: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private voiceFilter: BiquadFilterNode | null = null;
  private voiceAnalyser: AnalyserNode | null = null;
  private analyserSamples: Uint8Array<ArrayBuffer> | null = null;

  private currentBgmId: number | null = null;
  private currentBgmSource: AudioBufferSourceNode | null = null;
  private bgmFadeMultiplier = 1;

  private currentVoiceSource: AudioBufferSourceNode | null = null;
  private currentVoiceTimer: number | null = null;
  private activeVoiceChannel: string | null = null;

  private activeSeSources: Set<AudioBufferSourceNode> = new Set();

  private readonly clipCache = new Map<string, DecodedClipEntry>();
  private readonly inflightLoads = new Map<string, Promise<DecodedClipEntry | null>>();
  private readonly maxCacheEntries = 64;

  private soundRegistry: SoundRegistryData | null = null;
  private settings: UserSettings | null = null;
  private preferWasmDecoder = false;

  public setRegistries(soundRegistry: SoundRegistryData, settings: UserSettings): void {
    this.soundRegistry = soundRegistry;
    this.settings = settings;
    this.syncVolumes();
  }

  public updateSettings(settings: UserSettings): void {
    this.settings = settings;
    this.syncVolumes();
  }

  public getActiveVoiceChannel(): string | null {
    return this.activeVoiceChannel;
  }

  public isVoicePlaying(): boolean {
    return this.currentVoiceSource !== null;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.connect(this.ctx.destination);

      this.seGain = this.ctx.createGain();
      this.seGain.connect(this.ctx.destination);

      this.voiceFilter = this.ctx.createBiquadFilter();
      this.voiceFilter.type = 'allpass';

      this.voiceGain = this.ctx.createGain();
      this.voiceAnalyser = this.ctx.createAnalyser();
      this.voiceAnalyser.fftSize = 256;
      this.voiceAnalyser.smoothingTimeConstant = 0.55;
      this.analyserSamples = new Uint8Array(new ArrayBuffer(this.voiceAnalyser.fftSize));

      this.voiceFilter.connect(this.voiceGain);
      this.voiceGain.connect(this.voiceAnalyser);
      this.voiceAnalyser.connect(this.ctx.destination);

      this.syncVolumes();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlockFromGesture(): void {
    this.ensureContext();
  }

  private syncVolumes(): void {
    if (!this.ctx || !this.settings) return;
    const now = this.ctx.currentTime;
    if (this.bgmGain) {
      const masterBgm = 0.25 * this.settings.bgmVolume * this.bgmFadeMultiplier;
      this.bgmGain.gain.setTargetAtTime(masterBgm, now, 0.02);
    }
    if (this.seGain) {
      this.seGain.gain.setTargetAtTime(0.25 * this.settings.seVolume, now, 0.01);
    }
  }

  private async decodeWithWasm(
    ctx: AudioContext,
    bytes: Uint8Array,
  ): Promise<AudioBuffer> {
    const mod = (await import('@wasm-audio-decoders/ogg-vorbis')) as {
      OggVorbisDecoder: new () => WasmOggDecoderInstance;
    };
    const decoder = new mod.OggVorbisDecoder();
    await decoder.ready;
    try {
      const decoded = await decoder.decodeFile(bytes);
      const numChannels = Math.max(1, decoded.channelData.length);
      const length = Math.max(1, decoded.samplesDecoded);
      const audioBuf = ctx.createBuffer(numChannels, length, decoded.sampleRate || 44100);
      for (let ch = 0; ch < decoded.channelData.length; ch++) {
        audioBuf.copyToChannel(new Float32Array(decoded.channelData[ch]), ch);
      }
      return audioBuf;
    } finally {
      decoder.free();
    }
  }

  public async loadClip(virtualPath: string): Promise<DecodedClipEntry | null> {
    const key = virtualPath.toLowerCase().replace(/\.ogg$/i, '');
    const cached = this.clipCache.get(key);
    if (cached) {
      // Refresh LRU order
      this.clipCache.delete(key);
      this.clipCache.set(key, cached);
      return cached;
    }

    const existing = this.inflightLoads.get(key);
    if (existing) return existing;

    const promise = (async (): Promise<DecodedClipEntry | null> => {
      const ctx = this.ensureContext();
      if (!ctx) return null;

      try {
        const res = await fetch(`/api/audio/${key}`);
        if (!res.ok) return null;
        const sampleRateHdr = Number(res.headers.get('X-Audio-Sample-Rate') ?? '44100') || 44100;
        const loopStartHdr = res.headers.get('X-Audio-Loop-Start');
        const loopEndHdr = res.headers.get('X-Audio-Loop-End');

        const rawArrayBuffer = await res.arrayBuffer();
        let audioBuffer: AudioBuffer;

        if (!this.preferWasmDecoder) {
          try {
            audioBuffer = await ctx.decodeAudioData(rawArrayBuffer.slice(0));
          } catch {
            this.preferWasmDecoder = true;
            audioBuffer = await this.decodeWithWasm(ctx, new Uint8Array(rawArrayBuffer));
          }
        } else {
          audioBuffer = await this.decodeWithWasm(ctx, new Uint8Array(rawArrayBuffer));
        }

        const entry: DecodedClipEntry = { buffer: audioBuffer };
        if (loopStartHdr !== null && loopEndHdr !== null) {
          const ls = Number.parseInt(loopStartHdr, 10);
          const le = Number.parseInt(loopEndHdr, 10);
          if (!Number.isNaN(ls) && !Number.isNaN(le) && le > ls) {
            entry.loopStartSec = ls / sampleRateHdr;
            entry.loopEndSec = Math.min(audioBuffer.duration, le / sampleRateHdr);
          }
        }

        if (this.clipCache.size >= this.maxCacheEntries) {
          const oldest = this.clipCache.keys().next().value;
          if (oldest) this.clipCache.delete(oldest);
        }
        this.clipCache.set(key, entry);
        return entry;
      } catch {
        return null;
      } finally {
        this.inflightLoads.delete(key);
      }
    })();

    this.inflightLoads.set(key, promise);
    return promise;
  }

  public preloadClips(virtualPaths: readonly string[]): void {
    for (const vp of virtualPaths.slice(0, 12)) {
      void this.loadClip(vp);
    }
  }

  public async playBgm(bgmId: number): Promise<void> {
    if (!this.soundRegistry) return;
    const entry = this.soundRegistry.bgm.get(bgmId);
    if (!entry) return;

    const ctx = this.ensureContext();
    if (!ctx || !this.bgmGain) return;

    this.bgmFadeMultiplier = 1;
    this.syncVolumes();

    if (this.currentBgmId === bgmId && this.currentBgmSource) {
      return;
    }

    this.stopBgm();
    this.currentBgmId = bgmId;

    const clip = await this.loadClip(entry.normalizedResourcePath);
    if (!clip || this.currentBgmId !== bgmId) return;

    const source = ctx.createBufferSource();
    source.buffer = clip.buffer;
    source.loop = true;
    if (clip.loopStartSec !== undefined && clip.loopEndSec !== undefined) {
      source.loopStart = clip.loopStartSec;
      source.loopEnd = clip.loopEndSec;
    }
    source.connect(this.bgmGain);
    source.start(0);
    this.currentBgmSource = source;
  }

  public stopBgm(): void {
    if (this.currentBgmSource) {
      try {
        this.currentBgmSource.stop();
        this.currentBgmSource.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      this.currentBgmSource = null;
    }
    this.currentBgmId = null;
  }

  /**
   * Match `SoundController.FadeOut(int time)`: `bgmFadeMax = time * 5` FixedUpdate ticks at 30Hz -> `time / 6` seconds!
   */
  public fadeOutBgm(durationUnits = 20): void {
    if (!this.ctx || !this.bgmGain || !this.settings) return;
    const durationSec = Math.max(0.05, (durationUnits * 5) / 30);
    const now = this.ctx.currentTime;
    this.bgmFadeMultiplier = 0;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setValueAtTime(this.bgmGain.gain.value, now);
    this.bgmGain.gain.linearRampToValueAtTime(0, now + durationSec);
  }

  public fadeInBgm(durationUnits = 20): void {
    if (!this.ctx || !this.bgmGain || !this.settings) return;
    const durationSec = Math.max(0.05, (durationUnits * 5) / 30);
    const now = this.ctx.currentTime;
    const targetGain = 0.25 * this.settings.bgmVolume;
    this.bgmFadeMultiplier = 1;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setValueAtTime(0, now);
    this.bgmGain.gain.linearRampToValueAtTime(targetGain, now + durationSec);
  }

  public async playSe(seId: number, isSystemSe = false): Promise<void> {
    if (!this.soundRegistry || !this.settings) return;
    if (isSystemSe && !this.settings.systemSound) return;

    const entry = this.soundRegistry.se.get(seId);
    if (!entry) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.seGain) return;

    const clip = await this.loadClip(entry.normalizedResourcePath);
    if (!clip) return;

    const source = ctx.createBufferSource();
    source.buffer = clip.buffer;
    source.connect(this.seGain);
    this.activeSeSources.add(source);
    source.onended = () => {
      this.activeSeSources.delete(source);
      source.disconnect();
    };
    source.start(0);
  }

  public stopAllSe(): void {
    for (const src of this.activeSeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore
      }
    }
    this.activeSeSources.clear();
  }

  public setSoundEffect(target: string, effectGroup: number): void {
    if (target !== 'Voice' || !this.voiceFilter || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (effectGroup < 0) {
      this.voiceFilter.type = 'allpass';
    } else {
      // Telephone / echo / flashback voice effect (`MixerGroup[effectGroup]`)
      this.voiceFilter.type = 'bandpass';
      this.voiceFilter.frequency.setValueAtTime(effectGroup === 3 ? 1350 : 950, now);
      this.voiceFilter.Q.setValueAtTime(1.4, now);
    }
  }

  public async playVoice(
    voiceId: string,
    charaChannel: string | null,
    onAutoAdvanceReady?: () => void,
  ): Promise<void> {
    this.stopVoice();

    const ctx = this.ensureContext();
    if (!ctx || !this.voiceFilter || !this.voiceGain || !this.settings) {
      onAutoAdvanceReady?.();
      return;
    }

    const parsedChara = charaChannel ? Number.parseInt(charaChannel, 10) : 18;
    const charaKey = Number.isNaN(parsedChara) ? 18 : parsedChara;
    const volSetting = this.settings.voiceVolume[charaKey] ?? 2;
    this.voiceGain.gain.setValueAtTime(0.25 * volSetting, ctx.currentTime);

    const clip = await this.loadClip(`voice/${voiceId}`);
    if (!clip) {
      onAutoAdvanceReady?.();
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = clip.buffer;
    source.connect(this.voiceFilter);
    this.currentVoiceSource = source;
    this.activeVoiceChannel = String(charaKey);

    source.onended = () => {
      if (this.currentVoiceSource === source) {
        this.currentVoiceSource = null;
        this.activeVoiceChannel = null;
      }
    };
    source.start(0);

    if (onAutoAdvanceReady) {
      const waitMs = (clip.buffer.duration + 0.1 * this.settings.autoSpeed) * 1000;
      this.currentVoiceTimer = window.setTimeout(() => {
        this.currentVoiceTimer = null;
        onAutoAdvanceReady();
      }, waitMs);
    }
  }

  public stopVoice(): void {
    if (this.currentVoiceTimer !== null) {
      window.clearTimeout(this.currentVoiceTimer);
      this.currentVoiceTimer = null;
    }
    if (this.currentVoiceSource) {
      try {
        this.currentVoiceSource.stop();
        this.currentVoiceSource.disconnect();
      } catch {
        // Ignore
      }
      this.currentVoiceSource = null;
    }
    this.activeVoiceChannel = null;
  }

  /**
   * Sample real-time normalized voice RMS amplitude (`0.0 .. 1.0`) from `AnalyserNode` to drive lip-sync!
   */
  public getVoiceLipSyncLevel(): number {
    if (!this.currentVoiceSource || !this.voiceAnalyser || !this.analyserSamples) {
      return 0;
    }
    this.voiceAnalyser.getByteTimeDomainData(this.analyserSamples);
    let sumSq = 0;
    for (let i = 0; i < this.analyserSamples.length; i++) {
      const norm = (this.analyserSamples[i] - 128) / 128;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / this.analyserSamples.length);
    return Math.min(1, rms * 4.2);
  }
}
