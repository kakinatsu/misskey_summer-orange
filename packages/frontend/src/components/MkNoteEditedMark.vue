<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<button
	class="_button"
	:title="i18n.ts.originalNoteIsEdited"
	:aria-label="i18n.ts.originalNoteIsEdited"
	aria-haspopup="menu"
	@click.stop="showMenu"
>
	<i class="ti ti-pencil"></i>
</button>
</template>

<script lang="ts" setup>
import * as Misskey from 'misskey-js';
import type { MenuItem } from '@/types/menu.js';
import * as os from '@/os.js';
import { i18n } from '@/i18n.js';

const props = defineProps<{
	note: Misskey.entities.Note;
}>();

function showMenu(ev: PointerEvent) {
	const menu: MenuItem[] = [{
		type: 'label',
		text: i18n.ts.originalNoteIsEdited,
	}];

	const link = props.note.url ?? props.note.uri;
	if (link != null) {
		menu.push({
			type: 'a',
			icon: 'ti ti-external-link',
			text: i18n.ts.showOnRemote,
			href: link,
			target: '_blank',
		});
	}

	os.popupMenu(menu, ev.currentTarget ?? ev.target);
}
</script>
