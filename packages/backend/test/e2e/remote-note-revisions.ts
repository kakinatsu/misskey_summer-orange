/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { beforeAll, describe, test } from 'vitest';
import { api, initTestDb, signup, uploadFile } from '../utils.js';
import type { Repository } from 'typeorm';
import type * as misskey from 'misskey-js';
import { genAidx } from '@/misc/id/aidx.js';
import { MiFollowing, MiNote, MiRemoteNoteRevision, MiUser } from '@/models/_.js';

describe('notes/remote-revisions', () => {
	let notes: Repository<MiNote>;
	let revisions: Repository<MiRemoteNoteRevision>;
	let users: Repository<MiUser>;

	let author: misskey.entities.SignupResponse;
	let follower: misskey.entities.SignupResponse;
	let stranger: misskey.entities.SignupResponse;

	const createdAt = new Date('2026-12-01T00:00:00.000Z');
	const editedAt = new Date('2026-12-01T01:00:00.000Z');

	async function createEditedNote(values: Partial<MiNote> = {}, revision: Partial<MiRemoteNoteRevision> = {}): Promise<string> {
		const id = genAidx(Date.now());
		await notes.insert({ id, userId: author.id, userHost: 'example.com', text: 'after', visibility: 'public', remoteEditedAt: editedAt, ...values } as never);
		await revisions.insert({ id: genAidx(Date.now()), noteId: id, publishedAt: createdAt, text: 'before', cw: null, ...revision } as never);
		return id;
	}

	beforeAll(async () => {
		const connection = await initTestDb(true);
		notes = connection.getRepository(MiNote);
		revisions = connection.getRepository(MiRemoteNoteRevision);
		users = connection.getRepository(MiUser);

		author = await signup({ username: 'author', host: 'example.com' });
		follower = await signup({ username: 'follower' });
		stranger = await signup({ username: 'stranger' });
		await connection.getRepository(MiFollowing).insert({ id: genAidx(Date.now()), followerId: follower.id, followeeId: author.id, followeeHost: 'example.com' });
	}, 1000 * 60 * 2);

	test('前の文を新しい順に返し、投稿には編集日時が付く', async () => {
		const noteId = await createEditedNote();
		await revisions.insert({ id: genAidx(Date.now() + 1000), noteId, publishedAt: new Date('2026-12-01T00:30:00.000Z'), text: 'second', cw: 'cw' });

		const res = await api('notes/remote-revisions', { noteId }, stranger);
		assert.strictEqual(res.status, 200);
		assert.deepStrictEqual(res.body.map(x => [x.text, x.cw, x.publishedAt]), [
			['second', 'cw', '2026-12-01T00:30:00.000Z'],
			['before', null, '2026-12-01T00:00:00.000Z'],
		]);

		const note = await api('notes/show', { noteId }, stranger);
		assert.strictEqual(note.body.editedAt, editedAt.toISOString());
	});

	test('添付ファイルの説明文とセンシティブの印は、その版のときの値で返す', async () => {
		const file = (await uploadFile(author)).body!;
		const noteId = await createEditedNote({ fileIds: [file.id] }, { files: [{ id: file.id, comment: 'old alt', isSensitive: true }] });

		const res = await api('notes/remote-revisions', { noteId }, stranger);
		assert.strictEqual(res.body[0].files[0].id, file.id);
		assert.strictEqual(res.body[0].files[0].comment, 'old alt');
		assert.strictEqual(res.body[0].files[0].isSensitive, true);
	});

	test('後からセンシティブになった画像は、前の版でもセンシティブとして返す', async () => {
		const file = (await uploadFile(author)).body!;
		await api('drive/files/update', { fileId: file.id, isSensitive: true }, author);
		const noteId = await createEditedNote({ fileIds: [file.id] }, { files: [{ id: file.id, comment: null, isSensitive: false }] });

		const res = await api('notes/remote-revisions', { noteId }, stranger);
		assert.strictEqual(res.body[0].files[0].isSensitive, true);
	});

	test('フォロワー限定の投稿は、フォロワーだけが前の文を読める', async () => {
		const noteId = await createEditedNote({ visibility: 'followers' });

		assert.strictEqual((await api('notes/remote-revisions', { noteId }, follower)).body[0].text, 'before');

		const res = await api('notes/remote-revisions', { noteId }, stranger);
		assert.strictEqual(res.status, 400);
		assert.strictEqual((res.body as any).error.code, 'NO_SUCH_NOTE');
		assert.strictEqual((await api('notes/show', { noteId }, stranger)).body.editedAt, undefined);

		assert.strictEqual((await api('notes/remote-revisions', { noteId })).status, 400);
	});

	test('指名の投稿は、宛先の人だけが前の文を読める', async () => {
		const noteId = await createEditedNote({ visibility: 'specified', visibleUserIds: [stranger.id] });

		assert.strictEqual((await api('notes/remote-revisions', { noteId }, stranger)).status, 200);
		assert.strictEqual((await api('notes/remote-revisions', { noteId }, follower)).status, 400);
		assert.strictEqual((await api('notes/remote-revisions', { noteId })).status, 400);
	});

	test('ログインしていない人には、サーバーと投稿者の設定に従って見せる', async () => {
		const noteId = await createEditedNote();
		const code = async () => ((await api('notes/remote-revisions', { noteId })).body as any).error?.code;

		// 初期設定では、連合先の投稿はログインしていない人に見せない
		assert.strictEqual(await code(), 'CONTENT_RESTRICTED_BY_SERVER');

		await users.update({ id: author.id }, { requireSigninToViewContents: true });
		assert.strictEqual(await code(), 'CONTENT_RESTRICTED_BY_USER');
	});
});
