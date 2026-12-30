import { Shell } from "@/components/Shell";
import { SetupNotice } from "@/components/SetupNotice";
import { appBaseURL, authConfigured } from "@/lib/auth";
import { shellData } from "@/lib/crm/queries";
import { isManagement, requirePageUser } from "@/lib/session";
import { taxAllowed } from "@/lib/tax";
import { userTheme } from "@/lib/settings";
import { archiveScope } from "@/lib/archiveAccess";
import "./whatsapp/whatsapp.css";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const cfg = authConfigured();
  if (!cfg.ok) return <SetupNotice missing={cfg.missing} />;
  const user = await requirePageUser();
  const [{ counts, projects, people, shift, meetingHost, leadOwner, lists, views }, tax, theme, archive] = await Promise.all([shellData(user), taxAllowed(user), userTheme(user.id), archiveScope(user)]);
  return (
    <Shell user={{ id: user.id, name: user.name, firstName: user.firstName, roleName: user.roleName, permissions: user.permissions, management: isManagement(user), tax, archive: !!archive }} counts={counts} projects={projects} people={people} shift={shift} meetingHost={meetingHost} leadOwner={leadOwner} lists={lists} appUrl={appBaseURL()} views={views} theme={theme}>
      {children}
    </Shell>
  );
}
