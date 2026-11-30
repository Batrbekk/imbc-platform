-- OP-07 «Дайджест новостей» of the approved design. Preliminary, owner's decision 30.11.2026 (delta v1.4): the digest
-- is shown on the platform only (the news page); no email is sent, no worker runs. One row per account, organisation and
-- role holds the reader's choice; no row means the design's default (on, weekly). Expand only (NFR-06): a new table.
CREATE TABLE "portal_news_digest" (
	"user_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"role" "role" NOT NULL,
	"enabled" boolean NOT NULL,
	"frequency" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_news_digest_pk" PRIMARY KEY("user_id","org_id","role"),
	CONSTRAINT "portal_news_digest_ck" CHECK ("portal_news_digest"."frequency" in ('immediate','weekly','monthly') and "portal_news_digest"."version">0)
);
--> statement-breakpoint
ALTER TABLE "portal_news_digest" ADD CONSTRAINT "portal_news_digest_user_id_user_accounts_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_news_digest" ADD CONSTRAINT "portal_news_digest_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
