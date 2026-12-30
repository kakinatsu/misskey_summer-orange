/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import type { IActor, IPost, IUpdate } from '@/core/activitypub/type.js';
import type { MiRemoteUser } from '@/models/User.js';
import type { NotesRepository, PollsRepository } from '@/models/_.js';
import type { MiNote } from '@/models/Note.js';
import { ApInboxService } from '@/core/activitypub/ApInboxService.js';
import { ApPersonService } from '@/core/activitypub/models/ApPersonService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { CoreModule } from '@/core/CoreModule.js';
import { FederatedInstanceService } from '@/core/FederatedInstanceService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { DI } from '@/di-symbols.js';
import { GlobalModule } from '@/GlobalModule.js';
import { secureRndstr } from '@/misc/secure-rndstr.js';
import { MockResolver } from '../misc/mock-resolver.js';

const HOST = 'https://mastodon.test';
const PUBLISHED = '2026-12-01T00:00:00Z';
const EDITED = '2026-12-01T01:00:00Z';
const EDITED_AGAIN = '2026-12-01T02:00:00Z';

type Post = IPost & { id: string };

describe('ApInboxService: 投稿の編集', () => {
	let app: TestingModule;
	let resolver: MockResolver;
	let inboxService: ApInboxService;
	let notesRepository: NotesRepository;
	let pollsRepository: PollsRepository;
	let author: MiRemoteUser;

	beforeAll(async () => {
		app = await Test.createTestingModule({ imports: [GlobalModule, CoreModule] }).compile();
		await app.init();
		app.enableShutdownHooks();

		inboxService = app.get(ApInboxService);
		notesRepository = app.get(DI.notesRepository);
		pollsRepository = app.get(DI.pollsRepository);
		resolver = new MockResolver(await app.resolve(LoggerService));

		vi.spyOn(app.get(FederatedInstanceService), 'fetch').mockImplementation(() => new Promise(() => { }));
		vi.spyOn(app.get(FederatedInstanceService), 'fetchOrRegister').mockImplementation(() => new Promise(() => { }));
	});

	afterAll(async () => {
		await app.close();
	});

	beforeEach(async () => {
		resolver.clear();
		author = await createRemoteUser();
	});

	async function createRemoteUser(): Promise<MiRemoteUser> {
		const username = secureRndstr(8);
		const id = `${HOST}/users/${username.toLowerCase()}`;
		const actor: IActor = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id,
			type: 'Person',
			preferredUsername: username,
			inbox: `${id}/inbox`,
			outbox: `${id}/outbox`,
			followers: `${id}/followers`,
		};
		resolver.register(id, actor);
		return await app.get(ApPersonService).createPerson(id, resolver);
	}

	const buildPost = (values: Partial<IPost> = {}): Post => ({
		id: `${author.uri}/statuses/${secureRndstr(8)}`,
		type: 'Note',
		attributedTo: author.uri,
		to: 'https://www.w3.org/ns/activitystreams#Public',
		published: PUBLISHED,
		content: '<p>before</p>',
		...values,
	});

	const question = (choices: string[], votes: number[]) => ({
		type: 'Question',
		endTime: '2100-01-01T00:00:00Z',
		oneOf: choices.map((name, i) => ({ type: 'Note', name, replies: { type: 'Collection', totalItems: votes[i] } })),
	}) as unknown as Partial<IPost>;

	/** 配送と同じく、毎回JSONから作り直したものを渡す */
	const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

	async function create(post: Post): Promise<MiNote> {
		await inboxService.performActivity(author, clone({ type: 'Create', id: `${post.id}/activity`, actor: author.uri, object: post } as never), resolver);
		return await notesRepository.findOneByOrFail({ uri: post.id });
	}

	const deliverUpdate = async (post: Post, actor = author) =>
		await inboxService.performActivity(actor, clone({ type: 'Update', id: `${post.id}#updates/1`, actor: actor.uri, object: post } as IUpdate), resolver);

	const refetch = (note: MiNote) => notesRepository.findOneByOrFail({ id: note.id });

	test('編集日時だけが記録され、ほかは何も変わらない', async () => {
		const post = buildPost();
		const note = await create(post);
		expect(note.remoteEditedAt).toBeNull();

		await deliverUpdate({ ...post, content: '<p>after</p>', summary: 'cw', to: `${author.uri}/followers`, updated: EDITED });

		expect(await refetch(note)).toEqual({ ...note, remoteEditedAt: new Date(EDITED) });
	});

	test('APIの応答に編集日時が入る。編集されていなければ入らない', async () => {
		const post = buildPost();
		const note = await create(post);
		const noteEntityService = app.get(NoteEntityService);
		expect((await noteEntityService.pack(note.id)).remoteEditedAt).toBeUndefined();

		await deliverUpdate({ ...post, updated: EDITED });
		expect((await noteEntityService.pack(note.id)).remoteEditedAt).toBe(new Date(EDITED).toISOString());
	});

	test('新しい編集で日時が進み、遅れて届いた古い編集では戻らない', async () => {
		const post = buildPost();
		const note = await create(post);

		await deliverUpdate({ ...post, updated: EDITED });
		await deliverUpdate({ ...post, updated: EDITED_AGAIN });
		expect((await refetch(note)).remoteEditedAt).toEqual(new Date(EDITED_AGAIN));

		await deliverUpdate({ ...post, updated: EDITED });
		expect((await refetch(note)).remoteEditedAt).toEqual(new Date(EDITED_AGAIN));
	});

	test.each([
		['updated がない', undefined],
		['updated が投稿日時と同じ', PUBLISHED],
		['updated が日時として読めない', 'invalid'],
	])('%s ときは編集とみなさない', async (_, updated) => {
		const post = buildPost();
		const note = await create(post);
		await deliverUpdate({ ...post, updated });
		expect((await refetch(note)).remoteEditedAt).toBeNull();
	});

	test('投稿者以外から届いた編集は無視する', async () => {
		const post = buildPost();
		const note = await create(post);
		await deliverUpdate({ ...post, updated: EDITED }, await createRemoteUser());
		expect((await refetch(note)).remoteEditedAt).toBeNull();
	});

	test('このサーバーにない投稿の編集は、登録せずに無視する', async () => {
		const post = buildPost({ updated: EDITED });
		await deliverUpdate(post);
		expect(await notesRepository.existsBy({ uri: post.id })).toBe(false);
	});

	describe('アンケート', () => {
		test('票数だけの更新では印が付かず、票数は反映される', async () => {
			const post = buildPost(question(['a', 'b'], [0, 0]));
			const note = await create(post);
			await deliverUpdate({ ...post, ...question(['a', 'b'], [3, 1]) });

			expect((await refetch(note)).remoteEditedAt).toBeNull();
			expect((await pollsRepository.findOneByOrFail({ noteId: note.id })).votes).toEqual([3, 1]);
		});

		test('選択肢が変わる編集でも印が付き、手元のアンケートは変わらない', async () => {
			const post = buildPost(question(['a', 'b'], [3, 1]));
			const note = await create(post);
			const poll = await pollsRepository.findOneByOrFail({ noteId: note.id });
			await deliverUpdate({ ...post, ...question(['a', 'c'], [0, 0]), updated: EDITED });

			expect((await refetch(note)).remoteEditedAt).toEqual(new Date(EDITED));
			expect(await pollsRepository.findOneByOrFail({ noteId: note.id })).toEqual(poll);
		});
	});
});
