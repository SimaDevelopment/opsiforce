ALTER TABLE "project_schedules" ALTER COLUMN "cron_pattern" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD COLUMN "run_at" timestamp;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD COLUMN "done_at" timestamp;--> statement-breakpoint
ALTER TABLE "schedule_executions" ADD COLUMN "late" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD CONSTRAINT "project_schedules_one_time_form_check" CHECK (("project_schedules"."cron_pattern" is null) <> ("project_schedules"."run_at" is null));