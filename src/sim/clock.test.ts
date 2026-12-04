import { describe, expect, it } from 'vitest';
import { DAY_FROM, DAY_TO, TIMELAPSE, dayOnlySpeed, hoursUntilDay, isDark } from './clock';

describe('day-only play', () => {
  it('the night is the hours outside the bright day, with the edges where the sky starts to change', () => {
    expect(isDark(12)).toBe(false);
    expect(isDark(DAY_FROM)).toBe(false);
    expect(isDark(DAY_TO - 0.01)).toBe(false);
    expect(isDark(DAY_TO)).toBe(true);
    expect(isDark(23.5)).toBe(true);
    expect(isDark(0)).toBe(true);
    expect(isDark(DAY_FROM - 0.01)).toBe(true);
  });

  it('counts the hours to dawn from any time of the night, and none by day', () => {
    expect(hoursUntilDay(12)).toBe(0);
    expect(hoursUntilDay(DAY_FROM)).toBe(0);
    expect(hoursUntilDay(18)).toBeCloseTo(13, 9);
    expect(hoursUntilDay(23.5)).toBeCloseTo(7.5, 9);
    expect(hoursUntilDay(0)).toBeCloseTo(7, 9);
    expect(hoursUntilDay(6.5)).toBeCloseTo(0.5, 9);
  });

  it('runs the night as a timelapse and goes back to the speed the player had, but leaves a pause alone', () => {
    // dusk: from 3x into the timelapse, remembering 3x
    let s = dayOnlySpeed(18.2, 3, null);
    expect(s).toEqual({ speed: TIMELAPSE, resume: 3 });
    // still night: nothing changes
    expect(dayOnlySpeed(2, s.speed, s.resume)).toEqual(s);
    // morning: back to 3x
    s = dayOnlySpeed(7.1, s.speed, s.resume);
    expect(s).toEqual({ speed: 3, resume: null });
    // daytime: nothing to do
    expect(dayOnlySpeed(12, 1, null)).toEqual({ speed: 1, resume: null });
    // a game that is already in timelapse stays there and is not "restored" to it later
    expect(dayOnlySpeed(22, TIMELAPSE, null)).toEqual({ speed: TIMELAPSE, resume: null });
    expect(dayOnlySpeed(8, TIMELAPSE, null)).toEqual({ speed: TIMELAPSE, resume: null });
    // paused: never timelapsed, even at night
    expect(dayOnlySpeed(23, 0, null)).toEqual({ speed: 0, resume: null });
    expect(dayOnlySpeed(23, 0, 3)).toEqual({ speed: 0, resume: null });
  });
});
