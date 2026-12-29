/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { CustomEmojiService } from '@/core/CustomEmojiService.js';
import { QueryService } from '@/core/QueryService.js';
import { DriveFileEntityService } from '@/core/entities/DriveFileEntityService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { GetterService } from '@/server/api/GetterService.js';
import { DI } from '@/di-symbols.js';
import { MiMeta } from '@/models/Meta.js';
import type { RemoteNoteRevisionsRepository } from '@/models/_.js';
import { ApiError } from '../../error.js';

export const meta = {
	tags: ['notes'],

	description: 'Returns the previous versions of a note edited on the remote server. The current version is not included.',

	requireCredential: false,

	res: {
		type: 'array',
		optional: false, nullable: false,
		items: {
			type: 'object',
			optional: false, nullable: false,
			properties: {
				id: {
					type: 'string',
					optional: false, nullable: false,
					format: 'id',
				},
				publishedAt: {
					type: 'string',
					optional: false, nullable: false,
					format: 'date-time',
				},
				text: {
					type: 'string',
					optional: false, nullable: true,
				},
				cw: {
					type: 'string',
					optional: false, nullable: true,
				},
				emojis: {
					type: 'object',
					optional: false, nullable: false,
					additionalProperties: {
						type: 'string',
					},
				},
				files: {
					type: 'array',
					optional: false, nullable: false,
					items: {
						type: 'object',
						optional: false, nullable: false,
						ref: 'DriveFile',
					},
				},
				poll: {
					type: 'object',
					optional: false, nullable: true,
					properties: {
						choices: {
							type: 'array',
							optional: false, nullable: false,
							items: {
								type: 'string',
								optional: false, nullable: false,
							},
						},
						multiple: {
							type: 'boolean',
							optional: false, nullable: false,
						},
						expiresAt: {
							type: 'string',
							optional: false, nullable: true,
							format: 'date-time',
						},
					},
				},
			},
		},
	},

	errors: {
		noSuchNote: {
			message: 'No such note.',
			code: 'NO_SUCH_NOTE',
			id: 'a6784201-e2eb-4b33-b690-8a6ceb039ac2',
		},

		contentRestrictedByUser: {
			message: 'Content restricted by user. Please sign in to view.',
			code: 'CONTENT_RESTRICTED_BY_USER',
			id: '2bb494e8-b3c5-415e-8424-b2561a2ed9f9',
		},

		contentRestrictedByServer: {
			message: 'Content restricted by server settings. Please sign in to view.',
			code: 'CONTENT_RESTRICTED_BY_SERVER',
			id: '5cc29a9a-4a25-4fbe-8099-81744224904f',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		noteId: { type: 'string', format: 'misskey:id' },
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
		sinceId: { type: 'string', format: 'misskey:id' },
		untilId: { type: 'string', format: 'misskey:id' },
	},
	required: ['noteId'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(
		@Inject(DI.meta)
		private serverSettings: MiMeta,

		@Inject(DI.remoteNoteRevisionsRepository)
		private remoteNoteRevisionsRepository: RemoteNoteRevisionsRepository,

		private noteEntityService: NoteEntityService,
		private driveFileEntityService: DriveFileEntityService,
		private customEmojiService: CustomEmojiService,
		private queryService: QueryService,
		private getterService: GetterService,
	) {
		super(meta, paramDef, async (ps, me) => {
			const note = await this.getterService.getNoteWithRelations(ps.noteId).catch(err => {
				if (err.id === '9725d0ce-ba28-4dde-95a7-2cbb2c15de24') throw new ApiError(meta.errors.noSuchNote);
				throw err;
			});

			if (note.user!.requireSigninToViewContents && me == null) {
				throw new ApiError(meta.errors.contentRestrictedByUser);
			}

			if (this.serverSettings.ugcVisibilityForVisitor === 'none' && me == null) {
				throw new ApiError(meta.errors.contentRestrictedByServer);
			}

			if (this.serverSettings.ugcVisibilityForVisitor === 'local' && note.userHost != null && me == null) {
				throw new ApiError(meta.errors.contentRestrictedByServer);
			}

			// 前の文を読めるのは、今の文を読める人だけ
			const packedNote = await this.noteEntityService.pack(note, me, { detail: true });
			if (packedNote.isHidden) {
				throw new ApiError(meta.errors.noSuchNote);
			}

			const revisions = await this.queryService.makePaginationQuery(this.remoteNoteRevisionsRepository.createQueryBuilder('revision'), ps.sinceId, ps.untilId)
				.andWhere('revision.noteId = :noteId', { noteId: note.id })
				.limit(ps.limit)
				.getMany();

			const files = await this.driveFileEntityService.packManyByIdsMap([...new Set(revisions.flatMap(revision => revision.files.map(file => file.id)))]);

			return await Promise.all(revisions.map(async revision => ({
				id: revision.id,
				publishedAt: revision.publishedAt.toISOString(),
				text: revision.text,
				cw: revision.cw,
				emojis: await this.customEmojiService.populateEmojis(revision.emojis, note.userHost),
				// 説明文は、その版のときの値で返す。センシティブの印は、後からモデレーターが付けた場合もあるので、今の印も残す
				files: revision.files.flatMap(({ id, comment, isSensitive }) => {
					const file = files.get(id);
					return file != null ? [{ ...file, comment, isSensitive: isSensitive || file.isSensitive }] : [];
				}),
				poll: revision.poll,
			})));
		});
	}
}
