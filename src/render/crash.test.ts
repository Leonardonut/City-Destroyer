import { afterEach, describe, expect, it } from 'vitest';
import { CrashSound } from './crash';

/** A stand-in for the browser's audio: it counts the sounds that are started. */
let started = 0;
class FakeParam {
  value = 0;
  setValueAtTime() {}
  exponentialRampToValueAtTime() {}
}
class FakeNode {
  gain = new FakeParam();
  frequency = new FakeParam();
  type = '';
  buffer: unknown = null;
  connect(next: unknown) {
    return next;
  }
  start() {
    started++;
  }
  stop() {}
}
class FakeContext {
  sampleRate = 8000;
  currentTime = 0;
  state = 'running';
  destination = {};
  createBuffer(_c: number, n: number) {
    return { getChannelData: () => new Float32Array(n) };
  }
  createGain = () => new FakeNode();
  createOscillator = () => new FakeNode();
  createBufferSource = () => new FakeNode();
  createBiquadFilter = () => new FakeNode();
  resume() {
    return Promise.resolve();
  }
}

const withAudio = (): CrashSound => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
  const s = new CrashSound();
  (s as unknown as { armed: boolean }).armed = true; // (as if the page had been clicked)
  started = 0;
  return s;
};

afterEach(() => {
  delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
});

describe('the sound of a heavy crash', () => {
  it('is louder for a heavier piece and fades with distance, to nothing far away', () => {
    expect(CrashSound.loudness(1, 20)).toBeGreaterThan(CrashSound.loudness(0.3, 20));
    expect(CrashSound.loudness(1, 20)).toBeGreaterThan(CrashSound.loudness(1, 200));
    expect(CrashSound.loudness(1, 200)).toBeGreaterThan(CrashSound.loudness(1, 600));
    expect(CrashSound.loudness(1, 2000)).toBeLessThan(0.012);
    expect(CrashSound.loudness(0, 10)).toBe(0);
    expect(CrashSound.loudness(5, 0)).toBeLessThanOrEqual(1); // (power is capped)
  });

  it('makes a thump, a rumble and a crack for a near heavy crash, a quieter one for a far one, and nothing for a faint distant one', () => {
    const s = withAudio();
    s.play(1, 30, 1);
    expect(started).toBe(3); // thump, rumble, crack
    started = 0;
    s.play(0.8, 280, 2); // far: the crack is dropped
    expect(started).toBe(2);
    started = 0;
    s.play(0.2, 1500, 3); // too faint to hear
    expect(started).toBe(0);
    s.enabled = false;
    s.play(1, 5, 4); // muted
    expect(started).toBe(0);
  });

  it('never starts more than a few voices in half a second, however many pieces land', () => {
    const s = withAudio();
    for (let i = 0; i < 200; i++) s.play(1, 20, 10 + i * 0.001);
    expect(started).toBeLessThanOrEqual(6 * 3);
    // a moment later it can sound again
    started = 0;
    s.play(1, 20, 11);
    expect(started).toBeGreaterThan(0);
  });

  it('makes no sound before the page has been clicked, or where there is no audio', () => {
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
    const s = new CrashSound(); // not armed
    started = 0;
    s.play(1, 10, 1);
    expect(started).toBe(0);
    delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    const t = new CrashSound();
    (t as unknown as { armed: boolean }).armed = true;
    expect(() => t.play(1, 10, 1)).not.toThrow();
  });
});
