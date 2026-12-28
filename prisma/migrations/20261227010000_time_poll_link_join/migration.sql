-- Older editors overloaded FIXED with invitation access. A revision could
-- silently keep the original open setting even when the owner switched it off.
ALTER TABLE "TimePoll" ADD COLUMN "linkJoinOpen" BOOLEAN;
UPDATE "TimePoll"
SET "linkJoinOpen" = CASE
  WHEN "phase" NOT IN ('INVITING', 'CONFIRMED') OR "planningMode" <> 'FIXED' THEN FALSE
  WHEN "invitationVersion" = 1 AND (
    ("collaboration" IS NULL AND "activityTopic" IS NULL)
    OR "collaboration"->>'time' = 'true'
    OR ("collaboration"->>'activity' = 'false' AND "collaboration"->>'location' = 'false')
  ) THEN TRUE
  ELSE NULL
END;
-- Uncertain old invitations keep their seats and calendar entries. An owner
-- must explicitly reopen link joining. Missing fields on new rows fail closed.
ALTER TABLE "TimePoll" ALTER COLUMN "linkJoinOpen" SET DEFAULT FALSE;
