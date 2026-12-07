// SPDX-License-Identifier: LGPL-3.0-or-later
import * as io from 'ioium/node';
import { writeFileSync } from 'node:fs';
import * as z from 'zod';

export const MarkStatus = z.literal(['resolved', 'ignored']);
export type MarkStatus = z.infer<typeof MarkStatus>;

/** Shared fields, after the status-specific ones so parsing keeps the file's key order */
const Mark = {
	note: z.string().optional(),
	/** @todo use `z.plainDateTime` pending https://github.com/colinhacks/zod/pull/5961 */
	date: z.iso.date(),
};

export const Resolved = z.object({
	status: z.literal('resolved'),
	/** Semver range */
	version: z.string(),
	commits: z.hex().array().optional(),
	...Mark,
});

export interface Resolved extends z.infer<typeof Resolved> {}

export const ignoreReasons = [
	'native',
	'internal',
	'permission-model',
	'performance',
	'platform',
	'documentation',
	'tests',
	'deprecation',
	'revert',
	'other',
] as const;

export type IgnoreReason = (typeof ignoreReasons)[number];

export const Ignored = z.object({
	status: z.literal('ignored'),
	reason: z.literal(ignoreReasons),
	...Mark,
});

export interface Ignored extends z.infer<typeof Ignored> {}

export const MarkEntry = z.discriminatedUnion('status', [Resolved, Ignored]);

export type MarkEntry = Resolved | Ignored;

/**
 * Manual marks on PRs (`#<number>`) and APIs (by ID), backed by a JSON file.
 */
export type Marks = Map<string, MarkEntry>;

export const defaultMarksPath = 'node-compat.json';

/**
 * @throws if the file or any mark is invalid
 */
export function readMarks(path: string = defaultMarksPath): Marks {
	return new Map(Object.entries(io.readJSON(path, z.record(z.string(), MarkEntry))));
}

/**
 * Writes marks formatted like Prettier, with arrays of strings on one line.
 */
export function writeMarks(marks: Marks, path: string = defaultMarksPath): void {
	const content = JSON.stringify(Object.fromEntries(marks), null, '\t').replace(
		/\[\s+("[^"\n]*"(?:,\s+"[^"\n]*")*)\s+\]/g,
		(_, items: string) => `[${items.split(/,\s+/).join(', ')}]`,
	);
	writeFileSync(path, content + '\n');
}

export type MarkInit = Omit<Resolved, 'date'> | Omit<Ignored, 'date'>;

export function createMark<T extends MarkInit>(init: T): Extract<MarkEntry, { status: T['status'] }> {
	return MarkEntry.parse({
		date: new Date().toISOString().slice(0, 10),
		...init,
	}) as Extract<MarkEntry, { status: T['status'] }>;
}
