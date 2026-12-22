CREATE TYPE "public"."check_in_method" AS ENUM('qr', 'uin', 'name');--> statement-breakpoint
CREATE TYPE "public"."exam_status" AS ENUM('draft', 'open', 'released');--> statement-breakpoint
CREATE TABLE "check_in_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"enrollment_id" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exam" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "exam_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"course_id" bigint NOT NULL,
	"title" text NOT NULL,
	"status" "exam_status" DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exam_question" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "exam_question_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"topic_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"qid" text,
	"prompt" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exam_session" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "exam_session_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"exam_id" bigint NOT NULL,
	"enrollment_id" bigint NOT NULL,
	"examiner_id" bigint NOT NULL,
	"method" "check_in_method" NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"voided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "exam_topic" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "exam_topic_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"exam_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"draw" integer NOT NULL,
	"points" numeric(8, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rubric_item" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rubric_item_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"question_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"description" text NOT NULL,
	"points" numeric(8, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_question" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "session_question_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"session_id" bigint NOT NULL,
	"question_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"seed" text NOT NULL,
	"variant" jsonb,
	"replaced_at" timestamp with time zone,
	"replace_reason" text,
	"ticked" bigint[],
	"adjustment" numeric(8, 2) DEFAULT 0 NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "check_in_token" ADD CONSTRAINT "check_in_token_enrollment_id_enrollment_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam" ADD CONSTRAINT "exam_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_question" ADD CONSTRAINT "exam_question_topic_id_exam_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."exam_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_session" ADD CONSTRAINT "exam_session_exam_id_exam_id_fk" FOREIGN KEY ("exam_id") REFERENCES "public"."exam"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_session" ADD CONSTRAINT "exam_session_enrollment_id_enrollment_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_session" ADD CONSTRAINT "exam_session_examiner_id_person_id_fk" FOREIGN KEY ("examiner_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_topic" ADD CONSTRAINT "exam_topic_exam_id_exam_id_fk" FOREIGN KEY ("exam_id") REFERENCES "public"."exam"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rubric_item" ADD CONSTRAINT "rubric_item_question_id_exam_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."exam_question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_question" ADD CONSTRAINT "session_question_session_id_exam_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."exam_session"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_question" ADD CONSTRAINT "session_question_question_id_exam_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."exam_question"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "check_in_token_enrollment_id_index" ON "check_in_token" USING btree ("enrollment_id");--> statement-breakpoint
CREATE INDEX "exam_course_id_index" ON "exam" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX "exam_question_topic_id_index" ON "exam_question" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "exam_session_one_active" ON "exam_session" USING btree ("exam_id","enrollment_id") WHERE "exam_session"."voided_at" is null;--> statement-breakpoint
CREATE INDEX "exam_session_enrollment_id_index" ON "exam_session" USING btree ("enrollment_id");--> statement-breakpoint
CREATE INDEX "exam_topic_exam_id_index" ON "exam_topic" USING btree ("exam_id");--> statement-breakpoint
CREATE INDEX "rubric_item_question_id_index" ON "rubric_item" USING btree ("question_id");--> statement-breakpoint
CREATE INDEX "session_question_session_id_index" ON "session_question" USING btree ("session_id");