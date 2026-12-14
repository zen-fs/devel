// SPDX-License-Identifier: LGPL-3.0-or-later
import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import { suite, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { config, fs } from '../common.js';

// Top-level initialization
const testFilePath = 'test-file.txt';
const testData = 'Hello, World!';
await fs.promises.writeFile(testFilePath, testData);

const testFilePathWrite = 'test-file-write.txt';
await fs.promises.writeFile(testFilePathWrite, ''); // Ensure the file exists

suite('Streams', config('streams'), () => {
	test('createReadStream reads 64 KiB chunks when highWaterMark is 0', config('node27'), async () => {
		fs.writeFileSync('/hwm0.bin', new Uint8Array(100_000));
		const sizes: number[] = [];
		for await (const chunk of fs.createReadStream('/hwm0.bin', { highWaterMark: 0 })) sizes.push(chunk.byteLength);
		assert.deepEqual(sizes, [65536, 34464]);
	});

	test('ReadStream reads data correctly', (_, done) => {
		const readStream = fs.createReadStream(testFilePath);

		let data = '';
		readStream.on('data', chunk => {
			data += chunk;
		});
		readStream.on('end', () => {
			assert.equal(data, testData);
			done();
		});
		readStream.on('error', err => {
			done(err);
		});
	});

	test('ReadStream close method works', (_, done) => {
		const readStream = fs.createReadStream(testFilePath);

		let closed = false;
		readStream.on('close', () => {
			closed = true;
		});

		// Closing before the stream has finished reading is a premature close
		readStream.close(err => {
			assert.equal((err as NodeJS.ErrnoException | null)?.code, 'ERR_STREAM_PREMATURE_CLOSE');
			assert(closed);
			done();
		});
	});

	test('WriteStream writes data correctly', async () => {
		const writeStream = fs.createWriteStream(testFilePathWrite);

		const { promise, resolve, reject } = Promise.withResolvers();
		writeStream.on('finish', resolve);
		writeStream.on('error', reject);
		writeStream.end(testData, 'utf8');
		await promise;

		assert.equal(fs.readFileSync(testFilePathWrite, 'utf8'), testData);
	});

	test('WriteStream close method works', (_, done) => {
		const writeStream = fs.createWriteStream(testFilePathWrite);
		let closed = false;
		writeStream.on('close', () => {
			closed = true;
		});
		writeStream.close(err => {
			assert.ifError(err);
			assert(closed);
			done();
		});
	});

	test('createReadStream with start', async () => {
		await fs.promises.writeFile('hello.txt', 'Hello world');

		const stream = fs.createReadStream('hello.txt', { start: 6, encoding: 'utf-8' });

		const data = (await stream.toArray()).join('');

		assert.equal(data, 'world');
	});

	test('createReadStream with end', async () => {
		await fs.promises.writeFile('hello.txt', 'Hello world');

		const stream = fs.createReadStream('hello.txt', { end: 4, encoding: 'utf-8' });

		const data = (await stream.toArray()).join('');

		assert.equal(data, 'Hello');
	});

	test('ReadStream exposes start and end', async () => {
		const ranged = fs.createReadStream(testFilePath, { start: 2, end: 5 });
		assert.equal(ranged.start, 2);
		assert.equal(ranged.end, 5);
		ranged.destroy();

		const unranged = fs.createReadStream(testFilePath);
		assert.equal(unranged.start, undefined);
		assert.equal(unranged.end, Infinity);
		unranged.destroy();

		const handle = await fs.promises.open(testFilePath, 'r');
		const fromHandle = handle.createReadStream({ start: 1, autoClose: false });
		assert.equal(fromHandle.start, 1);
		assert.equal(fromHandle.end, Infinity);
		fromHandle.destroy();
		await handle.close();
	});

	test('FileHandle.createReadStream reads data correctly', async () => {
		await using fileHandle = await fs.promises.open(testFilePath, 'r');
		const readStream = fileHandle.createReadStream({ encoding: 'utf-8' });
		const [data] = await readStream.toArray();
		assert.equal(data, testData);
	});

	test('FileHandle.createWriteStream writes data correctly', async () => {
		await using fileHandle = await fs.promises.open(testFilePathWrite, 'w');
		const writeStream = fileHandle.createWriteStream();

		const { promise, resolve, reject } = Promise.withResolvers();
		writeStream.on('finish', resolve);
		writeStream.on('error', reject);
		writeStream.end(testData, 'utf8');
		await promise;

		const data = await fs.promises.readFile(testFilePathWrite, 'utf8');
		assert.equal(data, testData);
	});

	test('readable web stream', async () => {
		await using fileHandle = await fs.promises.open(testFilePath, 'r');
		const webStream = fileHandle.readableWebStream();

		let data = '';

		const decoder = new TextDecoder();

		for await (const chunk of webStream) {
			data += decoder.decode(chunk);
		}

		assert.equal(data, testData);
	});

	test('FileHandle.createReadStream after close should give an error', async () => {
		const fileHandle = await fs.promises.open(testFilePath, 'r');
		await fileHandle.close();
		// Closing invalidates the descriptor, so it fails range validation
		assert.throws(() => fileHandle.createReadStream(), { code: 'ERR_OUT_OF_RANGE' });
	});

	test('FileHandle.createWriteStream after close should give an error', async () => {
		const fileHandle = await fs.promises.open(testFilePathWrite, 'w');
		await fileHandle.close();
		// Closing invalidates the descriptor, so it fails range validation
		assert.throws(() => fileHandle.createWriteStream(), { code: 'ERR_OUT_OF_RANGE' });
	});

	// A file large enough to span several chunks, so the read path has to stitch
	// them back together and the vnode cache has to grow to hold them.
	const large = new Uint8Array(200 * 1024);
	for (let i = 0; i < large.length; i++) large[i] = (i * 31 + 7) & 0xff;

	test('createReadStream reads a multi-chunk file byte for byte', async () => {
		await fs.promises.writeFile('large.bin', large);

		const chunks: Uint8Array[] = [];
		for await (const chunk of fs.createReadStream('large.bin')) chunks.push(chunk as Uint8Array);

		assert.deepEqual(Buffer.concat(chunks), large);
	});

	test('createReadStream honors highWaterMark as the chunk size', async () => {
		await fs.promises.writeFile('large.bin', large);

		const highWaterMark = 64 * 1024;
		const sizes: number[] = [];
		for await (const chunk of fs.createReadStream('large.bin', { highWaterMark })) sizes.push((chunk as Uint8Array).byteLength);

		// Every chunk but the last is a full highWaterMark, and they sum to the file
		assert.deepEqual(sizes.slice(0, -1), Array(sizes.length - 1).fill(highWaterMark));
		assert.equal(
			sizes.reduce((a, b) => a + b, 0),
			large.length,
		);
	});

	test('createReadStream with start and end spanning chunks', async () => {
		await fs.promises.writeFile('large.bin', large);

		// `end` is inclusive, and this range deliberately starts and stops mid-chunk
		const start = 1000;
		const end = 150_000;
		const chunks: Uint8Array[] = [];
		for await (const chunk of fs.createReadStream('large.bin', { start, end, highWaterMark: 8192 })) chunks.push(chunk as Uint8Array);

		assert.deepEqual(Buffer.concat(chunks), large.subarray(start, end + 1));
	});

	test('a read stream does not read past the end of the file', async () => {
		await fs.promises.writeFile('small.bin', large.subarray(0, 10));

		const chunks: Uint8Array[] = [];
		for await (const chunk of fs.createReadStream('small.bin', { highWaterMark: 64 * 1024 })) chunks.push(chunk as Uint8Array);

		assert.equal(chunks.length, 1);
		assert.deepEqual(chunks[0], large.subarray(0, 10));
	});

	test('a read stream over an empty file ends without a chunk', async () => {
		await fs.promises.writeFile('empty.bin', '');

		const chunks: unknown[] = [];
		for await (const chunk of fs.createReadStream('empty.bin')) chunks.push(chunk);

		assert.deepEqual(chunks, []);
	});

	const text = async (stream: AsyncIterable<string | Uint8Array>) => {
		const chunks: Buffer[] = [];
		for await (const chunk of stream) chunks.push(Buffer.from(chunk));
		return Buffer.concat(chunks).toString();
	};

	const isOpen = (fd: number) => {
		try {
			fs.fstatSync(fd);
			return true;
		} catch {
			return false;
		}
	};

	test('createReadStream uses the fd option and closes it', async () => {
		const fd = fs.openSync(testFilePath, 'r');
		assert.equal(await text(fs.createReadStream(null as any, { fd })), testData);
		await setTimeout(10);
		assert(!isOpen(fd));
	});

	test('createReadStream leaves the fd open with autoClose false', async () => {
		const fd = fs.openSync(testFilePath, 'r');
		assert.equal(await text(fs.createReadStream(null as any, { fd, autoClose: false, start: 7 })), testData.slice(7));
		await setTimeout(10);
		assert(isOpen(fd));
		fs.closeSync(fd);
	});

	test('createWriteStream uses the fd option', async () => {
		const file = 'stream-write-fd.txt';
		const fd = fs.openSync(file, 'w');
		const stream = fs.createWriteStream(null as any, { fd });
		stream.end('written');
		await once(stream, 'finish');
		await setTimeout(10);
		assert.equal(fs.readFileSync(file, 'utf8'), 'written');
		assert(!isOpen(fd));
	});

	test('createWriteStream uses the flags option', async () => {
		const file = 'stream-append.txt';
		fs.writeFileSync(file, 'x');
		const stream = fs.createWriteStream(file, { flags: 'a' });
		stream.end('y');
		await once(stream, 'finish');
		await setTimeout(10);
		assert.equal(fs.readFileSync(file, 'utf8'), 'xy');
	});

	test('readableWebStream closes the handle with autoClose', async () => {
		const handle = await fs.promises.open(testFilePath);
		const chunks: Buffer[] = [];
		for await (const chunk of handle.readableWebStream({ autoClose: true }) as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
		assert.equal(Buffer.concat(chunks).toString(), testData);
		assert.equal(handle.fd, -1);

		const cancelled = await fs.promises.open(testFilePath);
		await cancelled.readableWebStream({ autoClose: true }).cancel();
		assert.equal(cancelled.fd, -1);
	});

	test('Streams without start read from the current position', async () => {
		const handle = await fs.promises.open(testFilePath);
		await handle.read(Buffer.alloc(7));
		assert.equal(await text(handle.createReadStream({ autoClose: false })), testData.slice(7));
		assert.equal((await handle.read(Buffer.alloc(1))).bytesRead, 0);
		await handle.close();

		const fd = fs.openSync(testFilePath, 'r');
		fs.readSync(fd, Buffer.alloc(7));
		assert.equal(await text(fs.createReadStream(null as any, { fd, autoClose: false, end: 2 })), testData.slice(7, 10));
		fs.closeSync(fd);

		const webHandle = await fs.promises.open(testFilePath);
		await webHandle.read(Buffer.alloc(7));
		assert.equal(await text(webHandle.readableWebStream()), testData.slice(7));
		await webHandle.close();
	});

	test('Streams with start do not move the current position', async () => {
		const fd = fs.openSync(testFilePath, 'r');
		fs.readSync(fd, Buffer.alloc(7));
		assert.equal(await text(fs.createReadStream(null as any, { fd, autoClose: false, start: 0, end: 4 })), testData.slice(0, 5));
		const next = Buffer.alloc(1);
		fs.readSync(fd, next);
		assert.equal(next.toString(), testData[7]);
		fs.closeSync(fd);
	});

	test('Streams expose fd, which stays open with autoClose false', async () => {
		const path = 'stream-fd.txt';
		const stream = fs.createWriteStream(path, { autoClose: false });
		assert.equal(stream.fd, null);

		stream.end('abc');
		await once(stream, 'finish');
		assert.equal(typeof stream.fd, 'number');
		fs.writeSync(stream.fd!, 'd');
		fs.closeSync(stream.fd!);
		assert.equal(fs.readFileSync(path, 'utf8'), 'abcd');

		const closing = fs.createWriteStream(path);
		closing.end('x');
		await once(closing, 'close');
		assert.equal(closing.fd, null);
	});

	test('Write streams without start write at the current position', async () => {
		const path = 'stream-write-position.txt';
		fs.writeFileSync(path, '12345');
		const fd = fs.openSync(path, 'r+');
		fs.readSync(fd, Buffer.alloc(2));

		const stream = fs.createWriteStream(null as any, { fd, autoClose: false });
		stream.end('XY');
		await once(stream, 'finish');
		fs.writeSync(fd, '!');
		fs.closeSync(fd);
		assert.equal(fs.readFileSync(path, 'utf8'), '12XY!');
	});

	test('Write streams decode strings with the encoding option', async () => {
		const path = 'stream-write-encoding.txt';
		const stream = fs.createWriteStream(path, { encoding: 'hex' });
		stream.end('6869');
		await once(stream, 'close');
		assert.equal(fs.readFileSync(path, 'utf8'), 'hi');

		const handle = await fs.promises.open(path, 'w');
		const handleStream = handle.createWriteStream({ encoding: 'base64' });
		handleStream.end('aGk=');
		await once(handleStream, 'close');
		assert.equal(fs.readFileSync(path, 'utf8'), 'hi');
	});

	test('Write streams reject the buffer encoding', async () => {
		const expected = { name: 'TypeError', code: 'ERR_UNKNOWN_ENCODING', message: 'Unknown encoding: buffer' };
		const handle = await fs.promises.open('stream-write-encoding.txt', 'w');
		assert.throws(() => handle.createWriteStream({ encoding: 'buffer' as BufferEncoding }), expected);
		await handle.close();
	});

	const range = (name: string, must: string, received: string) => ({
		name: 'RangeError',
		code: 'ERR_OUT_OF_RANGE',
		message: `The value of "${name}" is out of range. It must be ${must}. Received ${received}`,
	});

	const invalidRanges: [options: { start?: unknown; end?: unknown }, expected: object, writable: boolean][] = [
		[{ start: -1 }, range('start', '>= 0 && <= 9007199254740991', '-1'), true],
		[{ start: 1.5 }, range('start', 'an integer', '1.5'), true],
		[{ start: '1' }, { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' }, true],
		[{ end: -1 }, range('end', '>= 0 && <= 9007199254740991', '-1'), false],
		[{ start: 5, end: 2 }, range('start', '<= "end" (here: 2)', '5'), false],
	];

	test('Streams validate start and end', async () => {
		for (const [options, expected, writable] of invalidRanges) {
			assert.throws(() => fs.createReadStream(testFilePath, options as any), expected);
			if (writable) assert.throws(() => fs.createWriteStream(testFilePathWrite, options as any), expected);
		}

		const chunks: string[] = [];
		for await (const chunk of fs.createReadStream(testFilePath, { start: 7, end: Infinity, encoding: 'utf8' })) chunks.push(chunk as string);
		assert.equal(chunks.join(''), testData.slice(7));
	});

	test('FileHandle streams validate start and end', config('node27'), async () => {
		const handle = await fs.promises.open(testFilePath, 'r+');
		for (const [options, expected, writable] of invalidRanges) {
			assert.throws(() => handle.createReadStream(options as any), expected);
			if (writable) assert.throws(() => handle.createWriteStream(options as any), expected);
		}
		await handle.close();
	});

	test('Streams accept null options', async () => {
		const path = 'stream-null-options.txt';
		const writer = fs.createWriteStream(path, null as any);
		writer.end('null');
		await once(writer, 'close');

		const chunks: Buffer[] = [];
		for await (const chunk of fs.createReadStream(path, null as any)) chunks.push(chunk as Buffer);
		assert.equal(Buffer.concat(chunks).toString(), 'null');
	});

	test('Streams reject an invalid highWaterMark', () => {
		const expected = {
			name: 'TypeError',
			code: 'ERR_INVALID_ARG_VALUE',
			message: "The property 'options.highWaterMark' is invalid. Received -1",
		};
		assert.throws(() => fs.createReadStream(testFilePath, { highWaterMark: -1 }), expected);
		assert.throws(() => fs.createWriteStream(testFilePathWrite, { highWaterMark: -1 }), expected);
	});

	test('FileHandle stays usable after failed stream creation', config('node27'), async () => {
		const cases: [method: 'createReadStream' | 'createWriteStream', options: object, code: string][] = [
			['createReadStream', { end: -1 }, 'ERR_OUT_OF_RANGE'],
			['createReadStream', { highWaterMark: -1 }, 'ERR_INVALID_ARG_VALUE'],
			['createWriteStream', { start: -1 }, 'ERR_OUT_OF_RANGE'],
			['createWriteStream', { highWaterMark: -1 }, 'ERR_INVALID_ARG_VALUE'],
			['createWriteStream', { encoding: 'buffer' }, 'ERR_UNKNOWN_ENCODING'],
		];

		for (const [method, options, code] of cases) {
			const handle = await fs.promises.open('stream-failed.txt', 'w+');
			assert.throws(() => handle[method](options), { code });
			await handle.stat();
			await handle.close();
		}

		const handle = await fs.promises.open('stream-failed.txt', 'w+');
		const controller = new AbortController();
		assert.throws(() => handle.createWriteStream({ encoding: 'buffer', signal: controller.signal } as any), {
			code: 'ERR_UNKNOWN_ENCODING',
		});
		assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
		await handle.close();
	});

	test('Streams emit open and ready only when they open the file', async () => {
		const path = 'stream-events.txt';
		fs.writeFileSync(path, 'abc');

		async function events(stream: InstanceType<typeof fs.ReadStream> | InstanceType<typeof fs.WriteStream>): Promise<string[]> {
			const emitted: string[] = [];
			for (const event of ['open', 'ready', 'end', 'finish', 'close']) {
				stream.on(event, (fd: unknown) => emitted.push(event == 'open' ? `open(${typeof fd})` : event));
			}
			if (stream instanceof fs.ReadStream) stream.resume();
			else stream.end();
			await once(stream, 'close');
			return emitted;
		}

		assert.deepEqual(await events(fs.createReadStream(path)), ['open(number)', 'ready', 'end', 'close']);
		assert.deepEqual(await events(fs.createWriteStream(path)), ['open(number)', 'ready', 'finish', 'close']);
		assert.deepEqual(await events(fs.createReadStream(null as any, { fd: fs.openSync(path, 'r') })), ['end', 'close']);
		assert.deepEqual(await events(fs.createWriteStream(null as any, { fd: fs.openSync(path, 'w') })), ['finish', 'close']);
	});

	test('Streams use the fs option', async () => {
		const path = 'stream-fs-option.txt';
		fs.writeFileSync(path, 'hello');
		const calls: string[] = [];

		const operations = {
			open: (_: unknown, flags: string, mode: number, callback: (error: Error | null, fd: number) => void) => {
				calls.push('open');
				fs.open(path, flags, mode, callback as any);
			},
			read: (...args: Parameters<typeof fs.read>) => {
				calls.push('read');
				(fs.read as (...args: unknown[]) => void)(...args);
			},
			write: (...args: Parameters<typeof fs.write>) => {
				calls.push('write');
				(fs.write as (...args: unknown[]) => void)(...args);
			},
			close: (fd: number, callback: (error: Error | null) => void) => {
				calls.push('close');
				fs.close(fd, callback as any);
			},
		};

		let data = '';
		for await (const chunk of fs.createReadStream(path, { fs: operations, encoding: 'utf8' })) data += chunk;
		assert.equal(data, 'hello');
		assert.deepEqual([calls[0], calls.at(-1)], ['open', 'close']);
		assert(calls.includes('read'));

		calls.length = 0;
		const writer = fs.createWriteStream(path, { fs: operations });
		writer.end('written');
		await once(writer, 'close');
		assert.equal(fs.readFileSync(path, 'utf8'), 'written');
		assert.deepEqual(calls, ['open', 'write', 'close']);

		// Without opening or closing, `open` and `close` are not needed
		calls.length = 0;
		const fd = fs.openSync(path, 'r');
		data = '';
		for await (const chunk of fs.createReadStream(null as any, { fd, fs: { read: operations.read }, autoClose: false, encoding: 'utf8' }))
			data += chunk;
		fs.closeSync(fd);
		assert.equal(data, 'written');

		assert.throws(() => fs.createReadStream(path, { fs: { read: operations.read, close: operations.close } }), {
			code: 'ERR_INVALID_ARG_TYPE',
			message: /options\.fs\.open/,
		});
		assert.throws(() => fs.createReadStream(path, { fs: { open: operations.open, read: operations.read } }), {
			code: 'ERR_INVALID_ARG_TYPE',
			message: /options\.fs\.close/,
		});
		assert.throws(() => fs.createWriteStream(path, { fs: { open: operations.open, close: operations.close } as any }), {
			code: 'ERR_INVALID_ARG_TYPE',
			message: /options\.fs\.write/,
		});
	});

	suite('fs option with short writes', () => {
		const path = 'stream-short-write.txt';
		type WriteCallback = (error: Error | null, bytesWritten: number, buffer?: unknown) => void;

		const open = (_: unknown, flags: string, mode: number, callback: (error: Error | null, fd: number) => void) =>
			fs.open(path, flags, mode, callback as any);

		/** Writes at most 2 bytes per call */
		const write = (fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null, callback: WriteCallback) =>
			fs.write(fd, buffer, offset, Math.min(length, 2), position ?? undefined, (error, bytesWritten = 0) =>
				callback(error, bytesWritten, buffer),
			);

		const writev = (fd: number, buffers: Uint8Array[], position: number | null, callback: WriteCallback) => {
			const data = Buffer.concat(buffers);
			fs.write(fd, data, 0, Math.min(data.length, 2), position ?? undefined, (error, bytesWritten = 0) =>
				callback(error, bytesWritten, buffers),
			);
		};

		async function finish(stream: ReturnType<typeof fs.createWriteStream>, data: string): Promise<void> {
			stream.end(data);
			await once(stream, 'close');
		}

		test('write resumes after the bytes that were written', async () => {
			fs.writeFileSync(path, '0123456789');
			const stream = fs.createWriteStream(path, { flags: 'r+', start: 2, fs: { open, write, close: fs.close } });
			await finish(stream, 'abcde');
			assert.equal(fs.readFileSync(path, 'utf8'), '01abcde789');
			assert.equal(stream.bytesWritten, 5);
		});

		test('writev writes every byte', async () => {
			const stream = fs.createWriteStream(path, { fs: { open, writev, close: fs.close } as any });
			stream.cork();
			stream.write('abc');
			stream.write('def');
			await finish(stream, 'g');
			assert.equal(fs.readFileSync(path, 'utf8'), 'abcdefg');
		});

		test('write retries after EAGAIN', async () => {
			fs.writeFileSync(path, '0123456789');
			let failed = false;
			const flaky = (...args: Parameters<typeof write>) => {
				if (failed) return write(...args);
				failed = true;
				args[5](Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' }), 0, args[1]);
			};
			const stream = fs.createWriteStream(path, { flags: 'r+', start: 2, fs: { open, write: flaky, close: fs.close } });
			await finish(stream, 'abcde');
			assert.equal(fs.readFileSync(path, 'utf8'), '01abcde789');
		});
	});
});
