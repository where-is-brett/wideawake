/** The variable that switches the CPU timing cases off (the whole check sets it). */
export const CPU_TIMING_OFF = 'CPU_TIMING_OFF';

/** True only when the variable is exactly '1'. */
export function cpuTimingOff(env: Record<string, string | undefined>): boolean {
  return env[CPU_TIMING_OFF] === '1';
}
