-- Conversations with numbers that aren't clients ("לא משויכים"): sales managers see them and may add them as clients.
-- The system administrators have every permission already; other roles can be given them on the permissions screen.
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.unassigned')
WHERE "key" = 'manager' AND NOT ('whatsapp.unassigned' = ANY("permissions"));
UPDATE "Role" SET "permissions" = array_append("permissions", 'whatsapp.add_lead')
WHERE "key" = 'manager' AND NOT ('whatsapp.add_lead' = ANY("permissions"));
