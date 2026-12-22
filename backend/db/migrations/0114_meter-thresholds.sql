CREATE TABLE "meter_thresholds" (
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"meter" text NOT NULL,
	"period" text NOT NULL,
	"kind" text NOT NULL,
	"used" integer NOT NULL,
	"allowance" integer NOT NULL,
	"crossed_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meter_thresholds_scope_scope_id_meter_period_kind_pk" PRIMARY KEY("scope","scope_id","meter","period","kind"),
	CONSTRAINT "meter_thresholds_scope_check" CHECK ("meter_thresholds"."scope" in ('tenant', 'project')),
	CONSTRAINT "meter_thresholds_meter_check" CHECK ("meter_thresholds"."meter" in ('websearch')),
	CONSTRAINT "meter_thresholds_period_check" CHECK ("meter_thresholds"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "meter_thresholds_kind_check" CHECK ("meter_thresholds"."kind" in ('nearly_out', 'out'))
);
