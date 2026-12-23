import type { Display } from '../../format/display.ts';
import { exampleDisplay } from '../../format/example-display.ts';

// For the rows that are not about what a display holds. The courier starts one `plutil` for each value it checks: 233 for the example, 57 for this one.
export const smallDisplay: Display = { ...exampleDisplay, groups: [], items: [], decided: [] };
