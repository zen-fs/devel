// SPDX-License-Identifier: LGPL-3.0-or-later
import { mergeProcessCovs, type ProcessCoverage } from '@bcoe/v8-coverage';
import { readdirSync, readFileSync } from 'node:fs';
import type { Profiler } from 'node:inspector';
import { dirname, join, matchesGlob, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import v8ToIstanbul from 'v8-to-istanbul';
import type { CoverageMapData, FileCoverage, FileCoverageData } from 'istanbul-lib-coverage';

type ForFile = FileCoverage | FileCoverageData;

interface CachedSourceMap {
	lineLengths?: number[];
	data: object | null;
}

interface FileData extends ProcessCoverage {
	'source-map-cache'?: Record<string, CachedSourceMap>;
}

const included = '**/*.{js,cjs,mjs,ts,tsx,jsx}';

const excluded = [
	'**/node_modules/**',
	'**/*.d.ts',
	'coverage/**',
	'test{,s}/**',
	'packages/*/test{,s}/**',
	'**/__tests__/**',
	'test{,-*}.{js,cjs,mjs,ts,tsx,jsx}',
	'**/*{.,-}test.{js,cjs,mjs,ts,tsx,jsx}',
	'**/*.config.{js,cjs,mjs,ts}',
];

function isIncluded(path: string): boolean {
	return !path.startsWith('..' + sep) && matchesGlob(path, included) && !excluded.some(pattern => matchesGlob(path, pattern));
}

interface Raw {
	scripts: Profiler.ScriptCoverage[];
	sourceMaps: Map<string, CachedSourceMap>;
}

/** Read and merge the V8 coverage data in a directory. */
function readRaw(directory: string): Raw {
	const sourceMaps = new Map<string, CachedSourceMap>();
	const processes: ProcessCoverage[] = [];

	for (const name of readdirSync(directory)) {
		if (!name.endsWith('.json')) continue;

		let coverage: FileData;
		try {
			coverage = JSON.parse(readFileSync(join(directory, name), 'utf8'));
		} catch (error) {
			console.warn('Skipping invalid coverage data in', name + ':', error);
			continue;
		}

		for (const [url, sourceMap] of Object.entries(coverage['source-map-cache'] ?? {})) sourceMaps.set(url, sourceMap);

		processes.push({
			result: coverage.result.filter(({ url }) => url.startsWith('file:') && isIncluded(relative('.', fileURLToPath(url)))),
		});
	}

	return { scripts: mergeProcessCovs(processes).result, sourceMaps };
}

/** Convert V8 coverage to Istanbul coverage, applying source maps. */
async function convertScript({ url, functions }: Profiler.ScriptCoverage, sourceMap?: CachedSourceMap): Promise<ForFile[]> {
	const sources = sourceMap?.data && {
		sourceMap: { sourcemap: sourceMap.data },
		originalSource: '',
		source: (sourceMap.lineLengths ?? []).map(length => '.'.repeat(length) + '\n').join(''),
	};

	const converter = v8ToIstanbul(fileURLToPath(url), undefined, sources ?? undefined);
	await converter.load();
	converter.applyCoverage(functions);
	return Object.values(converter.toIstanbul());
}

/** Read the V8 coverage data in a directory as Istanbul coverage, keyed by absolute path. */
export async function read(directory: string): Promise<CoverageMapData> {
	const { scripts, sourceMaps } = readRaw(directory);

	const files: CoverageMapData = {};
	for (const script of scripts) {
		try {
			for (const file of await convertScript(script, sourceMaps.get(script.url))) files[file.path] = file;
		} catch (error) {
			console.warn('Skipping coverage for', fileURLToPath(script.url) + ':', error);
		}
	}
	return files;
}

const metrics = ['lines', 'branches', 'functions'] as const;

type Counts = Record<(typeof metrics)[number], number[]>;

function countsOf(file: ForFile): Counts {
	return { lines: Object.values(file.s), branches: Object.values(file.b).flat(), functions: Object.values(file.f) };
}

function combine(counts: Counts[]): Counts {
	return {
		lines: counts.flatMap(count => count.lines),
		branches: counts.flatMap(count => count.branches),
		functions: counts.flatMap(count => count.functions),
	};
}

function percent(counts: number[]): number {
	if (!counts.length) return 100;
	return Math.floor((counts.filter(count => count > 0).length * 10_000) / counts.length) / 100;
}

/** Lines that never ran or, when every line ran, lines with a branch that was never taken. */
export function uncoveredLines(file: ForFile): string {
	const covered = new Map<number, boolean>();
	for (const [id, { start }] of Object.entries(file.statementMap)) covered.set(start.line, file.s[id] > 0);

	if (covered.values().every(isCovered => isCovered)) {
		covered.clear();
		for (const [id, { loc }] of Object.entries(file.branchMap)) {
			covered.set(loc.start.line, (covered.get(loc.start.line) ?? true) && file.b[id].every(count => count > 0));
		}
	}

	const ranges: number[][] = [];
	let inRange = false;
	for (const [line, isCovered] of [...covered].sort(([first], [second]) => first - second)) {
		if (!isCovered) {
			if (inRange) ranges.at(-1)![1] = line;
			else ranges.push([line]);
		}
		inRange = !isCovered;
	}
	return ranges.map(range => range.join('-')).join(',');
}

function colorOf(value: number): 'green' | 'yellow' | 'red' {
	if (value >= 80) return 'green';
	return value >= 50 ? 'yellow' : 'red';
}

/** Print a table of coverage grouped by directory. */
export function print(coverage: CoverageMapData): void {
	const files = new Map(Object.values(coverage).map(file => [relative('.', file.path), file]));
	const directories = Map.groupBy([...files.keys()].sort(), path => dirname(path));

	const rows = [{ name: 'All files', counts: combine([...files.values()].map(countsOf)), uncovered: '' }];
	for (const [parent, paths] of [...directories].sort(([first], [second]) => (first < second ? -1 : 1))) {
		rows.push({ name: ' ' + parent, counts: combine(paths.map(path => countsOf(files.get(path)!))), uncovered: '' });
		for (const path of paths) {
			const file = files.get(path)!;
			rows.push({ name: '  ' + relative(parent, path), counts: countsOf(file), uncovered: uncoveredLines(file) });
		}
	}

	const nameWidth = Math.max(...rows.map(row => row.name.length));
	const uncoveredWidth = Math.max((process.stdout.columns || 100) - nameWidth - metrics.length * 12 - 3, 16);

	console.log(styleText('bold', ['File'.padEnd(nameWidth), ...metrics.map(metric => `% ${metric}`.padStart(11)), '  Uncovered lines'].join(' ')));
	for (const { name, counts, uncovered } of rows) {
		const shown = uncovered.length > uncoveredWidth ? uncovered.slice(0, uncoveredWidth - 1) + '…' : uncovered;
		const cells = metrics.map(metric => {
			const value = percent(counts[metric]);
			return styleText(colorOf(value), value.toString().padStart(11));
		});
		console.log(name.padEnd(nameWidth), ...cells, ' ' + styleText('dim', shown));
	}
}
