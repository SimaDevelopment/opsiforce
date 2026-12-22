CREATE TABLE "external_service_allowed_users" (
	"tenant_id" text NOT NULL,
	"external_service_id" text NOT NULL,
	"selection" jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "external_service_allowed_users_tenant_id_external_service_id_pk" PRIMARY KEY("tenant_id","external_service_id")
);
--> statement-breakpoint
ALTER TABLE "external_service_allowed_users" ADD CONSTRAINT "external_service_allowed_users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_allowed_users" ADD CONSTRAINT "external_service_allowed_users_external_service_id_external_services_id_fk" FOREIGN KEY ("external_service_id") REFERENCES "public"."external_services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_allowed_users" ADD CONSTRAINT "external_service_allowed_users_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
