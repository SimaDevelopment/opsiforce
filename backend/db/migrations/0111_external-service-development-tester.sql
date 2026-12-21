ALTER TABLE "external_services" ADD COLUMN "development_tester_id" text;--> statement-breakpoint
ALTER TABLE "external_services" ADD CONSTRAINT "external_services_development_tester_id_users_id_fk" FOREIGN KEY ("development_tester_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
