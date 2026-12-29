<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<button
	class="_button"
	:class="$style.root"
	:title="i18n.tsx._noteRevisions.editedAt({ date: dateTimeFormat.format(new Date(note.editedAt!)) })"
	:disabled="mock"
	aria-haspopup="dialog"
	@click.stop="showRevisions"
>
	{{ i18n.ts.edited }}<template v-if="withTime">: <MkTime :time="note.editedAt!" mode="detail"/></template>
</button>
</template>

<script lang="ts" setup>
import { defineAsyncComponent, inject } from 'vue';
import * as Misskey from 'misskey-js';
import { dateTimeFormat } from '@@/js/intl-const.js';
import * as os from '@/os.js';
import { i18n } from '@/i18n.js';
import { DI } from '@/di.js';

const props = defineProps<{
	note: Misskey.entities.Note;
	withTime?: boolean;
}>();

const mock = inject(DI.mock, false);

function showRevisions() {
	const { dispose } = os.popup(defineAsyncComponent(() => import('@/components/MkNoteRevisionsDialog.vue')), {
		note: props.note,
	}, {
		closed: () => dispose(),
	});
}
</script>

<style lang="scss" module>
.root {
	&:hover:not(:disabled) {
		text-decoration: underline;
	}
}
</style>
