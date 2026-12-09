ALTER TABLE "project_schedules" ALTER COLUMN "target_path" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedules" ALTER COLUMN "method" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD COLUMN "kind" text DEFAULT 'app' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD COLUMN "prompt" text;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD COLUMN "session" text;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "schedule_executions" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "schedule_executions" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "schedule_executions" ADD COLUMN "message_id" text;--> statement-breakpoint
ALTER TABLE "schedule_executions" ADD COLUMN "note" text;
