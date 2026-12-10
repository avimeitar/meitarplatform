// Runs once when the server starts: base data (roles, projects), the first administrator, task reminders, the Lead Ads
// safety net, and the WhatsApp broadcasts sender.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { bootstrap } = await import("./lib/bootstrap");
  await bootstrap();
  // reminders for tasks that fall due, to the phones that turned them on
  if (process.env.DATABASE_URL) {
    const { startReminders } = await import("./lib/push");
    startReminders();
    // Facebook and Instagram leads the webhook may have missed (only once a Meta app is set)
    const { startMetaPull } = await import("./lib/metaLeads");
    startMetaPull();
    // broadcasts on the business WhatsApp number go out in the background (only once the number is connected)
    const { startWhatsAppSender } = await import("./lib/whatsapp/broadcast");
    startWhatsAppSender();
    // every client's level, kept up to date
    const { startScoring } = await import("./lib/crm/scoreStore");
    startScoring();
    // automatic WhatsApp messages, alerts and the daily summary, and the stages reported back to Meta
    const { startAutomations } = await import("./lib/automations");
    startAutomations();
  }
}
