// SPDX-License-Identifier: LGPL-3.0-or-later
import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { config, fs } from '../common.js';

const file = '/mode.txt';
fs.writeFileSync(file, 'data');

const invalid = [
	[-1, 'RangeError', 'ERR_OUT_OF_RANGE'],
	[1.5, 'RangeError', 'ERR_OUT_OF_RANGE'],
	[2 ** 32, 'RangeError', 'ERR_OUT_OF_RANGE'],
	['abc', 'TypeError', 'ERR_INVALID_ARG_VALUE'],
	['0o755', 'TypeError', 'ERR_INVALID_ARG_VALUE'],
	[{}, 'TypeError', 'ERR_INVALID_ARG_TYPE'],
] as const;

/** Invalid modes, without the object that `mkdir` reads as options */
const primitives = invalid.filter(([mode]) => typeof mode != 'object');

let directories = 0;
const directory = () => `/modeDir${directories++}`;

/**
 * Asserts that `call` throws for every invalid mode, with `name` in the message.
 */
function assertThrows(call: (mode: any) => unknown, name: string = 'mode', modes: readonly (typeof invalid)[number][] = invalid): void {
	for (const [mode, errorName, code] of modes) {
		assert.throws(() => call(mode), { name: errorName, code, message: new RegExp(`["']${name.replace('.', '\\.')}["']`) }, String(mode));
	}
}

/**
 * Asserts that `call` rejects for every invalid mode, with `name` in the message.
 */
async function assertRejects(
	call: (mode: any) => Promise<unknown>,
	name: string = 'mode',
	modes: readonly (typeof invalid)[number][] = invalid,
): Promise<void> {
	for (const [mode, errorName, code] of modes) {
		await assert.rejects(call(mode), { name: errorName, code, message: new RegExp(`["']${name.replace('.', '\\.')}["']`) }, String(mode));
	}
}

suite('File modes', () => {
	test('sync functions throw for invalid modes', config('sync'), () => {
		assertThrows(mode => fs.openSync(file, 'r', mode));
		assertThrows(mode => fs.chmodSync(file, mode));
		const fd = fs.openSync(file, 'r');
		try {
			assertThrows(mode => fs.fchmodSync(fd, mode));
		} finally {
			fs.closeSync(fd);
		}
		assertThrows(mode => fs.mkdirSync(directory(), mode), 'mode', primitives);
		assertThrows(mode => fs.mkdirSync(directory(), { mode }), 'options.mode');
		assertThrows(mode => fs.writeFileSync(file, 'data', { mode }));
		assertThrows(mode => fs.appendFileSync(file, '', { mode }));
	});

	test('callback functions throw synchronously for invalid modes', config('async'), () => {
		const unreachable = () => assert.fail('called back');
		assertThrows(mode => fs.open(file, 'r', mode, unreachable));
		assertThrows(mode => fs.chmod(file, mode, unreachable));
		const fd = fs.openSync(file, 'r');
		try {
			assertThrows(mode => fs.fchmod(fd, mode, unreachable));
		} finally {
			fs.closeSync(fd);
		}
		assertThrows(mode => fs.mkdir(directory(), mode, unreachable), 'mode', primitives);
		assertThrows(mode => fs.mkdir(directory(), { mode }, unreachable), 'options.mode');
		assertThrows(mode => fs.writeFile(file, 'data', { mode }, unreachable));
		assertThrows(mode => fs.appendFile(file, '', { mode }, unreachable));
	});

	test('promise functions reject for invalid modes', config('async'), async () => {
		await assertRejects(mode => fs.promises.open(file, 'r', mode));
		await assertRejects(mode => fs.promises.chmod(file, mode));
		await using handle = await fs.promises.open(file, 'r');
		await assertRejects(mode => handle.chmod(mode));
		await assertRejects(mode => fs.promises.mkdir(directory(), mode), 'mode', primitives);
		await assertRejects(mode => fs.promises.mkdir(directory(), { mode }));
		await assertRejects(mode => fs.promises.writeFile(file, 'data', { mode }));
		await assertRejects(mode => fs.promises.appendFile(file, '', { mode }));
	});

	test('lchmod rejects invalid modes', config('lchmod', 'async'), async () => {
		await assertRejects(mode => fs.promises.lchmod(file, mode));
	});

	test('octal strings are parsed', config('sync', 'async'), async () => {
		fs.chmodSync(file, '600');
		assert.equal(fs.statSync(file).mode & 0o777, 0o600);
		await fs.promises.chmod(file, '644');
		assert.equal(fs.statSync(file).mode & 0o777, 0o644);
	});

	test('a null mode uses the default', config('sync', 'async'), async () => {
		fs.closeSync(fs.openSync(file, 'r', null));
		await (await fs.promises.open(file, 'r', null)).close();
		const path = directory();
		fs.mkdirSync(path, null);
		assert(fs.statSync(path).isDirectory());
	});

	test('mkdir reads options from any value that is not a mode', config('sync', 'async'), async () => {
		for (const options of [true, {}, Symbol('options')]) {
			const sync = directory();
			fs.mkdirSync(sync, options as any);
			assert(fs.statSync(sync).isDirectory());

			const promised = directory();
			await fs.promises.mkdir(promised, options as any);
			assert(fs.statSync(promised).isDirectory());
		}
	});

	test('readFile ignores the mode option', config('sync', 'async'), async () => {
		assert.equal(fs.readFileSync(file, { mode: -1 } as any).toString(), 'data');
		assert.equal((await fs.promises.readFile(file, { mode: -1 } as any)).toString(), 'data');
	});

	test('modes above INT32_MAX are rejected', config('node27', 'sync', 'async'), async () => {
		const tooLarge = { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: /It must be >= 0 && <= 2147483647/ };
		for (const mode of [2 ** 31, 2 ** 32 - 1]) {
			assert.throws(() => fs.chmodSync(file, mode), tooLarge);
			assert.throws(() => fs.openSync(file, 'r', mode), tooLarge);
			assert.throws(() => fs.mkdirSync(directory(), mode), tooLarge);
			await assert.rejects(fs.promises.chmod(file, mode), tooLarge);
		}
		fs.chmodSync(file, 2 ** 31 - 1);
		fs.chmodSync(file, 0o644);
	});

	test('streams validate the mode when created', config('node27', 'streams'), () => {
		const invalid = { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: /"options\.mode"/ };
		assert.throws(() => fs.createReadStream(file, { mode: -1 }), invalid);
		assert.throws(() => fs.createWriteStream('/modeStream.txt', { mode: 2 ** 31 }), invalid);
	});

	test('streams from a file descriptor ignore the mode', config('streams'), async () => {
		const chunks: string[] = [];
		for await (const chunk of fs.createReadStream(file, { fd: fs.openSync(file, 'r'), mode: -1 })) chunks.push(chunk.toString());
		assert.equal(chunks.join(''), 'data');
	});
});
