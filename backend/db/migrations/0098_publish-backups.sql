CREATE TABLE "project_environment_backups" (
	"id" text PRIMARY KEY NOT NULL,
	"project_environment_id" text NOT NULL,
	"publish_job_id" text NOT NULL,
	"commit_sha" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"state" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_publish_jobs" ADD COLUMN "kind" text DEFAULT 'publish' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_publish_jobs" ADD COLUMN "takes_backup" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_publish_jobs" ADD COLUMN "backed_up_at" timestamp;--> statement-breakpoint
ALTER TABLE "project_environment_backups" ADD CONSTRAINT "project_environment_backups_project_environment_id_project_environments_id_fk" FOREIGN KEY ("project_environment_id") REFERENCES "public"."project_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_environment_backups" ADD CONSTRAINT "project_environment_backups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_project_environment_backups_environment" ON "project_environment_backups" USING btree ("project_environment_id");
