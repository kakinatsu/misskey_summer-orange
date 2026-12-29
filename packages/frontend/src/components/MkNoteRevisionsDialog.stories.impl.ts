/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable import/no-default-export */
import { HttpResponse, http } from 'msw';
import type { StoryObj } from '@storybook/vue3';
import { note } from '../../.storybook/fakes.js';
import { commonHandlers } from '../../.storybook/mocks.js';
import MkNoteRevisionsDialog from './MkNoteRevisionsDialog.vue';

export const Default = {
	render(args) {
		return {
			components: { MkNoteRevisionsDialog },
			setup() {
				return { args };
			},
			template: '<MkNoteRevisionsDialog v-bind="args"/>',
		};
	},
	args: {
		note: { ...note(), editedAt: '2016-12-29T01:00:00.000Z' },
	},
	parameters: {
		layout: 'centered',
		msw: {
			handlers: [
				...commonHandlers,
				http.post('/api/notes/remote-revisions', () => HttpResponse.json([
					{ id: '2', publishedAt: '2016-12-29T00:00:00.000Z', text: 'second', cw: 'cw', emojis: {}, files: [], poll: null },
					{ id: '1', publishedAt: '2016-12-28T22:49:51.000Z', text: 'first', cw: null, emojis: {}, files: [], poll: { choices: ['a', 'b'], multiple: true, expiresAt: null } },
				])),
			],
		},
	},
} satisfies StoryObj<typeof MkNoteRevisionsDialog>;
