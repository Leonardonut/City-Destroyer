export type WeatherKind = 'clear' | 'rain' | 'storm' | 'fog' | 'snow';
export const WEATHER_KINDS: readonly WeatherKind[] = ['clear', 'rain', 'storm', 'fog', 'snow'];

/** Game seconds a weather front takes to arrive or clear. */
const FADE = 8;

/**
 * The weather a god has called: one kind at a time, which eases in and out rather than switching. Rain and storms put fires
 * out (see Hazards); the renderer dims the light, thickens the fog and draws the rain, snow and lightning from it.
 */
export class Weather {
  /** What is falling now (while a new kind is arriving this is still the old one, fading out). */
  kind: WeatherKind = 'clear';
  /** What it is turning into. */
  target: WeatherKind = 'clear';
  /** 0 (nothing) to 1 (the full force of `kind`). */
  intensity = 0;

  /** Calls for a kind of weather; the old one fades, then the new one arrives. */
  set(kind: WeatherKind): void {
    this.target = kind;
  }

  step(dt: number): void {
    if (this.kind !== this.target) {
      this.intensity -= dt / FADE;
      if (this.intensity <= 0) {
        this.intensity = 0;
        this.kind = this.target;
      }
    } else if (this.kind !== 'clear' && this.intensity < 1) this.intensity = Math.min(1, this.intensity + dt / FADE);
  }

  /** How hard it is raining (0..1): rain, and more so a storm. */
  get rain(): number {
    return this.kind === 'rain' ? 0.7 * this.intensity : this.kind === 'storm' ? this.intensity : 0;
  }

  get snow(): number {
    return this.kind === 'snow' ? this.intensity : 0;
  }

  get fog(): number {
    return this.kind === 'fog' ? this.intensity : 0;
  }

  get storm(): number {
    return this.kind === 'storm' ? this.intensity : 0;
  }

  /** How much the light is dimmed by cloud (0..1). */
  get gloom(): number {
    return Math.min(1, this.rain * 0.55 + this.storm * 0.3 + this.snow * 0.4 + this.fog * 0.45);
  }
}
