CREATE TABLE "budget_states" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"tenant_id" text,
	"project_id" text,
	"spent" double precision NOT NULL,
	"cap" double precision,
	"period_start" timestamp,
	"resets_at" timestamp,
	"checked_at" timestamp NOT NULL,
	"warning_crossed_at" timestamp,
	"out_crossed_at" timestamp,
	CONSTRAINT "budget_states_scope_check" CHECK ("budget_states"."scope" in ('tenant', 'project', 'chat', 'app')),
	CONSTRAINT "budget_states_owner_check" CHECK (case when "budget_states"."scope" = 'tenant' then "budget_states"."tenant_id" is not null and "budget_states"."project_id" is null else "budget_states"."project_id" is not null and "budget_states"."tenant_id" is null end)
);
--> statement-breakpoint
CREATE TABLE "global_budget_notification_defaults" (
	"id" text PRIMARY KEY NOT NULL,
	"warning_email" boolean NOT NULL,
	"warning_threshold_percent" integer NOT NULL,
	"out_of_budget_email" boolean NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "global_budget_notification_defaults_threshold_check" CHECK ("global_budget_notification_defaults"."warning_threshold_percent" between 1 and 99)
);
--> statement-breakpoint
INSERT INTO "global_budget_notification_defaults" ("id", "warning_email", "warning_threshold_percent", "out_of_budget_email")
VALUES ('default', false, 80, true);--> statement-breakpoint
ALTER TABLE "project_settings" ADD COLUMN "warning_email" boolean;--> statement-breakpoint
ALTER TABLE "project_settings" ADD COLUMN "warning_threshold_percent" integer;--> statement-breakpoint
ALTER TABLE "project_settings" ADD COLUMN "out_of_budget_email" boolean;--> statement-breakpoint
ALTER TABLE "budget_states" ADD CONSTRAINT "budget_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_states" ADD CONSTRAINT "budget_states_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_states_tenant_unique" ON "budget_states" USING btree ("tenant_id","scope") WHERE "budget_states"."scope" = 'tenant';--> statement-breakpoint
CREATE UNIQUE INDEX "budget_states_project_unique" ON "budget_states" USING btree ("project_id","scope") WHERE "budget_states"."scope" <> 'tenant';--> statement-breakpoint
ALTER TABLE "project_settings" ADD CONSTRAINT "project_settings_warning_threshold_check" CHECK ("project_settings"."warning_threshold_percent" between 1 and 99);