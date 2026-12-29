/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable import/no-default-export */
import type { StoryObj } from '@storybook/vue3';
import { note } from '../../.storybook/fakes.js';
import MkNoteEditedMark from './MkNoteEditedMark.vue';

export const Default = {
	render(args) {
		return {
			components: { MkNoteEditedMark },
			setup() {
				return { args };
			},
			template: '<MkNoteEditedMark v-bind="args"/>',
		};
	},
	args: {
		note: { ...note(), editedAt: '2016-12-29T01:00:00.000Z' },
	},
	parameters: {
		layout: 'centered',
	},
} satisfies StoryObj<typeof MkNoteEditedMark>;

export const WithTime = {
	...Default,
	args: {
		...Default.args,
		withTime: true,
	},
} satisfies StoryObj<typeof MkNoteEditedMark>;
