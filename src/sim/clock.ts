/** Real seconds per game day at 1x speed: a day is twelve minutes, so people and cars move at a natural, followable pace. */
export const DAY_SECONDS = 720;
/** The game starts at 08:00 on day 1. */
export const START_HOUR = 8;

export function gameClock(days: number): { year: number; day: number; hour: number; minute: number } {
  // whole minutes, with a nudge so 8/24 of a day doesn't truncate to 07:59
  const total = Math.floor(days * 1440 + START_HOUR * 60 + 1e-6);
  const dayIndex = Math.floor(total / 1440);
  const minuteOfDay = total % 1440;
  return { year: Math.floor(dayIndex / 365) + 1, day: (dayIndex % 365) + 1, hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 };
}

/** Whole days since the start (day 0 is a Monday), counting from midnight. */
export const dayIndexOf = (days: number): number => Math.floor(days + START_HOUR / 24 + 1e-9);
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
/** 0 = Monday ... 6 = Sunday. */
export const dayOfWeek = (days: number): number => ((dayIndexOf(days) % 7) + 7) % 7;

export function formatClock(days: number): string {
  const c = gameClock(days);
  return `Year ${c.year}, Day ${c.day}, ${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`;
}

/** Day-only play: the hours of daylight (the sky is fully bright from 07:00 until dusk begins at 18:00). */
export const DAY_FROM = 7;
export const DAY_TO = 18;
export const isDark = (hour: number): boolean => hour >= DAY_TO || hour < DAY_FROM;
/** Hours from `hour` until the bright day begins again (0 when it is day already). */
export const hoursUntilDay = (hour: number): number => (isDark(hour) ? (DAY_FROM - hour + 24) % 24 : 0);
/** The speed button that fast-forwards growth (and so the speed the night is skipped at). */
export const TIMELAPSE = 2880;

/**
 * Day-only play never shows the night: when the clock runs into it the game goes into a timelapse (remembering the speed the player
 * chose), and when the morning comes it drops back to that speed. A paused game stays paused; a speed picked by the player
 * during the night replaces the remembered one (the caller clears `resume` for it) and is timelapsed in turn.
 */
export function dayOnlySpeed(hour: number, speed: number, resume: number | null): { speed: number; resume: number | null } {
  if (speed <= 0) return { speed, resume: null };
  if (isDark(hour)) return speed < TIMELAPSE ? { speed: TIMELAPSE, resume: speed } : { speed, resume };
  return resume !== null ? { speed: resume, resume: null } : { speed, resume };
}
