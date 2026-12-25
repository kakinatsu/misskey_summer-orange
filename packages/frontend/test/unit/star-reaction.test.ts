/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/vue';
import { defineComponent, h } from 'vue';
import type * as Misskey from 'misskey-js';
import { misskeyApi } from '@/utility/misskey-api.js';
import * as os from '@/os.js';
import { useNote } from '@/composables/use-note.js';
import { noteEvents } from '@/composables/use-note-capture.js';
import { reactionPicker } from '@/utility/reaction-picker.js';
import { preferState } from '../setup.unit.js';

vi.mock('@/i.js', () => ({ $i: { id: 'me', policies: {}, mutedWords: [], hardMutedWords: [] }, iAmModerator: false, iAmAdmin: false }));
vi.mock('@/utility/please-login.js', () => ({ pleaseLogin: vi.fn(async () => true) }));
vi.mock('@/utility/show-moved-dialog.js', () => ({ showMovedDialog: vi.fn() }));
vi.mock('@/utility/sound.js', () => ({ playMisskeySfx: vi.fn() }));
vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: vi.fn(async () => ({})), misskeyApiGet: vi.fn(async () => ({})) }));
vi.mock('@/os.js', () => ({ confirm: vi.fn(async () => ({ canceled: false })), popup: vi.fn(() => ({ dispose: vi.fn() })) }));
vi.mock('@/utility/get-note-menu.js', () => ({}));
vi.mock('@/utility/reaction-picker.js', () => ({ reactionPicker: { show: vi.fn() } }));

function setup(myReaction: string | null, reactionAcceptance: Misskey.entities.Note['reactionAcceptance'] = null) {
	const note = {
		id: 'note1',
		createdAt: '2026-01-01T00:00:00.000Z',
		userId: 'other',
		user: { id: 'other', username: 'other', host: null },
		text: 'test',
		visibility: 'public',
		reactionAcceptance,
		reactions: myReaction == null ? {} : { [myReaction]: 1 },
		reactionEmojis: {},
		reactionCount: myReaction == null ? 0 : 1,
		myReaction,
		files: [],
		fileIds: [],
	} as unknown as Misskey.entities.Note;

	let result!: ReturnType<typeof useNote>;
	render(defineComponent({
		setup() {
			result = useNote({ note }, {});
			return () => h('div');
		},
	}));
	return result;
}

const calls = () => vi.mocked(misskeyApi).mock.calls
	.filter(([endpoint]) => endpoint.startsWith('notes/reactions/'))
	.map(([endpoint, params]) => [endpoint, params]);

describe('⭐リアクションボタン', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		preferState.confirmOnReact = false;
	});

	afterEach(() => {
		cleanup();
	});

	test('未リアクションなら確認なしで⭐を送る', async () => {
		const { toggleStarReact, $appearNote } = setup(null);
		await toggleStarReact();
		expect(os.confirm).not.toHaveBeenCalled();
		expect(calls()).toEqual([['notes/reactions/create', { noteId: 'note1', reaction: '⭐' }]]);
		expect($appearNote.myReaction).toBe('⭐');
		expect($appearNote.reactions).toEqual({ '⭐': 1 });
	});

	test('⭐を送信済みなら確認のうえ取り消す', async () => {
		const { toggleStarReact, $appearNote } = setup('⭐');
		await toggleStarReact();
		expect(os.confirm).toHaveBeenCalledTimes(1);
		expect(calls()).toEqual([['notes/reactions/delete', { noteId: 'note1' }]]);
		expect($appearNote.myReaction).toBeNull();
		expect($appearNote.reactionCount).toBe(0);
	});

	test('別のリアクションをしていれば確認のうえ⭐に置き換える', async () => {
		const { toggleStarReact, $appearNote } = setup('👍');
		await toggleStarReact();
		expect(os.confirm).toHaveBeenCalledTimes(1);
		expect(calls()).toEqual([['notes/reactions/create', { noteId: 'note1', reaction: '⭐' }]]);
		expect($appearNote.reactions).toEqual({ '⭐': 1 });
		expect($appearNote.reactionCount).toBe(1);
	});

	test('置き換えがストリーム経由で先に反映されていても二重に数えない', async () => {
		const { toggleStarReact, $appearNote } = setup('👍');
		$appearNote.reactions['👍'] = 2;
		$appearNote.reactionCount = 2;
		vi.mocked(misskeyApi).mockImplementationOnce(async () => {
			noteEvents.emit('unreacted:note1', { userId: 'me', reaction: '👍' });
			noteEvents.emit('reacted:note1', { userId: 'me', reaction: '⭐' });
			return {};
		});
		await toggleStarReact();
		expect($appearNote.reactions).toEqual({ '👍': 1, '⭐': 1 });
		expect($appearNote.reactionCount).toBe(2);
	});

	test('置き換えの確認をキャンセルしたら何もしない', async () => {
		vi.mocked(os.confirm).mockResolvedValueOnce({ canceled: true });
		const { toggleStarReact, $appearNote } = setup('👍');
		await toggleStarReact();
		expect(calls()).toEqual([]);
		expect($appearNote.myReaction).toBe('👍');
	});

	test('取り消しの確認をキャンセルしたら何もしない', async () => {
		vi.mocked(os.confirm).mockResolvedValueOnce({ canceled: true });
		const { toggleStarReact, $appearNote } = setup('⭐');
		await toggleStarReact();
		expect(calls()).toEqual([]);
		expect($appearNote.myReaction).toBe('⭐');
	});

	test('「−」ボタンでの取り消しも確認し、キャンセルしたら何もしない', async () => {
		vi.mocked(os.confirm).mockResolvedValueOnce({ canceled: true });
		const { toggleReact, $appearNote } = setup('👍');
		toggleReact();
		await vi.waitFor(() => expect(os.confirm).toHaveBeenCalledTimes(1));
		await Promise.resolve();
		expect(calls()).toEqual([]);
		expect($appearNote.myReaction).toBe('👍');
	});

	test('リアクション前の確認が有効なら、キャンセル時に送らない', async () => {
		preferState.confirmOnReact = true;
		vi.mocked(os.confirm).mockResolvedValueOnce({ canceled: true });
		const { toggleStarReact } = setup(null);
		await toggleStarReact();
		expect(os.confirm).toHaveBeenCalledTimes(1);
		expect(calls()).toEqual([]);
	});

	test('連打しても1回しか送らない', async () => {
		const { toggleStarReact } = setup(null);
		await Promise.all([toggleStarReact(), toggleStarReact()]);
		expect(calls()).toHaveLength(1);
	});
});

describe('「いいねのみ」のノートのリアクションボタン', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		preferState.confirmOnReact = false;
	});

	afterEach(() => {
		cleanup();
	});

	test('絵文字ピッカーを開かずに⭐を送る', async () => {
		const { toggleReact, $appearNote } = setup(null, 'likeOnly');
		toggleReact();
		await vi.waitFor(() => expect($appearNote.myReaction).toBe('⭐'));
		expect(reactionPicker.show).not.toHaveBeenCalled();
		expect(calls()).toEqual([['notes/reactions/create', { noteId: 'note1', reaction: '⭐' }]]);
	});

	test.each(['⭐', '❤'])('%s を送信済みなら確認のうえ取り消す', async (reaction) => {
		const { toggleReact, $appearNote } = setup(reaction, 'likeOnly');
		toggleReact();
		await vi.waitFor(() => expect($appearNote.myReaction).toBeNull());
		expect(os.confirm).toHaveBeenCalledTimes(1);
		expect(calls()).toEqual([['notes/reactions/delete', { noteId: 'note1' }]]);
	});

	test('以前の❤が付いているとき、ショートカットキーなどから確認なしで置き換えない', async () => {
		const { react, $appearNote } = setup('❤', 'likeOnly');
		await react();
		expect(calls()).toEqual([]);
		expect($appearNote.myReaction).toBe('❤');
		expect($appearNote.reactionCount).toBe(1);
	});

	test('リアクション前の確認が有効なら、確認してから送る', async () => {
		preferState.confirmOnReact = true;
		const { react, $appearNote } = setup(null, 'likeOnly');
		await react();
		await vi.waitFor(() => expect($appearNote.myReaction).toBe('⭐'));
		expect(os.confirm).toHaveBeenCalledTimes(1);
		expect(calls()).toEqual([['notes/reactions/create', { noteId: 'note1', reaction: '⭐' }]]);
	});

	test('リアクション前の確認をキャンセルしたら送らない', async () => {
		preferState.confirmOnReact = true;
		vi.mocked(os.confirm).mockResolvedValueOnce({ canceled: true });
		const { react, $appearNote } = setup(null, 'likeOnly');
		await react();
		expect(os.confirm).toHaveBeenCalledTimes(1);
		expect(calls()).toEqual([]);
		expect($appearNote.myReaction).toBeNull();
	});
});
