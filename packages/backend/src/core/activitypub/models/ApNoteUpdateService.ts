/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DataSource, In, IsNull } from 'typeorm';
import * as Redis from 'ioredis';
import { DI } from '@/di-symbols.js';
import { MiDriveFile, MiNote, MiPoll, MiPollVote, MiRemoteNoteRevision } from '@/models/_.js';
import type { DriveFilesRepository, MiMeta, ModerationLogsRepository, NotesRepository, PollsRepository, RemoteNoteRevisionsRepository, UserProfilesRepository } from '@/models/_.js';
import type { IMentionedRemoteUsers } from '@/models/Note.js';
import type { IPoll } from '@/models/Poll.js';
import type { MiRemoteUser, MiUser } from '@/models/User.js';
import type Logger from '@/logger.js';
import { DB_MAX_IMAGE_COMMENT_LENGTH, DB_MAX_NOTE_TEXT_LENGTH } from '@/const.js';
import { bindThis } from '@/decorators.js';
import { acquireApObjectLock } from '@/misc/distributed-lock.js';
import { extractUrlsForKeyWordCheck } from '@/misc/extract-urls-for-keyword-check.js';
import { normalizeTag } from '@/misc/normalize-tag.js';
import { toArray, unique } from '@/misc/prelude/array.js';
import { StatusError } from '@/misc/status-error.js';
import { trackPromise } from '@/misc/promise-tracker.js';
import { truncate } from '@/misc/truncate.js';
import { HashtagService } from '@/core/HashtagService.js';
import { IdService } from '@/core/IdService.js';
import { NoteCreateService } from '@/core/NoteCreateService.js';
import { NotificationService } from '@/core/NotificationService.js';
import { QueueService } from '@/core/QueueService.js';
import { RoleService } from '@/core/RoleService.js';
import { SearchService } from '@/core/SearchService.js';
import { UtilityService } from '@/core/UtilityService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { getApEditedAt, getApType, isDocument } from '../type.js';
import { ApAudienceService } from '../ApAudienceService.js';
import { ApLoggerService } from '../ApLoggerService.js';
import { ApImageService } from './ApImageService.js';
import { ApMentionService } from './ApMentionService.js';
import { ApNoteService } from './ApNoteService.js';
import { ApQuestionService } from './ApQuestionService.js';
import { extractApHashtags } from './tag.js';
import type { Resolver } from '../ApResolverService.js';
import type { IPost } from '../type.js';

/**
 * このサーバーにない投稿の編集が届いたとき、投稿からこの時間以内なら新しい投稿として登録する。
 *
 * 目的は、届くはずだったのにまだ届いていない投稿を、編集の知らせで補うこと。
 * (配送の失敗や順番の入れ替わり、編集で初めてメンションされた場合など)
 *
 * 補いたいのは最近の取りこぼしだけなので、時間で区切る。区切らないと、古い投稿が編集されるたびに、
 * このサーバーになかった投稿が新着として増えてしまう。長さはMastodonに合わせている。
 *
 * このサーバーにある投稿の編集には、期限はない。
 */
const REGISTER_UNKNOWN_NOTE_WITHIN = 1000 * 60 * 60 * 24;

type FileState = {
	file: MiDriveFile;
	comment: string | null;
	isSensitive: boolean;
};

/**
 * 連合先での投稿の編集を、このサーバーにあるノートへ反映する。
 */
@Injectable()
export class ApNoteUpdateService {
	private logger: Logger;

	constructor(
		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.db)
		private db: DataSource,

		@Inject(DI.redis)
		private redisClient: Redis.Redis,

		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.pollsRepository)
		private pollsRepository: PollsRepository,

		@Inject(DI.driveFilesRepository)
		private driveFilesRepository: DriveFilesRepository,

		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		@Inject(DI.moderationLogsRepository)
		private moderationLogsRepository: ModerationLogsRepository,

		@Inject(DI.remoteNoteRevisionsRepository)
		private remoteNoteRevisionsRepository: RemoteNoteRevisionsRepository,

		private idService: IdService,
		private utilityService: UtilityService,
		private roleService: RoleService,
		private userEntityService: UserEntityService,
		private noteCreateService: NoteCreateService,
		private notificationService: NotificationService,
		private hashtagService: HashtagService,
		private searchService: SearchService,
		private queueService: QueueService,
		private apAudienceService: ApAudienceService,
		private apNoteService: ApNoteService,
		private apMentionService: ApMentionService,
		private apImageService: ApImageService,
		private apQuestionService: ApQuestionService,
		private apLoggerService: ApLoggerService,
	) {
		this.logger = this.apLoggerService.logger;
	}

	/**
	 * Update アクティビティで届いた投稿を処理する。
	 *
	 * @param object 投稿。actor の署名つきで届いたものであること
	 * @returns 処理結果 (ログ用)
	 */
	@bindThis
	public async updateNote(object: IPost, actor: MiRemoteUser, resolver: Resolver): Promise<string> {
		if (typeof object.id !== 'string') return 'skip: note.id is not a string';
		const uri = object.id;

		if (this.utilityService.isUriLocal(uri)) return 'skip: note is local';
		if (this.utilityService.extractDbHost(actor.uri) !== this.utilityService.extractDbHost(uri)) {
			return 'skip: host in actor.uri !== note.id';
		}

		const err = this.apNoteService.validateNote(object, uri, actor);
		if (err) return `skip: ${err.message}`;

		const editedAt = getApEditedAt(object);

		const unlock = await acquireApObjectLock(this.redisClient, uri);

		try {
			const note = await this.notesRepository.findOneBy({ uri });

			if (note == null) {
				return await this.registerUnknownNote(object, actor, resolver, editedAt);
			}

			if (note.userId !== actor.id) return 'skip: note is not owned by the actor';

			const isQuestion = getApType(object) === 'Question';

			// アンケートの票数の更新も Update で届く。編集されていなければ票数だけを更新する
			const isVotesUpdate = isQuestion && (editedAt == null || editedAt.getTime() === note.remoteEditedAt?.getTime());
			if (isVotesUpdate) {
				await this.apQuestionService.updateQuestion(object, actor, resolver).catch(err => this.logger.warn(`Failed to update votes: ${err}`));
				return 'ok: Question updated';
			}

			if (editedAt == null) return 'skip: note is not edited';
			if (note.remoteEditedAt != null && editedAt < note.remoteEditedAt) return 'skip: newer edit is already applied';

			return await this.applyEdit(note, object, actor, resolver, editedAt);
		} finally {
			unlock();
		}
	}

	@bindThis
	private async registerUnknownNote(object: IPost, actor: MiRemoteUser, resolver: Resolver, editedAt: Date | null): Promise<string> {
		if (editedAt == null) return 'skip: note is not registered';
		if (object.published != null && Date.now() - new Date(object.published).getTime() > REGISTER_UNKNOWN_NOTE_WITHIN) {
			return 'skip: note is not registered and too old';
		}
		// モデレーターが消した投稿は取りこぼしではないので、編集で復活させない
		if (await this.isDeletedByModerator(object, actor)) return 'skip: note has been deleted by a moderator';

		object.attributedTo ??= actor.uri;

		try {
			await this.apNoteService.createNote(object, actor, resolver);
			return 'ok: Note created';
		} catch (err) {
			if (err instanceof StatusError && !err.isRetryable) return `skip ${err.statusCode}`;
			throw err;
		}
	}

	@bindThis
	private async isDeletedByModerator(object: IPost, actor: MiRemoteUser): Promise<boolean> {
		return await this.moderationLogsRepository.createQueryBuilder('log')
			.where('log.type = :type', { type: 'deleteNote' })
			.andWhere('log.info->>\'noteUserId\' = :userId', { userId: actor.id })
			.andWhere('log.info->\'note\'->>\'uri\' = :uri', { uri: object.id })
			.getExists();
	}

	@bindThis
	private async applyEdit(note: MiNote, object: IPost, actor: MiRemoteUser, resolver: Resolver, editedAt: Date): Promise<string> {
		//#region 編集後の内容を組み立てる
		const cw = object.summary === '' ? null : object.summary ?? null;
		const oldPoll = note.hasPoll ? await this.pollsRepository.findOneBy({ noteId: note.id }) : null;

		let poll: IPoll | null = null;
		try {
			poll = await this.apQuestionService.extractPollFromQuestion(object, resolver);
		} catch {
			// アンケートのはずなのに読み取れないときは、消えたものとして扱わずに反映を見送る
			if (getApType(object) === 'Question') return 'skip: invalid Question';
		}

		let text = this.apNoteService.parseText(object)?.slice(0, DB_MAX_NOTE_TEXT_LENGTH).trim() || null;

		if (this.noteCreateService.checkProhibitedWordsContain({ cw, text, pollChoices: poll?.choices })) {
			return 'skip: edited note contains prohibited words';
		}

		const apMentionRawCount = new Set(this.apMentionService.extractApMentionObjects(object.tag).map(x => x.href)).size;
		const apMentions = await this.apMentionService.extractApMentions(object.tag, resolver);
		if (Math.max(apMentions.length, apMentionRawCount) > (await this.roleService.getUserPolicies(actor.id)).mentionLimit) {
			return 'skip: edited note contains too many mentions';
		}

		const oldFiles = await this.fetchFilesInOrder(note.fileIds);
		const files = await this.resolveFiles(note, object, actor);

		// 引用の本文が空になったとき、null にすると単なるリノートとして扱われてしまう
		if (note.renoteId != null && text == null && cw == null && files.length === 0 && poll == null) {
			text = '';
		}
		//#endregion

		//#region 見た目が変わらない編集は、編集として扱わない
		const isPollReset = (oldPoll == null) !== (poll == null) || (oldPoll != null && poll != null && (
			oldPoll.multiple !== poll.multiple || !isSameArray(oldPoll.choices, poll.choices)
		));
		const isPollExpirationChanged = (oldPoll?.expiresAt?.getTime() ?? null) !== (poll?.expiresAt?.getTime() ?? null);
		const changedFiles = files.filter(x => x.file.comment !== x.comment || x.file.isSensitive !== x.isSensitive);

		const isChanged = note.text !== text
			|| note.cw !== cw
			|| isPollReset
			|| isPollExpirationChanged
			|| !isSameArray(note.fileIds, files.map(x => x.file.id))
			|| changedFiles.length > 0;

		if (!isChanged) {
			if (poll != null) await this.pollsRepository.update({ noteId: note.id }, { votes: getVotes(poll) });
			return 'skip: nothing is changed';
		}
		//#endregion

		const newMentionedUsers = apMentions.filter(u => u.id !== actor.id && !note.mentions.includes(u.id));

		const isMediaSilenced = this.utilityService.isMediaSilencedHost(this.meta.mediaSilencedHosts, actor.host);
		const emojis = isMediaSilenced ? [] : await this.apNoteService.extractEmojis(object.tag ?? [], actor.host).catch(e => {
			this.logger.info(`extractEmojis: ${e}`);
			return [];
		});

		const tags = extractApHashtags(object.tag)
			.filter(tag => Array.from(tag).length <= 128)
			.slice(0, 32);

		const revision = new MiRemoteNoteRevision({
			id: this.idService.gen(),
			noteId: note.id,
			publishedAt: note.remoteEditedAt ?? this.idService.parse(note.id).date,
			text: note.text,
			cw: note.cw,
			emojis: note.emojis,
			files: oldFiles.map(file => ({ id: file.id, comment: file.comment, isSensitive: file.isSensitive })),
			poll: oldPoll && {
				choices: oldPoll.choices,
				multiple: oldPoll.multiple,
				expiresAt: oldPoll.expiresAt?.toISOString() ?? null,
			},
		});

		const edited = {
			text,
			cw,
			hasPoll: poll != null,
			fileIds: files.map(x => x.file.id),
			attachedFileTypes: files.map(x => x.file.type),
			tags: tags.map(tag => normalizeTag(tag)),
			emojis: emojis.map(emoji => emoji.name),
			visibility: this.shouldBeHome(note, { cw, text }) ? 'home' as const : note.visibility,
			// 一度見えていた人から見えなくならないよう、宛先は減らさない
			mentions: unique([...note.mentions, ...newMentionedUsers.map(u => u.id)]),
			mentionedRemoteUsers: await this.mergeMentionedRemoteUsers(note, newMentionedUsers),
			visibleUserIds: note.visibility === 'specified'
				? unique([...note.visibleUserIds, ...await this.extractVisibleUserIds(object, actor, resolver)])
				: note.visibleUserIds,
			remoteEditedAt: editedAt,
		} satisfies Partial<MiNote>;

		await this.db.transaction(async em => {
			await em.insert(MiRemoteNoteRevision, revision);

			for (const { file, comment, isSensitive } of changedFiles) {
				await em.update(MiDriveFile, { id: file.id }, { comment, isSensitive });
			}

			if (isPollReset) {
				await em.delete(MiPollVote, { noteId: note.id });
				await em.delete(MiPoll, { noteId: note.id });
			}

			if (poll != null) {
				await em.upsert(MiPoll, {
					noteId: note.id,
					choices: poll.choices,
					multiple: poll.multiple,
					expiresAt: poll.expiresAt,
					votes: getVotes(poll),
					noteVisibility: edited.visibility,
					userId: note.userId,
					userHost: note.userHost,
					channelId: note.channelId,
				}, ['noteId']);
			}

			await em.update(MiNote, { id: note.id }, edited);
		});

		const editedNote = new MiNote({ ...note, ...edited });

		if (poll?.expiresAt != null && isPollExpirationChanged && poll.expiresAt.getTime() > Date.now()) {
			this.queueService.scheduleEndedPollNotification(editedNote.id, poll.expiresAt);
		}

		trackPromise(this.postNoteEdited(note, editedNote, actor, tags, newMentionedUsers).catch(err => {
			this.logger.error(`Failed to process after editing the note ${note.id}: ${err}`);
		}));

		return 'ok: Note updated';
	}

	/** 編集で公開範囲は変わらないが、センシティブワードを含むようになった投稿は、新しい投稿と同じくホームに下げる */
	@bindThis
	private shouldBeHome(note: MiNote, content: { cw: string | null; text: string | null; }): boolean {
		if (note.visibility !== 'public' || this.meta.sensitiveWords.length === 0) return false;

		const target = content.cw ?? content.text ?? '';
		return this.utilityService.isKeyWordIncluded([target, ...extractUrlsForKeyWordCheck(target)].join('\n'), this.meta.sensitiveWords);
	}

	@bindThis
	private async extractVisibleUserIds(object: IPost, actor: MiRemoteUser, resolver: Resolver): Promise<MiUser['id'][]> {
		const { mentionedUsers } = await this.apAudienceService.parseAudience(actor, object.to, object.cc, resolver);
		return mentionedUsers.map(u => u.id);
	}

	@bindThis
	private async mergeMentionedRemoteUsers(note: MiNote, newMentionedUsers: MiUser[]): Promise<string> {
		const remoteUsers = newMentionedUsers.filter(u => this.userEntityService.isRemoteUser(u));
		if (remoteUsers.length === 0) return note.mentionedRemoteUsers;

		const profiles = await this.userProfilesRepository.findBy({ userId: In(remoteUsers.map(u => u.id)) });

		return JSON.stringify([
			...JSON.parse(note.mentionedRemoteUsers) as IMentionedRemoteUsers,
			...remoteUsers.map(u => ({
				uri: u.uri,
				url: profiles.find(p => p.userId === u.id)?.url ?? undefined,
				username: u.username,
				host: u.host,
			})),
		]);
	}

	//#region 添付ファイル
	@bindThis
	private async fetchFilesInOrder(fileIds: MiDriveFile['id'][]): Promise<MiDriveFile[]> {
		if (fileIds.length === 0) return [];
		const files = await this.driveFilesRepository.findBy({ id: In(fileIds) });
		return fileIds.map(id => files.find(file => file.id === id)).filter(x => x != null);
	}

	@bindThis
	private async resolveFiles(note: MiNote, object: IPost, actor: MiRemoteUser): Promise<FileState[]> {
		const attachments = toArray(object.attachment);
		if (attachments.length === 0) return [];

		// この投稿に付いたことのあるファイルは、取り直さずに使い回す
		const revisions = await this.remoteNoteRevisionsRepository.find({ where: { noteId: note.id }, select: { id: true, files: true } });
		const knownFiles = await this.fetchFilesInOrder(unique([
			...note.fileIds,
			...revisions.flatMap(revision => revision.files.map(file => file.id)),
		]));

		const states: FileState[] = [];

		for (const attach of attachments) {
			attach.sensitive ??= object.sensitive;

			const file = (isDocument(attach) ? knownFiles.find(x => x.uri != null && x.uri === attach.url) : null)
				?? await this.apImageService.resolveImage(actor, attach);
			if (file == null) continue;

			const isSensitive = !!attach.sensitive || (file.isSensitive && !(await this.canUnmarkSensitive(file, actor)));

			states.push({
				file,
				comment: truncate(attach.name ?? undefined, DB_MAX_IMAGE_COMMENT_LENGTH) || null,
				isSensitive,
			});
		}

		return states;
	}

	/** 投稿者ではなく、このサーバーの判断で付いたセンシティブの印は、編集で外させない */
	@bindThis
	private async canUnmarkSensitive(file: MiDriveFile, actor: MiRemoteUser): Promise<boolean> {
		if (this.utilityService.isMediaSilencedHost(this.meta.mediaSilencedHosts, actor.host)) return false;
		if (file.maybeSensitive && this.meta.setSensitiveFlagAutomatically) return false;
		if ((await this.roleService.getUserPolicies(actor.id)).alwaysMarkNsfw) return false;

		const isMarkedByModerator = await this.moderationLogsRepository.createQueryBuilder('log')
			.where('log.type = :type', { type: 'markSensitiveDriveFile' })
			.andWhere('log.info->>\'fileId\' = :fileId', { fileId: file.id })
			.getExists();

		return !isMarkedByModerator;
	}
	//#endregion

	@bindThis
	private async postNoteEdited(oldNote: MiNote, note: MiNote, actor: MiRemoteUser, tags: string[], newMentionedUsers: MiUser[]): Promise<void> {
		await this.searchService.unindexNote(oldNote);
		await this.searchService.indexNote(note);

		if (note.visibility === 'public' || note.visibility === 'home') {
			await this.hashtagService.updateHashtags(actor, tags.filter(tag => !oldNote.tags.includes(normalizeTag(tag))));
		}

		await this.noteCreateService.notifyMentions(actor, note, newMentionedUsers);

		// リノート・引用した人に知らせる
		const renotes = await this.notesRepository.find({
			where: { renoteId: note.id, userHost: IsNull() },
			select: { id: true, userId: true },
		});

		for (const userId of unique(renotes.map(renote => renote.userId))) {
			await this.notificationService.createRenotedNoteEditedNotification(userId, note.id, actor.id);
		}
	}
}

function isSameArray<T>(a: T[], b: T[]): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

function getVotes(poll: IPoll): number[] {
	return poll.choices.map((_, i) => {
		const count = poll.votes?.[i];
		return Number.isInteger(count) && count! >= 0 ? count! : 0;
	});
}
