ALTER TABLE "meter_usage" ADD COLUMN "answered" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meter_usage" ADD COLUMN "cost_microusd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meter_thresholds" ADD COLUMN "emails_pending" boolean DEFAULT false NOT NULL;