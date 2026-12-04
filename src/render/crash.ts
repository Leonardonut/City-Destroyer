/**
 * The sound of heavy things coming down, made with the Web Audio API (no sound files): a deep thump that drops in pitch, a rumble of
 * low-passed noise that rolls on after it, and a short sharp crack on the front. A big piece is deeper, louder and rumbles longer
 * than a small one; the sound fades with the distance from the camera. Browsers keep sound off until the page has been clicked or a
 * key pressed, so the audio context is only made then.
 */
export class CrashSound {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private armed = false;
  /** Set false to silence it (a mute setting). */
  enabled = true;
  /** Sounds started in the last moment, so a landslide of pieces is a roar and not a thousand voices. */
  private voices = 0;
  /** Horns sounding now. */
  private horns = 0;
  private lastSecond = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    const arm = () => {
      this.armed = true;
    };
    addEventListener('pointerdown', arm, { once: true });
    addEventListener('keydown', arm, { once: true });
  }

  /** How loud a crash of `power` (0..1) is at `distance` metres from the camera, 0..1 (silent past a few hundred metres). */
  static loudness(power: number, distance: number): number {
    return Math.min(1, Math.max(0, power)) * (0.75 / (1 + (distance / 110) ** 2));
  }

  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (!this.armed || typeof AudioContext === 'undefined') return null;
    const ctx = new AudioContext();
    // two seconds of white noise to filter
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buf;
    this.ctx = ctx;
    return ctx;
  }

  /** How loud a nuclear blast is at `distance` metres, 0..1: it carries across the whole city. */
  static boomLoudness(distance: number): number {
    return 1 / (1 + (distance / 900) ** 2);
  }

  /** The rush of a rocket going by, for `seconds`: noise through a band that sweeps down as it goes. */
  whoosh(loud: number, seconds: number): void {
    if (!this.enabled || loud < 0.02) return;
    const ctx = this.context();
    if (!ctx || !this.noise) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime;
    const len = Math.min(3, Math.max(0.3, seconds));
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(1800, t);
    bp.frequency.exponentialRampToValueAtTime(380, t + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 * loud, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(t, Math.random());
    src.stop(t + len + 0.1);
  }

  /** A car horn: two close notes (a third apart, a little different for each car by `pitch` 0..1) held for a moment. `loud` is 0..1. */
  honk(loud: number, pitch = 0.5): void {
    if (!this.enabled || loud < 0.03 || this.horns >= 5) return;
    const ctx = this.context();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime;
    const len = 0.28 + 0.3 * pitch;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16 * loud, t + 0.02);
    g.gain.setValueAtTime(0.16 * loud, t + len - 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    lp.connect(g).connect(ctx.destination);
    for (const f of [380 + 90 * pitch, (380 + 90 * pitch) * 1.26]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
      o.stop(t + len + 0.02);
    }
    this.horns++;
    setTimeout(() => this.horns--, len * 1000);
  }

  /** A short warning tone of the countdown (a higher `pitch`, in Hz, as the time runs out). Silent until the page has been clicked or a key pressed. */
  beep(pitch: number, volume = 0.18): void {
    if (!this.enabled) return;
    const ctx = this.context();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = pitch;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(lp).connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.25);
  }

  /**
   * The boom of a nuclear blast, `delay` seconds from now (the sound takes time to cross the distance): a pressure wave below 50 Hz
   * that you feel more than hear, a roar of low noise that rolls on for seconds, a hard crack on the front, and a second, lower
   * rumble that comes back off the buildings. `loud` is 0..1 (see `boomLoudness`).
   */
  boom(loud: number, delay = 0): void {
    if (!this.enabled || loud < 0.01) return;
    const ctx = this.context();
    if (!ctx || !this.noise) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime + Math.max(0, delay);
    const master = ctx.createGain();
    master.gain.value = Math.min(1, loud) * 0.95;
    master.connect(ctx.destination);
    const swell = (gain: GainNode, peak: number, attack: number, tail: number, at = t) => {
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(peak, at + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + attack + tail);
    };
    // the pressure wave: a sine that sinks from 52 Hz to 17 Hz over several seconds
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(52, t);
    sub.frequency.exponentialRampToValueAtTime(17, t + 4.5);
    const sg = ctx.createGain();
    swell(sg, 1, 0.05, 5);
    sub.connect(sg).connect(master);
    sub.start(t);
    sub.stop(t + 6);
    // the roar: noise through a low-pass that closes slowly
    for (const [at, peak, tail, f0] of [[0, 0.9, 6, 420], [1.6, 0.45, 5, 180]] as const) {
      const roar = ctx.createBufferSource();
      roar.buffer = this.noise;
      roar.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(f0, t + at);
      lp.frequency.exponentialRampToValueAtTime(45, t + at + tail);
      const rg = ctx.createGain();
      swell(rg, peak, 0.08, tail, t + at);
      roar.connect(lp).connect(rg).connect(master);
      roar.start(t + at, Math.random());
      roar.stop(t + at + tail + 0.5);
    }
    // the crack on the front
    const crack = ctx.createBufferSource();
    crack.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 160;
    const lp2 = ctx.createBiquadFilter();
    lp2.type = 'lowpass';
    lp2.frequency.value = 1800;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, t);
    cg.gain.exponentialRampToValueAtTime(0.7, t + 0.01);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    crack.connect(hp).connect(lp2).connect(cg).connect(master);
    crack.start(t, Math.random());
    crack.stop(t + 0.9);
  }

  /** Plays one crash; `seconds` is the wall clock (to limit how many voices start at once). */
  play(power: number, distance: number, seconds: number): void {
    if (!this.enabled) return;
    const loud = CrashSound.loudness(power, distance);
    if (loud < 0.012) return;
    const ctx = this.context();
    if (!ctx || !this.noise) return;
    if (seconds - this.lastSecond > 0.5) {
      this.lastSecond = seconds;
      this.voices = 0;
    }
    if (this.voices++ >= 6) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime;
    const p = Math.min(1, Math.max(0, power));
    const far = Math.min(1, distance / 300); // (distant sounds lose their sharp top)
    const master = ctx.createGain();
    master.gain.value = loud * 0.9;
    master.connect(ctx.destination);

    // the thump: a sine that drops quickly from about 80 Hz (small) / 55 Hz (big) to 28 Hz
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(80 - 25 * p, t);
    thump.frequency.exponentialRampToValueAtTime(28, t + 0.45 + 0.4 * p);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.exponentialRampToValueAtTime(1, t + 0.012);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.55 + 0.9 * p);
    thump.connect(tg).connect(master);
    thump.start(t);
    thump.stop(t + 1.6);

    // the rumble: noise through a low-pass that closes as it dies away, longer for a big piece
    const rumble = ctx.createBufferSource();
    rumble.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900 - 500 * far - 200 * p, t);
    lp.frequency.exponentialRampToValueAtTime(90, t + 0.8 + 1.8 * p);
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.0001, t);
    rg.gain.exponentialRampToValueAtTime(0.8, t + 0.03);
    rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.9 + 2 * p);
    rumble.connect(lp).connect(rg).connect(master);
    rumble.start(t, Math.random() * 0.5);
    rumble.stop(t + 3.2);

    // the crack on the front: a few milliseconds of noise with the lows taken out (less of it far off)
    if (far < 0.8) {
      const crack = ctx.createBufferSource();
      crack.buffer = this.noise;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 500;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.5 * (1 - far), t);
      cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.09 + 0.06 * p);
      crack.connect(hp).connect(cg).connect(master);
      crack.start(t, Math.random());
      crack.stop(t + 0.3);
    }
  }
}
