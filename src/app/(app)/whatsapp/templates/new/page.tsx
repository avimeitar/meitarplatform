import { requirePageUser } from "@/lib/session";
import { LEAD_FIELDS } from "@/lib/whatsapp/templates";
import { TemplateEditor, type EditorTemplate } from "../TemplateEditor";

export const metadata = { title: "תבנית חדשה" };

const NEW_TEMPLATE: EditorTemplate = {
  id: null,
  status: "DRAFT",
  reason: null,
  title: "",
  category: "MARKETING",
  headerKind: "none",
  header: "",
  body: "פרסומת: היי {לקוח}, כאן {מנהל הלקוח} מקבוצת מיתר 👋\n",
  footer: "להסרה מרשימת התפוצה השיבו ״הסר״",
  buttons: [{ kind: "optout", text: "הסרה מהרשימה" }],
  examples: Object.fromEntries(LEAD_FIELDS.map((f) => [f.key, f.example])),
};

export default async function NewTemplatePage() {
  await requirePageUser("whatsapp.templates");
  return <TemplateEditor initial={NEW_TEMPLATE} canEdit />;
}
