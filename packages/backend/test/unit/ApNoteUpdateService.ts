/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import type { IActor, IPost, IUpdate } from '@/core/activitypub/type.js';
import type { MiRemoteUser, MiUser } from '@/models/User.js';
import type { DriveFilesRepository, NotesRepository, PollsRepository, PollVotesRepository, RemoteNoteRevisionsRepository, UserProfilesRepository, UsersRepository } from '@/models/_.js';
import { MiMeta, MiNote } from '@/models/_.js';
import { ApInboxService } from '@/core/activitypub/ApInboxService.js';
import { ApPersonService } from '@/core/activitypub/models/ApPersonService.js';
import { CoreModule } from '@/core/CoreModule.js';
import { DownloadService } from '@/core/DownloadService.js';
import { FederatedInstanceService } from '@/core/FederatedInstanceService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { ModerationLogService } from '@/core/ModerationLogService.js';
import { NoteDeleteService } from '@/core/NoteDeleteService.js';
import { NotificationService } from '@/core/NotificationService.js';
import { QueueService } from '@/core/QueueService.js';
import { DI } from '@/di-symbols.js';
import { GlobalModule } from '@/GlobalModule.js';
import { genAidx } from '@/misc/id/aidx.js';
import { isQuote, isRenote } from '@/misc/is-renote.js';
import { secureRndstr } from '@/misc/secure-rndstr.js';
import { MockResolver } from '../misc/mock-resolver.js';

const _dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
const HOST = 'https://mastodon.test';

const HOUR = 1000 * 60 * 60;
const base = Date.now() - HOUR;
/** 投稿からの経過分を渡すと、その日時を返す */
const at = (minutes: number) => new Date(Math.floor(base / 1000) * 1000 + (minutes * 60 * 1000)).toISOString();

describe('ApNoteUpdateService', () => {
	let app: TestingModule;
	let resolver: MockResolver;
	let inboxService: ApInboxService;
	let notificationService: NotificationService;
	let queueService: QueueService;
	let notesRepository: NotesRepository;
	let pollsRepository: PollsRepository;
	let pollVotesRepository: PollVotesRepository;
	let revisionsRepository: RemoteNoteRevisionsRepository;
	let driveFilesRepository: DriveFilesRepository;
	let usersRepository: UsersRepository;
	let userProfilesRepository: UserProfilesRepository;

	let author: MiRemoteUser;
	const downloadUrl = vi.fn(async (url: string, path: string) => {
		fs.copyFileSync(`${_dirname}/../resources/${url.endsWith('.jpg') ? '192.jpg' : '192.png'}`, path);
		return { filename: 'dummy.tmp' };
	});

	const metaInitial = {
		cacheRemoteFiles: true,
		cacheRemoteSensitiveFiles: true,
		enableFanoutTimeline: false,
		blockedHosts: [] as string[],
		silencedHosts: [] as string[],
		mediaSilencedHosts: [] as string[],
		sensitiveWords: [] as string[],
		prohibitedWords: [] as string[],
		hiddenTags: [] as string[],
		federation: 'all',
		federationHosts: [] as string[],
		policies: {},
	} as unknown as MiMeta;
	const meta = { ...metaInitial };

	beforeAll(async () => {
		app = await Test.createTestingModule({ imports: [GlobalModule, CoreModule] })
			.overrideProvider(DownloadService).useValue({ downloadUrl })
			.overrideProvider(DI.meta).useFactory({ factory: () => meta })
			.compile();
		await app.init();
		app.enableShutdownHooks();

		inboxService = app.get(ApInboxService);
		notificationService = app.get(NotificationService);
		queueService = app.get(QueueService);
		notesRepository = app.get(DI.notesRepository);
		pollsRepository = app.get(DI.pollsRepository);
		pollVotesRepository = app.get(DI.pollVotesRepository);
		revisionsRepository = app.get(DI.remoteNoteRevisionsRepository);
		driveFilesRepository = app.get(DI.driveFilesRepository);
		usersRepository = app.get(DI.usersRepository);
		userProfilesRepository = app.get(DI.userProfilesRepository);
		resolver = new MockResolver(await app.resolve(LoggerService));

		vi.spyOn(app.get(FederatedInstanceService), 'fetch').mockImplementation(() => new Promise(() => { }));
		vi.spyOn(app.get(FederatedInstanceService), 'fetchOrRegister').mockImplementation(() => new Promise(() => { }));
	});

	afterAll(async () => {
		await app.close();
	});

	beforeEach(async () => {
		resolver.clear();
		Object.assign(meta, metaInitial);
		downloadUrl.mockClear();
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

	async function createLocalUser(): Promise<MiUser> {
		const username = secureRndstr(8);
		const user = await usersRepository.insertOne({ id: genAidx(Date.now()), username, usernameLower: username.toLowerCase(), host: null });
		await userProfilesRepository.insert({ userId: user.id });
		return user;
	}

	function buildPost(values: Partial<IPost> = {}): IPost & { id: string } {
		return {
			id: `${author.uri}/statuses/${secureRndstr(8)}`,
			type: 'Note',
			attributedTo: author.uri,
			to: PUBLIC,
			published: at(0),
			content: '<p>before</p>',
			...values,
		};
	}

	/** 配送と同じく、毎回JSONから作り直したものを渡す */
	const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

	const create = async (post: IPost & { id: string }) => {
		await inboxService.performActivity(author, clone({ type: 'Create', id: `${post.id}/activity`, actor: author.uri, object: post } as never), resolver);
		return await notesRepository.findOneByOrFail({ uri: post.id });
	};
	const deliverUpdate = async (post: IPost, actor = author) =>
		await inboxService.performActivity(actor, clone({ type: 'Update', id: `${post.id}#updates/1`, actor: actor.uri, object: post } as IUpdate), resolver);
	const refetch = (note: MiNote) => notesRepository.findOneByOrFail({ id: note.id });
	const revisionsOf = (note: MiNote) => revisionsRepository.find({ where: { noteId: note.id }, order: { id: 'ASC' } });
	const renote = async (user: MiUser, note: MiNote, text: string | null = null) => await notesRepository.insertOne({
		id: genAidx(Date.now()), userId: user.id, userHost: user.host, renoteId: note.id, renoteUserId: note.userId, renoteUserHost: note.userHost, text, visibility: 'public',
	});
	const notificationsOf = (user: MiUser, type: string) => notificationService.getNotifications(user.id, { includeTypes: [type], limit: 100 });
	/** 通知は反映の後に非同期で作られるので、届くまで待つ */
	const waitNotification = async (user: MiUser, type: string, noteId: string) =>
		await vi.waitFor(async () => {
			const found = (await notificationsOf(user, type)).filter(x => 'noteId' in x && x.noteId === noteId);
			expect(found.length).toBeGreaterThan(0);
			return found;
		});

	const image = (name: string, values: object = {}) => ({ type: 'Document', mediaType: 'image/png', url: `${HOST}/media/${name}`, ...values });
	const question = (choices: string[], values: object = {}, votes: number[] = []) => ({
		type: 'Question',
		endTime: new Date(Date.now() + (24 * HOUR)).toISOString(),
		oneOf: choices.map((name, i) => ({ type: 'Note', name, replies: { type: 'Collection', totalItems: votes[i] ?? 0 } })),
		...values,
	}) as unknown as Partial<IPost>;

	describe('本文と注意書き', () => {
		test('編集が反映され、前の文が残る', async () => {
			const post = buildPost({ summary: 'old cw' });
			const note = await create(post);
			expect(note.remoteEditedAt).toBeNull();

			await deliverUpdate({
				...post,
				content: '<p>after <a href="https://mastodon.test/tags/new">#new</a></p>',
				summary: 'new cw',
				tag: [{ type: 'Hashtag', name: '#New', href: `${HOST}/tags/new` }] as never,
				updated: at(5),
			});

			const edited = await refetch(note);
			expect(edited.text).toBe('after #new');
			expect(edited.cw).toBe('new cw');
			expect(edited.tags).toEqual(['new']);
			expect(edited.remoteEditedAt?.toISOString()).toBe(at(5));

			const revisions = await revisionsOf(note);
			expect(revisions).toHaveLength(1);
			expect(revisions[0]).toMatchObject({ text: 'before', cw: 'old cw', files: [], poll: null });
			expect(revisions[0].publishedAt.toISOString()).toBe(at(0));
		});

		test('2回目の編集では、1回目の編集の文と日時が残る', async () => {
			const post = buildPost();
			const note = await create(post);
			await deliverUpdate({ ...post, content: 'second', updated: at(1) });
			await deliverUpdate({ ...post, content: 'third', updated: at(2) });

			expect((await revisionsOf(note)).map(x => [x.text, x.publishedAt.toISOString()])).toEqual([['before', at(0)], ['second', at(1)]]);
			expect((await refetch(note)).text).toBe('third');
		});

		test('先に反映した編集より古い編集は無視する', async () => {
			const post = buildPost();
			const note = await create(post);
			await deliverUpdate({ ...post, content: 'newer', updated: at(5) });
			await deliverUpdate({ ...post, content: 'older', updated: at(3) });

			expect((await refetch(note)).text).toBe('newer');
			expect(await revisionsOf(note)).toHaveLength(1);
		});

		test('見た目が変わらない編集では、編集済みにしない', async () => {
			const post = buildPost();
			const note = await create(post);
			await deliverUpdate({ ...post, updated: at(5) });

			expect((await refetch(note)).remoteEditedAt).toBeNull();
			expect(await revisionsOf(note)).toHaveLength(0);
		});

		test('updated のない Update は無視する', async () => {
			const post = buildPost();
			const note = await create(post);
			await deliverUpdate({ ...post, content: 'after' });

			expect((await refetch(note)).text).toBe('before');
		});

		test('禁止ワードを含む編集は反映しない', async () => {
			const post = buildPost();
			const note = await create(post);
			meta.prohibitedWords = ['forbidden'];
			await deliverUpdate({ ...post, content: 'forbidden', updated: at(5) });

			const after = await refetch(note);
			expect(after.text).toBe('before');
			expect(after.remoteEditedAt).toBeNull();
		});

		test('センシティブワードを含むようになった公開投稿は、ホームに下げる', async () => {
			const post = buildPost();
			const note = await create(post);
			meta.sensitiveWords = ['spicy'];
			await deliverUpdate({ ...post, content: 'spicy', updated: at(5) });

			expect(await refetch(note)).toMatchObject({ text: 'spicy', visibility: 'home' });
		});

		test('引用の本文が空になっても、単なるリノートにはならない', async () => {
			const target = await create(buildPost());
			const post = buildPost({ quoteUrl: target.uri! });
			const note = await create(post);
			expect(note.renoteId).toBe(target.id);

			await deliverUpdate({ ...post, content: '', updated: at(5) });

			const edited = await refetch(note);
			expect(edited.renoteId).toBe(target.id);
			expect(isRenote(edited) && isQuote(edited)).toBe(true);
		});
	});

	describe('届き方', () => {
		test('ほかの人の投稿は編集できない', async () => {
			const post = buildPost();
			const note = await create(post);
			const attacker = await createRemoteUser();
			await deliverUpdate({ ...post, content: 'hacked', updated: at(5) }, attacker);
			await deliverUpdate({ ...post, attributedTo: attacker.uri, content: 'hacked', updated: at(5) }, attacker);

			expect((await refetch(note)).text).toBe('before');
		});

		test('投稿より先に編集が届いたら編集後の内容で登録し、後から届いた投稿では戻さない', async () => {
			const post = buildPost();
			await deliverUpdate({ ...post, content: 'after', updated: at(5) });

			const note = await create(post);
			expect(note.text).toBe('after');
			expect(note.remoteEditedAt?.toISOString()).toBe(at(5));
			expect(await revisionsOf(note)).toHaveLength(0);
		});

		test('1日より前の未知の投稿の編集では、登録しない', async () => {
			const post = buildPost({ published: at(-60 * 25), updated: at(5) });
			await deliverUpdate(post);
			expect(await notesRepository.findOneBy({ uri: post.id })).toBeNull();
		});

		test('投稿から1日を過ぎていても、このサーバーにある投稿の編集は反映する', async () => {
			const post = buildPost({ published: at(-60 * 24 * 365) });
			const note = await create(post);
			await deliverUpdate({ ...post, content: 'after', updated: at(5) });
			expect((await refetch(note)).text).toBe('after');
		});

		test('モデレーターが消した投稿は、1日以内に編集が届いても登録しない', async () => {
			const post = buildPost();
			const note = await create(post);
			const log = vi.spyOn(app.get(ModerationLogService), 'log');
			await app.get(NoteDeleteService).delete(author, note, false, await createLocalUser());
			await Promise.all(log.mock.results.map(x => x.value));
			log.mockRestore();

			await deliverUpdate({ ...post, content: 'after', updated: at(5) });
			expect(await notesRepository.findOneBy({ uri: post.id })).toBeNull();

			// 同じ人の別の投稿には影響しない
			const other = buildPost({ content: 'after', updated: at(5) });
			await deliverUpdate(other);
			expect(await notesRepository.findOneBy({ uri: other.id })).not.toBeNull();
		});

		test('届く前に編集されていた投稿は、編集済みになる', async () => {
			const edited = await create(buildPost({ updated: at(5) }));
			expect(edited.remoteEditedAt?.toISOString()).toBe(at(5));

			const notEdited = await create(buildPost({ updated: at(0) }));
			expect(notEdited.remoteEditedAt).toBeNull();
		});

		test('投稿が削除されたら、前の文も消える', async () => {
			const post = buildPost();
			const note = await create(post);
			await deliverUpdate({ ...post, content: 'after', updated: at(5) });
			expect(await revisionsOf(note)).toHaveLength(1);

			await notesRepository.delete({ id: note.id });
			expect(await revisionsOf(note)).toHaveLength(0);
		});
	});

	describe('添付ファイル', () => {
		test('ALTだけの編集は、画像を取り直さずに反映する', async () => {
			const post = buildPost({ attachment: [image('a.png', { name: 'old alt' })] as never });
			const note = await create(post);
			expect(downloadUrl).toHaveBeenCalledTimes(1);

			await deliverUpdate({ ...post, attachment: [image('a.png', { name: 'new alt' })] as never, updated: at(5) });

			expect(downloadUrl).toHaveBeenCalledTimes(1);
			const edited = await refetch(note);
			expect(edited.fileIds).toEqual(note.fileIds);
			expect(edited.remoteEditedAt).not.toBeNull();
			expect((await driveFilesRepository.findOneByOrFail({ id: note.fileIds[0] })).comment).toBe('new alt');
			expect((await revisionsOf(note))[0].files).toEqual([{ id: note.fileIds[0], comment: 'old alt', isSensitive: false }]);
		});

		test('追加・並べ替え・削除を反映し、外した画像を戻しても取り直さない', async () => {
			const a = image('a.png');
			const b = image('b.jpg');
			const post = buildPost({ attachment: [a] as never });
			const note = await create(post);

			await deliverUpdate({ ...post, attachment: [b, a] as never, updated: at(1) });
			const added = await refetch(note);
			expect(added.fileIds).toHaveLength(2);
			expect(added.fileIds[1]).toBe(note.fileIds[0]);
			expect(added.attachedFileTypes).toEqual(['image/jpeg', 'image/png']);

			await deliverUpdate({ ...post, attachment: [] as never, updated: at(2) });
			expect((await refetch(note)).fileIds).toEqual([]);

			await deliverUpdate({ ...post, attachment: [a, b] as never, updated: at(3) });
			expect((await refetch(note)).fileIds).toEqual(added.fileIds.toReversed());
			expect(downloadUrl).toHaveBeenCalledTimes(2);
		});

		test('センシティブの印は付け外しできるが、モデレーターが付けた印は外せない', async () => {
			const post = buildPost({ attachment: [image('a.png')] as never });
			const note = await create(post);
			const isSensitive = async () => (await driveFilesRepository.findOneByOrFail({ id: note.fileIds[0] })).isSensitive;

			await deliverUpdate({ ...post, sensitive: true, updated: at(1) });
			expect(await isSensitive()).toBe(true);
			await deliverUpdate({ ...post, sensitive: false, updated: at(2) });
			expect(await isSensitive()).toBe(false);

			await driveFilesRepository.update({ id: note.fileIds[0] }, { isSensitive: true });
			await app.get(ModerationLogService).log(await createLocalUser(), 'markSensitiveDriveFile', {
				fileId: note.fileIds[0], fileUserId: author.id, fileUserUsername: author.username, fileUserHost: author.host,
			});
			await deliverUpdate({ ...post, content: 'after', sensitive: false, updated: at(3) });
			expect(await isSensitive()).toBe(true);
			expect((await refetch(note)).text).toBe('after');
		});
	});

	describe('アンケート', () => {
		const vote = (user: MiUser, note: MiNote) => pollVotesRepository.insert({ id: genAidx(Date.now()), noteId: note.id, userId: user.id, choice: 0 });

		test('票数だけの更新は、編集として扱わない', async () => {
			const post = buildPost(question(['a', 'b']));
			const note = await create(post);
			await deliverUpdate({ ...post, ...question(['a', 'b'], { endTime: (post as any).endTime }, [3, 4]) });

			expect((await pollsRepository.findOneByOrFail({ noteId: note.id })).votes).toEqual([3, 4]);
			expect((await refetch(note)).remoteEditedAt).toBeNull();
		});

		test('編集の後に届いた票数の更新も、編集として扱わない', async () => {
			const post = buildPost(question(['a', 'b']));
			const note = await create(post);
			const edited = { ...post, content: 'after', updated: at(5) };
			await deliverUpdate(edited);
			await deliverUpdate({ ...edited, ...question(['a', 'b'], { endTime: (post as any).endTime }, [1, 2]) });

			expect((await pollsRepository.findOneByOrFail({ noteId: note.id })).votes).toEqual([1, 2]);
			expect(await revisionsOf(note)).toHaveLength(1);
		});

		test('選択肢が変わったら投票は消え、本文だけの編集なら残る', async () => {
			const user = await createLocalUser();
			const post = buildPost(question(['a', 'b']));
			const note = await create(post);
			await vote(user, note);

			await deliverUpdate({ ...post, content: 'after', updated: at(1) });
			expect(await pollVotesRepository.countBy({ noteId: note.id })).toBe(1);

			await deliverUpdate({ ...post, ...question(['a', 'c'], { endTime: (post as any).endTime }), content: 'after', updated: at(2) });
			expect(await pollVotesRepository.countBy({ noteId: note.id })).toBe(0);
			expect((await pollsRepository.findOneByOrFail({ noteId: note.id })).choices).toEqual(['a', 'c']);
			expect((await revisionsOf(note))[1].poll).toMatchObject({ choices: ['a', 'b'], multiple: false });
		});

		test('終了日時の変更を反映し、終了の通知を予約し直す', async () => {
			const schedule = vi.spyOn(queueService, 'scheduleEndedPollNotification');
			const post = buildPost(question(['a', 'b']));
			const note = await create(post);
			schedule.mockClear();

			const endTime = new Date(Date.now() + (48 * HOUR));
			await deliverUpdate({ ...post, ...question(['a', 'b'], { endTime: endTime.toISOString() }), updated: at(1) });

			expect((await pollsRepository.findOneByOrFail({ noteId: note.id })).expiresAt).toEqual(endTime);
			expect(schedule.mock.calls).toEqual([[note.id, endTime]]);
			schedule.mockRestore();
		});

		test('アンケートの追加と削除を反映する', async () => {
			const post = buildPost();
			const note = await create(post);

			await deliverUpdate({ ...post, ...question(['a', 'b']), updated: at(1) } as IPost);
			expect((await refetch(note)).hasPoll).toBe(true);
			expect(await pollsRepository.countBy({ noteId: note.id })).toBe(1);

			await deliverUpdate({ ...post, updated: at(2) });
			expect((await refetch(note)).hasPoll).toBe(false);
			expect(await pollsRepository.countBy({ noteId: note.id })).toBe(0);
		});

		test('読み取れないアンケートは、反映を見送る', async () => {
			const post = buildPost(question(['a', 'b']));
			const note = await create(post);
			await deliverUpdate({ ...post, oneOf: undefined, content: 'after', updated: at(1) } as IPost);

			expect(await refetch(note)).toMatchObject({ text: 'before', hasPoll: true });
		});
	});

	describe('宛先と通知', () => {
		const mention = (user: MiUser) => ({ type: 'Mention', href: `${app.get<{ url: string }>(DI.config).url}/users/${user.id}`, name: `@${user.username}` });

		test('宛先から外れた人も見られるままで、増えた人にだけメンションの通知が届く', async () => {
			const [alice, bob] = [await createLocalUser(), await createLocalUser()];
			const post = buildPost({ to: [mention(alice).href], tag: [mention(alice)] as never });
			const note = await create(post);
			expect(note.visibility).toBe('specified');
			await waitNotification(alice, 'mention', note.id);

			await deliverUpdate({ ...post, content: 'after', to: [mention(bob).href], tag: [mention(bob)] as never, updated: at(5) });

			const edited = await refetch(note);
			expect(edited.visibility).toBe('specified');
			expect(edited.visibleUserIds).toEqual([alice.id, bob.id]);
			expect(edited.mentions).toEqual([alice.id, bob.id]);
			await waitNotification(bob, 'mention', note.id);
			expect(await notificationsOf(alice, 'mention')).toHaveLength(1);
		});

		test('編集で公開範囲は変わらない', async () => {
			const post = buildPost({ to: author.followersUri! });
			const note = await create(post);
			await deliverUpdate({ ...post, to: PUBLIC, content: 'after', updated: at(5) });

			expect(await refetch(note)).toMatchObject({ text: 'after', visibility: 'followers' });
		});

		test('リノートと引用をした人にだけ、1人1件ずつ通知する', async () => {
			const [renoter, quoter, bystander] = [await createLocalUser(), await createLocalUser(), await createLocalUser()];
			const post = buildPost();
			const note = await create(post);
			await renote(renoter, note);
			await renote(renoter, note, 'quote too');
			await renote(quoter, note, 'quote');
			await notesRepository.insertOne({ id: genAidx(Date.now()), userId: bystander.id, replyId: note.id, replyUserId: author.id, text: 'reply', visibility: 'public' });

			await deliverUpdate({ ...post, content: 'after', updated: at(5) });

			expect(await waitNotification(quoter, 'renotedNoteEdited', note.id)).toMatchObject([{ notifierId: author.id }]);
			expect(await waitNotification(renoter, 'renotedNoteEdited', note.id)).toHaveLength(1);
			expect(await notificationsOf(bystander, 'renotedNoteEdited')).toHaveLength(0);
		});

		test('何度編集されても、投稿ごとに最新の1件だけが残る', async () => {
			const user = await createLocalUser();
			const [post, otherPost] = [buildPost(), buildPost()];
			const [note, otherNote] = [await create(post), await create(otherPost)];
			await renote(user, note);
			await renote(user, otherNote);

			await deliverUpdate({ ...otherPost, content: 'after', updated: at(1) });
			await waitNotification(user, 'renotedNoteEdited', otherNote.id);
			await deliverUpdate({ ...post, content: 'second', updated: at(1) });
			const [first] = await waitNotification(user, 'renotedNoteEdited', note.id);
			await deliverUpdate({ ...post, content: 'third', updated: at(2) });

			await vi.waitFor(async () => {
				const ids = (await notificationsOf(user, 'renotedNoteEdited')).map(x => x.id);
				expect(ids).toHaveLength(2);
				expect(ids).not.toContain(first.id);
			});
		});

		test('反映しなかった編集では通知しない', async () => {
			const user = await createLocalUser();
			const post = buildPost();
			const note = await create(post);
			await renote(user, note);
			const notify = vi.spyOn(notificationService, 'createRenotedNoteEditedNotification');

			await deliverUpdate({ ...post, updated: at(5) });
			meta.prohibitedWords = ['forbidden'];
			await deliverUpdate({ ...post, content: 'forbidden', updated: at(6) });
			await new Promise(resolve => setTimeout(resolve, 200));

			expect(notify).not.toHaveBeenCalled();
			notify.mockRestore();
		});
	});
});
