/**
 * The wail of fire-engine sirens (and the two-tone of police cars), made with the Web Audio API (no sound files): a pair of oscillators swept up and down, louder the
 * closer the nearest siren is to the camera, silent when there is none. Browsers keep sound off until the page has been clicked
 * or a key pressed, so the audio context is only made then.
 */
export class Siren {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private armed = false;
  /** Set false to silence it (a mute setting). */
  enabled = true;

  /** `style`: the long rising and falling wail of a fire engine, or the quick high-low of a police car. */
  constructor(private readonly style: 'wail' | 'hilo' = 'wail') {
    if (typeof window === 'undefined') return;
    const arm = () => {
      this.armed = true;
    };
    addEventListener('pointerdown', arm, { once: true });
    addEventListener('keydown', arm, { once: true });
  }

  private start(): void {
    if (this.ctx || typeof AudioContext === 'undefined') return;
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 2400;
    this.osc = ctx.createOscillator();
    this.osc.type = 'sawtooth';
    this.osc2 = ctx.createOscillator();
    this.osc2.type = 'square';
    const second = ctx.createGain();
    second.gain.value = 0.35;
    this.osc.connect(filter);
    this.osc2.connect(second).connect(filter);
    filter.connect(gain).connect(ctx.destination);
    this.osc.start();
    this.osc2.start();
    this.ctx = ctx;
    this.gain = gain;
  }

  /** `distance` is how far the nearest siren is from the camera (metres), or Infinity for none; `seconds` is the wall clock. */
  update(distance: number, seconds: number): void {
    if (!this.armed && !this.ctx) return;
    const loud = this.enabled && Number.isFinite(distance) ? Math.min(1, 1 / (1 + (distance / 70) ** 1.6)) * 0.09 : 0;
    if (!this.ctx) {
      if (loud <= 0) return;
      this.start();
    }
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') void ctx.resume();
    // a wail: up and down between about 650 and 1250 Hz every three seconds, with a second voice a fifth above
    const f = this.style === 'hilo' ? (Math.floor(seconds * 1.8) % 2 === 0 ? 1180 : 790) : 950 + 300 * Math.sin((seconds * Math.PI * 2) / 3);
    const t = ctx.currentTime;
    this.osc!.frequency.setTargetAtTime(f, t, 0.03);
    this.osc2!.frequency.setTargetAtTime(f * 1.5, t, 0.03);
    this.gain!.gain.setTargetAtTime(loud, t, 0.12);
  }

  dispose(): void {
    this.osc?.stop();
    this.osc2?.stop();
    void this.ctx?.close();
    this.ctx = null;
  }
}
