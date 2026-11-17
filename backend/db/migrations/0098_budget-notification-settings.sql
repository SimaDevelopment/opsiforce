ALTER TABLE "project_settings" ADD COLUMN "warning_email" boolean;--> statement-breakpoint
ALTER TABLE "project_settings" ADD COLUMN "warning_threshold_percent" integer;--> statement-breakpoint
ALTER TABLE "project_settings" ADD COLUMN "out_of_budget_email" boolean;--> statement-breakpoint
ALTER TABLE "project_settings" ADD CONSTRAINT "project_settings_warning_threshold_check" CHECK ("project_settings"."warning_threshold_percent" between 1 and 99);
