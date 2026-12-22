ALTER TABLE "sign_in_providers" ADD COLUMN "authorization_params" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sign_in_providers" ADD COLUMN "session_lifetime_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sign_in_providers" ALTER COLUMN "session_lifetime_days" SET DEFAULT 7;