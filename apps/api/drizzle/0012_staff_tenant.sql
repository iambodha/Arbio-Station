ALTER TABLE "auth_user" ADD COLUMN "tenant_id" text;--> statement-breakpoint
-- Every existing staff account was provisioned for the single data-pack deployment: it belongs
-- to the pack's tenant (W1: ten_ + the organisationId hex). New accounts get theirs explicitly.
UPDATE "auth_user" SET "tenant_id" = 'ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f' WHERE "tenant_id" IS NULL AND "staff_id" IS NOT NULL;
