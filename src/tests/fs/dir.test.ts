// SPDX-License-Identifier: LGPL-3.0-or-later
import { sync, type Dirent } from '@zenfs/core';
import assert, { rejects } from 'node:assert/strict';
import { suite, test } from 'node:test';
import { config, fs } from '../common.js';

const testFile = 'test-file.txt';
fs.writeFileSync(testFile, 'Sample content');
fs.mkdirSync('test-directory');
fs.symlinkSync(testFile, 'test-symlink');
const testDirPath = 'test-dir';
const testFiles = ['file1.txt', 'file2.txt'];
fs.mkdirSync(testDirPath);
for (const file of testFiles) {
	fs.writeFileSync(`${testDirPath}/${file}`, 'Sample content');
}
await sync();

suite('Dir', config('directories'), () => {
	test('read()', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);

		const dirent1 = await dir.read();
		assert(dirent1 instanceof fs.Dirent);
		assert(testFiles.includes(dirent1?.name));

		const dirent2 = await dir.read();
		assert(dirent2 instanceof fs.Dirent);
		assert(testFiles.includes(dirent2?.name));

		const dirent3 = await dir.read();
		assert.equal(dirent3, null);

		await dir.close();
	});

	test('readSync()', config('sync'), () => {
		const dir = fs.opendirSync(testDirPath);

		const dirent1 = dir.readSync();
		assert(dirent1 instanceof fs.Dirent);
		assert(testFiles.includes(dirent1?.name));

		const dirent2 = dir.readSync();
		assert(dirent2 instanceof fs.Dirent);
		assert(testFiles.includes(dirent2?.name));

		const dirent3 = dir.readSync();
		assert.equal(dirent3, null);

		dir.closeSync();
	});

	test('close()', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		await dir.close();
		rejects(dir.read());
	});

	test('closeSync()', config('sync'), () => {
		const dir = fs.opendirSync(testDirPath);
		dir.closeSync();
		assert.throws(() => dir.readSync());
	});

	test('asynchronous iteration', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		const dirents: Dirent[] = [];

		for await (const dirent of dir) {
			dirents.push(dirent);
		}

		assert.equal(dirents.length, 2);
		assert(dirents[0] instanceof fs.Dirent);
		assert(testFiles.includes(dirents[0].name));
		assert(testFiles.includes(dirents[1].name));
	});

	test('recursive', async () => {
		fs.mkdirSync('dir-recursive/nested', { recursive: true });
		fs.writeFileSync('dir-recursive/top.txt', '');
		fs.writeFileSync('dir-recursive/nested/deep.txt', '');
		const expected = ['nested', 'nested/deep.txt', 'top.txt'];
		const relative = (dirent: Dirent) => (dirent.parentPath.endsWith('nested') ? 'nested/' : '') + dirent.name;

		const dir = fs.opendirSync('dir-recursive', { recursive: true });
		const names: string[] = [];
		for (let dirent; (dirent = dir.readSync());) names.push(relative(dirent));
		dir.closeSync();
		assert.deepEqual(names.sort(), expected);

		const asyncNames: string[] = [];
		for await (const dirent of await fs.promises.opendir('dir-recursive', { recursive: true, bufferSize: 1 })) asyncNames.push(relative(dirent));
		assert.deepEqual(asyncNames.sort(), expected);
	});

	test('opendirSync validates bufferSize', config('sync'), () => {
		assert.throws(() => fs.opendirSync(testDirPath, { bufferSize: 0 }), { code: 'ERR_OUT_OF_RANGE', name: 'RangeError' });
		assert.throws(() => fs.opendirSync(testDirPath, { bufferSize: 1.5 }), { code: 'ERR_OUT_OF_RANGE', name: 'RangeError' });
		assert.throws(() => fs.opendirSync(testDirPath, { bufferSize: undefined }), { code: 'ERR_INVALID_ARG_TYPE', name: 'TypeError' });
		assert.throws(() => fs.opendirSync(testDirPath, { bufferSize: '1' as any }), { code: 'ERR_INVALID_ARG_TYPE', name: 'TypeError' });
		fs.opendirSync(testDirPath, { bufferSize: 2 ** 32 - 1 }).closeSync();
	});

	test('read after directory is closed', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		await dir.close();
		await assert.rejects(dir.read());
	});

	test('read with a callback', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		const { promise, resolve, reject } = Promise.withResolvers<Dirent | null | undefined>();
		dir.read((error, dirent) => (error ? reject(error) : resolve(dirent)));
		assert(testFiles.includes((await promise)!.name));
		await dir.close();
	});

	test('read with a callback after directory is closed', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		await dir.close();
		assert.throws(() => dir.read(() => {}), { code: 'ERR_DIR_CLOSED' });
	});

	test('readSync after directory is closed', config('sync'), () => {
		const dir = fs.opendirSync(testDirPath);
		dir.closeSync();
		assert.throws(() => dir.readSync());
	});

	test('close multiple times', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		await dir.close();
		await assert.rejects(dir.close(), { code: 'ERR_DIR_CLOSED' });
	});

	test('close with a callback multiple times', config('async'), async () => {
		const dir = fs.opendirSync(testDirPath);
		dir.closeSync();

		let isSync = true;
		const { promise, resolve } = Promise.withResolvers<[unknown, boolean]>();
		dir.close(error => resolve([error, isSync]));
		isSync = false;

		const [error, calledSynchronously] = await promise;
		assert.equal((error as NodeJS.ErrnoException)?.code, 'ERR_DIR_CLOSED');
		assert(!calledSynchronously);
	});

	test('closeSync multiple times', config('sync'), () => {
		const dir = fs.opendirSync(testDirPath);
		dir.closeSync();
		assert.throws(() => dir.closeSync(), { code: 'ERR_DIR_CLOSED' });
	});
});
