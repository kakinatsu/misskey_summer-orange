/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { PrimaryColumn, Entity, Index, JoinColumn, Column, ManyToOne } from 'typeorm';
import { id } from './util/id.js';
import { MiNote } from './Note.js';
import type { MiDriveFile } from './DriveFile.js';

/**
 * 連合先で編集されたノートの、編集前の版。
 * 現在の版は note テーブルにあり、ここには含まれない。
 */
@Entity('remote_note_revision')
export class MiRemoteNoteRevision {
	@PrimaryColumn(id())
	public id: string;

	@Index()
	@Column(id())
	public noteId: MiNote['id'];

	@ManyToOne(() => MiNote, {
		onDelete: 'CASCADE',
	})
	@JoinColumn()
	public note: MiNote | null;

	@Column('timestamp with time zone', {
		comment: 'The date when this revision was published by the author.',
	})
	public publishedAt: Date;

	@Column('text', {
		nullable: true,
	})
	public text: string | null;

	@Column('varchar', {
		length: 512, nullable: true,
	})
	public cw: string | null;

	@Column('varchar', {
		length: 128, array: true, default: '{}',
	})
	public emojis: string[];

	// 説明文とセンシティブの印はドライブのファイル側が書き換わるため、当時の値を控えておく
	@Column('jsonb', {
		default: [],
	})
	public files: {
		id: MiDriveFile['id'];
		comment: string | null;
		isSensitive: boolean;
	}[];

	@Column('jsonb', {
		nullable: true,
	})
	public poll: {
		choices: string[];
		multiple: boolean;
		expiresAt: string | null;
	} | null;

	constructor(data: Partial<MiRemoteNoteRevision>) {
		if (data == null) return;

		for (const [k, v] of Object.entries(data)) {
			(this as any)[k] = v;
		}
	}
}
