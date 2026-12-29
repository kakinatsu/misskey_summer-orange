<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkModalWindow
	ref="dialogEl"
	:width="600"
	:height="650"
	:withOkButton="false"
	@click="close()"
	@close="close()"
	@closed="emit('closed')"
	@esc="close()"
>
	<template #header>{{ i18n.ts._noteRevisions.title }}</template>

	<div class="_spacer">
		<div class="_gaps_s">
			<div v-for="revision in revisions" :key="revision.id" v-panel :class="$style.revision">
				<div :class="$style.date"><MkTime :time="revision.publishedAt" mode="detail"/></div>
				<div v-if="revision.cw != null" :class="$style.cw">
					<Mfm v-if="revision.cw !== ''" :text="revision.cw" :author="note.user" :nyaize="'respect'" :emojiUrls="revision.emojis"/>
					<MkCwButton v-model="opened[revision.id]" :text="revision.text" :files="revision.files" :poll="revision.poll && { ...revision.poll, expiresAt: null, expiredAfter: null }"/>
				</div>
				<div v-show="revision.cw == null || opened[revision.id]" class="_gaps_s">
					<Mfm v-if="revision.text" :text="revision.text" :author="note.user" :nyaize="'respect'" :emojiUrls="revision.emojis" class="_selectable"/>
					<MkMediaList v-if="revision.files.length > 0" :mediaList="revision.files" :user="note.user"/>
					<ul v-if="revision.poll != null" :class="$style.choices">
						<li v-for="(choice, i) in revision.poll.choices" :key="i" :class="$style.choice">
							<Mfm :text="choice" :plain="true" :author="note.user" :emojiUrls="revision.emojis"/>
						</li>
						<li v-if="revision.poll.multiple || revision.poll.expiresAt != null" :class="$style.pollInfo">
							<span v-if="revision.poll.multiple">{{ i18n.ts._poll.canMultipleVote }}</span>
							<span v-if="revision.poll.expiresAt != null">{{ i18n.ts._poll.expiration }}: <MkTime :time="revision.poll.expiresAt" mode="absolute"/></span>
						</li>
					</ul>
				</div>
			</div>

			<MkLoading v-if="fetching"/>
			<MkError v-else-if="error" @retry="fetchMore()"/>
			<MkButton v-else-if="hasMore" rounded style="margin: 0 auto;" @click="fetchMore()">{{ i18n.ts.loadMore }}</MkButton>
			<MkInfo v-if="isOlderUnavailable">{{ i18n.ts._noteRevisions.olderIsUnavailable }}</MkInfo>
		</div>
	</div>
</MkModalWindow>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import * as Misskey from 'misskey-js';
import MkButton from '@/components/MkButton.vue';
import MkCwButton from '@/components/MkCwButton.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkMediaList from '@/components/MkMediaList.vue';
import MkModalWindow from '@/components/MkModalWindow.vue';
import { i18n } from '@/i18n.js';
import { misskeyApi } from '@/utility/misskey-api.js';

const props = defineProps<{
	note: Misskey.entities.Note;
}>();

const emit = defineEmits<{
	(ev: 'closed'): void;
}>();

const LIMIT = 20;

const dialogEl = useTemplateRef('dialogEl');
const fetching = ref(true);
const error = ref(false);
const hasMore = ref(true);
const revisions = ref<Misskey.entities.NotesRemoteRevisionsResponse>([]);
const opened = ref<Record<string, boolean>>({});

// 最初の投稿が残っていなければ、このサーバーに届いた時点ですでに編集されていた
const isOlderUnavailable = computed(() => {
	if (hasMore.value) return false;
	const oldest = revisions.value.at(-1);
	return oldest == null || new Date(oldest.publishedAt).getTime() !== new Date(props.note.createdAt).getTime();
});

async function fetchMore() {
	fetching.value = true;
	error.value = false;

	try {
		const page = await misskeyApi('notes/remote-revisions', {
			noteId: props.note.id,
			limit: LIMIT,
			untilId: revisions.value.at(-1)?.id,
		});
		for (const revision of page) opened.value[revision.id] = false;
		revisions.value.push(...page);
		hasMore.value = page.length === LIMIT;
	} catch {
		error.value = true;
	}

	fetching.value = false;
}

function close() {
	dialogEl.value?.close();
}

onMounted(() => {
	fetchMore();
});
</script>

<style lang="scss" module>
.revision {
	padding: 16px;
	border-radius: var(--MI-radius);
	overflow-wrap: break-word;
}

.date {
	margin-bottom: 8px;
	font-size: 0.85em;
	opacity: 0.7;
}

.cw {
	margin-bottom: 8px;
}

.choices {
	display: block;
	margin: 0;
	padding: 0;
	list-style: none;
}

.choice {
	margin: 4px 0;
	padding: 4px 8px;
	background: var(--MI_THEME-accentedBg);
	border-radius: 4px;
}

.pollInfo {
	display: flex;
	gap: 0.5em;
	font-size: 0.85em;
	opacity: 0.7;
}
</style>
