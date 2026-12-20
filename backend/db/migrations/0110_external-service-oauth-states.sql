CREATE TABLE "external_service_oauth_states" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"external_service_id" text NOT NULL,
	"environment" text,
	"level" text NOT NULL,
	"user_id" text,
	"started_by" text NOT NULL,
	"field_key" text NOT NULL,
	"code_verifier" jsonb NOT NULL,
	"return_to" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "external_service_oauth_states_environment_check" CHECK ("external_service_oauth_states"."environment" is null or "external_service_oauth_states"."environment" = 'development'),
	CONSTRAINT "external_service_oauth_states_level_check" CHECK (("external_service_oauth_states"."level" = 'service' and "external_service_oauth_states"."user_id" is null) or ("external_service_oauth_states"."level" = 'user' and "external_service_oauth_states"."user_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "external_service_oauth_states" ADD CONSTRAINT "external_service_oauth_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_oauth_states" ADD CONSTRAINT "external_service_oauth_states_external_service_id_external_services_id_fk" FOREIGN KEY ("external_service_id") REFERENCES "public"."external_services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_oauth_states" ADD CONSTRAINT "external_service_oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_service_oauth_states" ADD CONSTRAINT "external_service_oauth_states_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_external_service_oauth_states_expires_at" ON "external_service_oauth_states" USING btree ("expires_at");
