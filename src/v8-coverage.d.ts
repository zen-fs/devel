// SPDX-License-Identifier: LGPL-3.0-or-later
declare module '@bcoe/v8-coverage' {
	import type { Profiler } from 'node:inspector';

	export interface ProcessCoverage {
		result: Profiler.ScriptCoverage[];
	}

	export function mergeProcessCovs(processes: ProcessCoverage[]): ProcessCoverage;
}
