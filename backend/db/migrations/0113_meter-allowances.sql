CREATE TABLE "global_meter_settings" (
	"meter" text NOT NULL,
	"setting" text NOT NULL,
	"value" double precision,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "global_meter_settings_meter_setting_pk" PRIMARY KEY("meter","setting"),
	CONSTRAINT "global_meter_settings_meter_check" CHECK ("global_meter_settings"."meter" in ('websearch')),
	CONSTRAINT "global_meter_settings_setting_check" CHECK ("global_meter_settings"."setting" in ('tenant_allowance', 'project_allowance', 'project_burst', 'project_refill_per_second', 'platform_rate_per_second')),
	CONSTRAINT "global_meter_settings_value_check" CHECK ("global_meter_settings"."value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tenant_meter_settings" (
	"tenant_id" text NOT NULL,
	"meter" text NOT NULL,
	"setting" text NOT NULL,
	"value" double precision,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_meter_settings_tenant_id_meter_setting_pk" PRIMARY KEY("tenant_id","meter","setting"),
	CONSTRAINT "tenant_meter_settings_meter_check" CHECK ("tenant_meter_settings"."meter" in ('websearch')),
	CONSTRAINT "tenant_meter_settings_setting_check" CHECK ("tenant_meter_settings"."setting" in ('tenant_allowance', 'project_allowance', 'project_burst', 'project_refill_per_second')),
	CONSTRAINT "tenant_meter_settings_value_check" CHECK ("tenant_meter_settings"."value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "project_meter_allowances" (
	"project_id" text NOT NULL,
	"meter" text NOT NULL,
	"allowance" integer NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_meter_allowances_project_id_meter_pk" PRIMARY KEY("project_id","meter"),
	CONSTRAINT "project_meter_allowances_meter_check" CHECK ("project_meter_allowances"."meter" in ('websearch')),
	CONSTRAINT "project_meter_allowances_allowance_check" CHECK ("project_meter_allowances"."allowance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "meter_setting_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"changed_at" timestamp DEFAULT now() NOT NULL,
	"changed_by" text NOT NULL,
	"changed_by_name" text,
	"scope" text NOT NULL,
	"scope_id" text,
	"meter" text NOT NULL,
	"setting" text NOT NULL,
	"from_value" double precision,
	"from_inherited" boolean NOT NULL,
	"to_value" double precision,
	"to_inherited" boolean NOT NULL,
	CONSTRAINT "meter_setting_changes_scope_check" CHECK ("meter_setting_changes"."scope" in ('platform', 'tenant', 'project')),
	CONSTRAINT "meter_setting_changes_scope_id_check" CHECK (("meter_setting_changes"."scope" = 'platform') = ("meter_setting_changes"."scope_id" is null))
);
--> statement-breakpoint
ALTER TABLE "tenant_meter_settings" ADD CONSTRAINT "tenant_meter_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_meter_allowances" ADD CONSTRAINT "project_meter_allowances_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_meter_setting_changes_scope_changed" ON "meter_setting_changes" USING btree ("scope","scope_id","changed_at");--> statement-breakpoint
INSERT INTO "global_meter_settings" ("meter", "setting", "value") VALUES
	('websearch', 'tenant_allowance', NULL),
	('websearch', 'project_allowance', NULL),
	('websearch', 'project_burst', NULL),
	('websearch', 'project_refill_per_second', NULL),
	('websearch', 'platform_rate_per_second', NULL);
