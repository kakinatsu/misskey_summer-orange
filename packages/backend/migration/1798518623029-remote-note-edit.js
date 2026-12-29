/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class RemoteNoteEdit1798518623029 {
    name = 'RemoteNoteEdit1798518623029'

    /**
     * @param {QueryRunner} queryRunner
     */
    async up(queryRunner) {
        await queryRunner.query(`CREATE TABLE "remote_note_revision" ("id" character varying(32) NOT NULL, "noteId" character varying(32) NOT NULL, "publishedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "text" text, "cw" character varying(512), "emojis" character varying(128) array NOT NULL DEFAULT '{}', "files" jsonb NOT NULL DEFAULT '[]', "poll" jsonb, CONSTRAINT "PK_d61d8ac7bff99a46ae550ecd35b" PRIMARY KEY ("id"))`);
        await queryRunner.query(`COMMENT ON COLUMN "remote_note_revision"."publishedAt" IS 'The date when this revision was published by the author.'`);
        await queryRunner.query(`CREATE INDEX "IDX_ab9c06fdb9f49994d8fbd5fd4f" ON "remote_note_revision" ("noteId") `);
        await queryRunner.query(`ALTER TABLE "note" ADD "remoteEditedAt" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`COMMENT ON COLUMN "note"."remoteEditedAt" IS 'The date when the remote author last edited the note. it will be null when the note has not been edited.'`);
        await queryRunner.query(`ALTER TABLE "remote_note_revision" ADD CONSTRAINT "FK_ab9c06fdb9f49994d8fbd5fd4f7" FOREIGN KEY ("noteId") REFERENCES "note"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    }

    /**
     * @param {QueryRunner} queryRunner
     */
    async down(queryRunner) {
        await queryRunner.query(`ALTER TABLE "remote_note_revision" DROP CONSTRAINT "FK_ab9c06fdb9f49994d8fbd5fd4f7"`);
        await queryRunner.query(`ALTER TABLE "note" DROP COLUMN "remoteEditedAt"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_ab9c06fdb9f49994d8fbd5fd4f"`);
        await queryRunner.query(`DROP TABLE "remote_note_revision"`);
    }
}
