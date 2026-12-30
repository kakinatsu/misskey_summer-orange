/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class NoteRemoteEditedAt1798572022544 {
    name = 'NoteRemoteEditedAt1798572022544'

    /**
     * @param {QueryRunner} queryRunner
     */
    async up(queryRunner) {
        await queryRunner.query(`ALTER TABLE "note" ADD "remoteEditedAt" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`COMMENT ON COLUMN "note"."remoteEditedAt" IS 'The date when the remote author last edited the note. it will be null when no edit has been received.'`);
    }

    /**
     * @param {QueryRunner} queryRunner
     */
    async down(queryRunner) {
        await queryRunner.query(`ALTER TABLE "note" DROP COLUMN "remoteEditedAt"`);
    }
}
