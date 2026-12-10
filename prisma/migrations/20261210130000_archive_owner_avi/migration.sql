-- Every client in the archive gets Avi as its client manager (the user with this email).
-- If that user doesn't exist, nothing changes.
UPDATE "ArchiveRecord"
SET "owner" = u."name"
FROM "User" u
WHERE u."email" = 'avi@meitargroup.co.il'
  AND "ArchiveRecord"."kind" = 'lead';
