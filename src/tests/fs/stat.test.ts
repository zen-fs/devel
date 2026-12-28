// SPDX-License-Identifier: LGPL-3.0-or-later
import { defaultContext, hasAccess, type Stats } from '@zenfs/core';
import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { config, fs } from '../common.js';

suite('Stats', () => {
	const existing_file = 'x.txt';

	test('stat empty path', config('async'), async () => {
		await assert.rejects(fs.promises.stat(''));
	});

	test('stat directory', config('async'), async () => {
		const stats = await fs.promises.stat('/');
		assert(stats instanceof fs.Stats);
	});

	test('lstat directory', config('async'), async () => {
		const stats = await fs.promises.lstat('/');
		assert(stats instanceof fs.Stats);
	});

	test('FileHandle.stat', config('async'), async () => {
		const handle = await fs.promises.open(existing_file, 'r');
		const stats = await handle.stat();
		assert(stats instanceof fs.Stats);
		await handle.close();
	});

	test('fstatSync file', config('sync'), () => {
		const fd = fs.openSync(existing_file, 'r');
		const stats = fs.fstatSync(fd);
		assert(stats instanceof fs.Stats);
		fs.close(fd);
	});

	test('hasAccess for non-root access', config('sync', 'permissions', 'root'), () => {
		const newFile = 'new.txt';

		fs.writeFileSync(newFile, 'hello', { mode: 0o640 });

		const prevCredentials = { ...defaultContext.credentials };
		const uid = 33;
		const nonRootCredentials = {
			uid,
			gid: uid,
			euid: uid,
			egid: uid,
			suid: uid,
			sgid: uid,
		};

		fs.chownSync(newFile, 0, nonRootCredentials.gid); // creating with root-user so that non-root user can access

		Object.assign(defaultContext.credentials, nonRootCredentials);
		const stat = fs.statSync(newFile);

		assert.equal(stat.gid, nonRootCredentials.gid);
		assert.equal(stat.uid, 0);
		assert.equal(hasAccess(defaultContext, stat, fs.constants.R_OK), true);
		assert.equal(hasAccess(defaultContext, stat, fs.constants.W_OK), false);
		assert.equal(hasAccess(defaultContext, stat, fs.constants.X_OK), false);
		// changing group

		Object.assign(defaultContext.credentials, { ...nonRootCredentials, gid: 44, egid: 44 });

		assert.equal(hasAccess(defaultContext, stat, fs.constants.R_OK), false);
		assert.equal(hasAccess(defaultContext, stat, fs.constants.W_OK), false);
		assert.equal(hasAccess(defaultContext, stat, fs.constants.X_OK), false);

		Object.assign(defaultContext.credentials, prevCredentials);
	});

	const missing = '/does-not-exist';

	test('statSync throws for a missing entry', config('sync'), () => {
		assert.throws(() => fs.statSync(missing), { code: 'ENOENT' });
		assert.throws(() => fs.statSync(missing, { throwIfNoEntry: true }), { code: 'ENOENT' });
	});

	test('statSync with throwIfNoEntry: false', config('sync'), () => {
		assert.equal(fs.statSync(missing, { throwIfNoEntry: false }), undefined);
		assert.equal(fs.statSync(existing_file + '/nope', { throwIfNoEntry: false }), undefined);
	});

	test('lstatSync with throwIfNoEntry: false', config('sync'), () => {
		assert.throws(() => fs.lstatSync(missing), { code: 'ENOENT' });
		assert.equal(fs.lstatSync(missing, { throwIfNoEntry: false }), undefined);
	});

	test('stat with throwIfNoEntry: false', config('async'), async () => {
		await assert.rejects(fs.promises.stat(missing), { code: 'ENOENT' });
		assert.equal(await fs.promises.stat(missing, { throwIfNoEntry: false }), undefined);
		assert.equal(await fs.promises.stat(existing_file + '/nope', { throwIfNoEntry: false }), undefined);
	});

	test('stat callback with throwIfNoEntry: false', config('async'), async () => {
		const { promise, resolve, reject } = Promise.withResolvers<Stats | undefined>();
		fs.stat(missing, { throwIfNoEntry: false }, (error, stats) => (error ? reject(error) : resolve(stats)));
		assert.equal(await promise, undefined);
	});

	test('stat file', config('async'), async () => {
		const stats = await fs.promises.stat(existing_file);
		assert(!stats.isDirectory());
		assert(stats.isFile());
		assert(!stats.isSocket());
		assert(!stats.isBlockDevice());
		assert(!stats.isCharacterDevice());
		assert(!stats.isFIFO());
		assert(!stats.isSymbolicLink());
		assert(stats instanceof fs.Stats);
	});

	test('Date properties are enumerable and stored when accessed', config('sync'), () => {
		const stats = fs.statSync('/');
		const enumerated: string[] = [];
		for (const key in stats) enumerated.push(key);
		for (const name of ['atime', 'mtime', 'ctime', 'birthtime']) assert(enumerated.includes(name));

		assert(!Object.keys(stats).includes('atime'));
		assert(stats.atime instanceof Date);
		assert(Object.keys(stats).includes('atime'));

		const atimeMs = stats.atimeMs;
		stats.atime = new Date(0);
		assert.equal(stats.atime.getTime(), 0);
		assert.equal(stats.atimeMs, atimeMs);
	});

	test('stat and lstat can be aborted', config('async'), async () => {
		const reason = new Error('reason');
		const error = { name: 'AbortError', code: 'ABORT_ERR', cause: reason };
		await assert.rejects(fs.promises.stat('/', { signal: AbortSignal.abort(reason) }), error);
		await assert.rejects(fs.promises.lstat('/', { signal: AbortSignal.abort(reason) }), error);

		const { promise, resolve } = Promise.withResolvers<unknown>();
		fs.stat('/', { signal: AbortSignal.abort(reason) }, resolve);
		assert.equal(((await promise) as Error).name, 'AbortError');

		const controller = new AbortController();
		const pending = fs.promises.stat('/', { signal: controller.signal });
		controller.abort(reason);
		await assert.rejects(pending, error);
	});

	test('bigint stats have bigint fields', async () => {
		const path = 'stat-bigint.txt';
		fs.writeFileSync(path, 'abc');
		const fields = [
			'dev',
			'ino',
			'mode',
			'nlink',
			'uid',
			'gid',
			'rdev',
			'size',
			'blksize',
			'blocks',
			'atimeMs',
			'mtimeMs',
			'ctimeMs',
			'birthtimeMs',
		] as const;

		for (const stats of [
			fs.statSync(path, { bigint: true }),
			fs.lstatSync(path, { bigint: true }),
			await fs.promises.stat(path, { bigint: true }),
		]) {
			for (const field of fields) assert.equal(typeof stats[field], 'bigint', field);
			assert.equal(stats.size, 3n);
			assert(stats.isFile());
		}
	});

	test('watchFile with bigint', async () => {
		const path = 'stat-watch-bigint.txt';
		fs.writeFileSync(path, 'abc');

		const { promise, resolve } = Promise.withResolvers<[unknown, unknown]>();
		fs.watchFile(path, { bigint: true, interval: 5 }, (current, previous) => resolve([current.size, previous.size]));
		setTimeout(() => fs.writeFileSync(path, 'abcd'), 20);

		assert.deepEqual(await promise, [4n, 3n]);
		fs.unwatchFile(path);
	});

	test('Stats can not be constructed directly', config('node27'), () => {
		const illegal = { name: 'TypeError', code: 'ERR_ILLEGAL_CONSTRUCTOR' };
		assert.throws(() => Reflect.construct(fs.Stats, []), illegal);
		assert.throws(() => Reflect.construct(fs.Stats, [0, 0o100644, 1, 0, 0, 0, 4096, 1, 0, 0]), illegal);
		assert.throws(() => Reflect.construct(fs.Stats, [{ size: 1 }]), illegal);
	});

	test('Stats.isStats', config('node27'), () => {
		fs.writeFileSync('/isStats.txt', 'data');
		const stats = fs.statSync('/isStats.txt');
		const bigintStats = fs.statSync('/isStats.txt', { bigint: true });

		assert.equal(fs.Stats.isStats(stats), true);
		assert.equal(fs.Stats.isStats(bigintStats), true);
		assert.equal(bigintStats instanceof fs.Stats, false);

		// oxlint-disable-next-line typescript/no-misused-spread
		assert.equal(fs.Stats.isStats({ ...stats }), false);
		assert.equal(fs.Stats.isStats(fs.statfsSync('/')), false);
		assert.equal(fs.Stats.isStats(null), false);
		assert.equal(fs.Stats.isStats(fs.Stats), false);
	});
});
