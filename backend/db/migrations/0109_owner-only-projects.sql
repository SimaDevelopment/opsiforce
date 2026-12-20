ALTER TABLE "projects" ADD COLUMN "owner_only_user_id" text;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_only_user_id_users_id_fk" FOREIGN KEY ("owner_only_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
