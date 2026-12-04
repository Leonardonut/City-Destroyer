/**
 * The sound of fire, made with the Web Audio API (no sound files): a low roar of filtered noise whose loudness wanders on its own
 * (so it never sounds like a loop), and crackles and pops thrown in at random, more of them and louder the nearer and bigger the
 * fire. Like the crash sounds it stays silent until the page has been clicked or a key pressed.
 */
export class FireSound {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private roar: GainNode | null = null;
  private roarFilter: BiquadFilterNode | null = null;
  private master: GainNode | null = null;
  private armed = false;
  private level = 0;
  /** Set false to silence it (a mute setting). */
  enabled = true;
  /** Crackles started so far (for the tests and the inspector). */
  pops = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    const arm = () => {
      this.armed = true;
    };
    addEventListener('pointerdown', arm, { once: true });
    addEventListener('keydown', arm, { once: true });
  }

  /**
   * How loud the fires are from where the camera is, 0..1: each fire counts for its `size` (about 1 for a burning car, 4 for a
   * burning house, 12 and more for a tower) over its distance squared, so it is heard from afar when it is big and not at all when
   * it is small and far.
   */
  static loudness(fires: readonly { distance: number; size: number }[]): number {
    let sum = 0;
    for (const f of fires) sum += f.size / (1 + (f.distance / 28) ** 2);
    return Math.min(1, sum / 9);
  }

  /** The chance a crackle starts within `dt` seconds at a loudness (the rate is per second), for the tests. */
  static popRate(loud: number): number {
    return loud < 0.02 ? 0 : 3 + 38 * loud;
  }

  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (!this.armed || typeof AudioContext === 'undefined') return null;
    const ctx = new AudioContext();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const data = buf.getChannelData(0);
    // (brown-ish noise for the roar is made by the filters; the buffer is white)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buf;
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    this.master = master;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 70;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(lp).connect(hp).connect(g).connect(master);
    src.start(0, Math.random() * 2);
    this.roar = g;
    this.roarFilter = lp;
    return ctx;
  }

  /** Call every frame with the loudness (see `loudness`), the wall clock in seconds and the seconds since the last call. */
  update(loud: number, seconds: number, dt: number): void {
    if (!this.enabled && !this.ctx) return;
    const want = this.enabled ? loud : 0;
    const ctx = this.context();
    // (the level eases, so a fire that goes out or comes into earshot fades rather than cuts)
    this.level += (want - this.level) * Math.min(1, dt * 2.5);
    if (!ctx || !this.roar || !this.roarFilter || !this.master || !this.noise) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime;
    // the roar swells and sags on its own, never the same twice: beats that do not line up
    const wander = 0.72 + 0.14 * Math.sin(seconds * 0.9) + 0.09 * Math.sin(seconds * 2.3 + 1.7) + 0.05 * Math.sin(seconds * 5.1 + 0.4);
    this.master.gain.setTargetAtTime(Math.min(1, this.level * 1.3), t, 0.15);
    this.roar.gain.setTargetAtTime(0.5 * wander, t, 0.2);
    this.roarFilter.frequency.setTargetAtTime(280 + 420 * this.level * wander, t, 0.2);
    if (this.level < 0.02) return;
    // crackles: a Poisson rate, a handful at most per call
    let n = 0;
    for (let rate = FireSound.popRate(this.level) * dt; rate > 0 && n < 4; rate -= 1) {
      if (Math.random() >= Math.min(1, rate)) break;
      this.pop(ctx, t + Math.random() * dt, this.level);
      n++;
    }
  }

  /** One crackle: a few milliseconds of noise with the lows taken out, now and then a deeper, longer pop. */
  private pop(ctx: AudioContext, at: number, loud: number): void {
    this.pops++;
    const deep = Math.random() < 0.14;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = deep ? 'bandpass' : 'highpass';
    f.frequency.value = deep ? 300 + Math.random() * 500 : 1400 + Math.random() * 3800;
    if (deep) f.Q.value = 1.2;
    const g = ctx.createGain();
    const peak = (deep ? 0.55 : 0.25 + Math.random() * 0.45) * (0.4 + 0.6 * loud);
    const len = deep ? 0.05 + Math.random() * 0.08 : 0.008 + Math.random() * 0.03;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.002 + len);
    src.connect(f).connect(g).connect(this.master!);
    src.start(at, Math.random() * 2.5);
    src.stop(at + len + 0.05);
  }
}
