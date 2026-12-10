-- WhatsApp to many clients at once (broadcasts from the business number) is only for the system administrators,
-- who use it for marketing. No other role keeps the permission.
UPDATE "Role" SET "permissions" = array_remove("permissions", 'whatsapp.send') WHERE "locked" = false;

-- Agents write to one client at a time: conversations on the business number, and templates to start them.
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.chat')
WHERE "key" = 'agent' AND NOT ('whatsapp.chat' = ANY("permissions"));
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.templates')
WHERE "key" = 'agent' AND NOT ('whatsapp.templates' = ANY("permissions"));
