CREATE TABLE "external_service_user_configs" (
	"id" text PRIMARY KEY NOT NULL,
	"external_service_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"environment" text,
	"values" jsonb NOT NULL,
	"pending_hook" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "external_service_user_configs_owner_unique" UNIQUE NULLS NOT DISTINCT("external_service_id","tenant_id","user_id","environment"),
	CONSTRAINT "external_service_user_configs_environment_check" CHECK ("external_service_user_configs"."environment" is null or "external_service_user_configs"."environment" = 'development')
);
--> statement-breakpoint
ALTER TABLE "external_service_user_configs" ADD CONSTRAINT "external_service_user_configs_external_service_id_external_services_id_fk" FOREIGN KEY ("external_service_id") REFERENCES "public"."external_services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_user_configs" ADD CONSTRAINT "external_service_user_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_user_configs" ADD CONSTRAINT "external_service_user_configs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_external_service_user_configs_user" ON "external_service_user_configs" USING btree ("user_id","tenant_id");
