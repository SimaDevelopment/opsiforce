CREATE TABLE "budget_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"budget" text NOT NULL,
	"kind" text NOT NULL,
	"period_start" timestamp NOT NULL,
	"cap" double precision NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"recipient_user_id" text,
	"provider_message_id" text,
	"sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "budget_notifications_crossing_unique" UNIQUE("project_id","budget","kind","period_start","cap"),
	CONSTRAINT "budget_notifications_budget_check" CHECK ("budget_notifications"."budget" in ('project', 'chat', 'app')),
	CONSTRAINT "budget_notifications_kind_check" CHECK ("budget_notifications"."kind" in ('warning', 'out')),
	CONSTRAINT "budget_notifications_status_check" CHECK ("budget_notifications"."status" in ('pending', 'sending', 'sent', 'skipped', 'failed', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "budget_notifications" ADD CONSTRAINT "budget_notifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_notifications" ADD CONSTRAINT "budget_notifications_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
