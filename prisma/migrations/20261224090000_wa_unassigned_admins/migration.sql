-- The business number is also a private WhatsApp (it works in the phone app too), so conversations with numbers that
-- aren't clients are for the system administrators only. Any other role can still be given them on the permissions screen.
UPDATE "Role" SET "permissions" = array_remove(array_remove("permissions", 'whatsapp.unassigned'), 'whatsapp.add_lead')
WHERE "key" = 'manager';
