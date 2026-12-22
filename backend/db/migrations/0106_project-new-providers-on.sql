-- Whether a Model provider that reaches a Project later starts on for its Agent (chat) or its App (backend); see ADR-0122.
ALTER TABLE "project_settings" ADD COLUMN "chat_new_providers_on" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "project_settings" ADD COLUMN "backend_new_providers_on" boolean DEFAULT true NOT NULL;
