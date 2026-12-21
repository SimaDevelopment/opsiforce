CREATE TABLE "meter_usage" (
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"meter" text NOT NULL,
	"period" text NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meter_usage_scope_scope_id_meter_period_pk" PRIMARY KEY("scope","scope_id","meter","period"),
	CONSTRAINT "meter_usage_scope_check" CHECK ("meter_usage"."scope" in ('tenant', 'project')),
	CONSTRAINT "meter_usage_meter_check" CHECK ("meter_usage"."meter" in ('websearch')),
	CONSTRAINT "meter_usage_period_check" CHECK ("meter_usage"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "meter_usage_used_check" CHECK ("meter_usage"."used" >= 0)
);
--> statement-breakpoint
CREATE TABLE "meter_events" (
	"id" text PRIMARY KEY NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"meter" text NOT NULL,
	"tenant_id" text,
	"project_id" text,
	"project_environment_id" text,
	"outcome" text NOT NULL,
	"counted" boolean NOT NULL,
	"keyed" boolean NOT NULL,
	"vendor" text NOT NULL,
	"search_type" text,
	"result_count" integer,
	"latency_ms" integer,
	"cost_microusd" integer NOT NULL,
	"error_code" text,
	CONSTRAINT "meter_events_meter_check" CHECK ("meter_events"."meter" in ('websearch')),
	CONSTRAINT "meter_events_outcome_check" CHECK ("meter_events"."outcome" in ('ok', 'refused_allowance', 'refused_rate', 'failed', 'vendor_limited')),
	CONSTRAINT "meter_events_cost_check" CHECK ("meter_events"."cost_microusd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "meter_events" ADD CONSTRAINT "meter_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meter_events" ADD CONSTRAINT "meter_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meter_events" ADD CONSTRAINT "meter_events_project_environment_id_project_environments_id_fk" FOREIGN KEY ("project_environment_id") REFERENCES "public"."project_environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_meter_events_occurred" ON "meter_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "idx_meter_events_tenant_meter_occurred" ON "meter_events" USING btree ("tenant_id","meter","occurred_at");--> statement-breakpoint
CREATE INDEX "idx_meter_events_project_meter_occurred" ON "meter_events" USING btree ("project_id","meter","occurred_at");
