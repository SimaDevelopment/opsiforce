-- A Project's switch of one Model provider for its Agent (chat) or its App (backend), stored only while it differs from the Organization's; see ADR-0122.
CREATE TABLE "project_model_provider_switches" (
	"project_id" text NOT NULL,
	"key_type" "key_type" NOT NULL,
	"bifrost_provider" text NOT NULL,
	"bifrost_key" text,
	"base_format" text,
	"enabled" boolean NOT NULL,
	CONSTRAINT "project_model_provider_switches_identity_unique" UNIQUE NULLS NOT DISTINCT("project_id","key_type","bifrost_provider","bifrost_key","base_format")
);
--> statement-breakpoint
ALTER TABLE "project_model_provider_switches" ADD CONSTRAINT "project_model_provider_switches_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
