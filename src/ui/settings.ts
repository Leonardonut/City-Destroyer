/**
 * How deaths look. Cartoon: the citizen poofs into smoke and stars. Standard: they fall as a physics ragdoll (no gore either
 * way). Kept between sessions.
 */
export type { Violence } from '../sim/bodies';
import type { Violence } from '../sim/bodies';

const KEY = 'godtown.violence';

const load = (): Violence => {
  try {
    return localStorage.getItem(KEY) === 'cartoon' ? 'cartoon' : 'standard';
  } catch {
    return 'standard';
  }
};

const SENS_KEY = 'godtown.mouseSensitivity';
export const SENSITIVITY = { min: 0.2, max: 3, step: 0.1 } as const;

const loadSensitivity = (): number => {
  try {
    const v = Number(localStorage.getItem(SENS_KEY));
    return Number.isFinite(v) && v >= SENSITIVITY.min && v <= SENSITIVITY.max ? v : 1;
  } catch {
    return 1;
  }
};

const DAY_KEY = 'godtown.dayOnly';

const loadDayOnly = (): boolean => {
  try {
    return localStorage.getItem(DAY_KEY) === '1';
  } catch {
    return false;
  }
};

/**
 * `mouseSensitivity` scales how far the camera turns for each bit of mouse movement (1 is the default); `dayOnly` skips the night
 * (the clock is timelapsed through it and the sky is always bright).
 */
const BLOOD_KEY = 'godtown.blood';
const DISMEMBER_KEY = 'godtown.dismember';

const loadFlag = (key: string, fallback: boolean): boolean => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
};

/**
 * `blood` shows blood (sprays, splatters, pools, stains); `dismember` lets a close blast tear limbs off the people it kills. They are
 * separate: with blood off a limb can still come off (a clean cut), and with dismemberment off the fallen still bleed.
 */
export const settings: { violence: Violence; mouseSensitivity: number; dayOnly: boolean; blood: boolean; dismember: boolean } = {
  violence: load(),
  mouseSensitivity: loadSensitivity(),
  dayOnly: loadDayOnly(),
  blood: loadFlag(BLOOD_KEY, true),
  dismember: loadFlag(DISMEMBER_KEY, true),
};

export function setBlood(on: boolean): void {
  settings.blood = on;
  try {
    localStorage.setItem(BLOOD_KEY, on ? '1' : '0');
  } catch {
    /* private mode: the choice just lasts this session */
  }
}

export function setDismember(on: boolean): void {
  settings.dismember = on;
  try {
    localStorage.setItem(DISMEMBER_KEY, on ? '1' : '0');
  } catch {
    /* private mode: the choice just lasts this session */
  }
}

export function setDayOnly(on: boolean): void {
  settings.dayOnly = on;
  try {
    localStorage.setItem(DAY_KEY, on ? '1' : '0');
  } catch {
    /* private mode: the choice just lasts this session */
  }
}

export function setMouseSensitivity(v: number): void {
  settings.mouseSensitivity = Math.min(SENSITIVITY.max, Math.max(SENSITIVITY.min, v));
  try {
    localStorage.setItem(SENS_KEY, String(settings.mouseSensitivity));
  } catch {
    /* private mode: the choice just lasts this session */
  }
}

export function setViolence(v: Violence): void {
  settings.violence = v;
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* private mode: the choice just lasts this session */
  }
}
