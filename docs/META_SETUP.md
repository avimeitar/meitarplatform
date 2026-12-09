# Facebook & Instagram Lead Ads: connecting the CRM directly to Meta

The CRM receives leads straight from Lead Ads forms, with no Make or Zapier:
- **Meitar's own pages:** a system administrator connects them once from the CRM.
- **Lead suppliers with their own pages and ad accounts:** the CRM creates a personal link per supplier. The supplier opens it, signs in with Facebook and picks their page. From then on their leads arrive by themselves, with the supplier's source and project.

On Meta's side this needs a **Meta developer app**. The prompt below is written for a Claude agent working in the browser (Claude in Chrome), with the person sitting next to it.

The same app is also used for **campaigns**: building and running Meitar's lead campaigns from the CRM, and sending the results of handling each lead back to Meta. That is [part 2](#part-2-campaigns-and-the-results-of-handling-leads-back-to-meta), after the leads setup.

---

## Prompt for the browser agent (copy everything below)

You are setting up a Meta developer app so that Meitar Group's CRM (https://crm.meitargroup.co.il) receives leads from Facebook and Instagram Lead Ads directly. Work in the open browser tabs; I am signed in to Facebook (as an admin of Meitar's page and Business portfolio), to Railway, and to the CRM as a system administrator.

**Rules**
- Never write the App Secret, passwords or codes in the chat or in any note. Copy the App Secret from Meta straight into Railway's variable field, and nothing else.
- When Meta asks for my password, a 2-factor code, identity or business documents, stop and ask me to do that step.
- Don't change anything else in Meta, Railway or the CRM beyond these steps. If a screen looks different from what's described, choose the closest option and tell me what you chose.
- At the end, report what you did in each step, and anything that failed with its exact error text.

**Values you will need.** They are all on the CRM screen https://crm.meitargroup.co.il/intake, in the section "פייסבוק ואינסטגרם", under "הערכים שמוגדרים באפליקציה של Meta" (each has a copy button):
- Webhook Callback URL: `https://crm.meitargroup.co.il/api/meta/webhook`
- Webhook Verify token: copy it from that screen (a 32-character code)
- Valid OAuth Redirect URI: `https://crm.meitargroup.co.il/api/meta/callback`
- App domain: `crm.meitargroup.co.il`
- Privacy Policy URL: `https://crm.meitargroup.co.il/privacy`
- User data deletion (instructions URL): `https://crm.meitargroup.co.il/data-deletion`

**Step 1: create the app**
1. Go to https://developers.facebook.com/apps and click "Create app".
2. App name: `Meitar CRM`. Contact email: mine.
3. Use case: "Capture & manage ad leads with Marketing API". If it isn't offered, choose "Other", then app type "Business".
4. Business portfolio: Meitar's.
5. Create the app.

**Step 2: basic settings** (App settings → Basic)
1. App domains: `crm.meitargroup.co.il`.
2. Privacy Policy URL and User data deletion (Data deletion instructions URL): the values above.
3. Category: Business and Pages.
4. Save changes.

**Step 3: Facebook Login for Business**
1. Add the product "Facebook Login for Business". If the app only offers "Facebook Login", use that one.
2. In its Settings:
   - Valid OAuth Redirect URIs: the Redirect URI above.
   - Client OAuth login, Web OAuth login and Enforce HTTPS: on.
3. Save.
4. Facebook Login for Business only: under "Configurations", create a configuration:
   - Name: `Meitar CRM leads`
   - Access token: "User access token"
   - Assets: Pages
   - Permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads`, `leads_retrieval`
5. Create it and note its **Configuration ID**. It isn't secret; I'll need it in step 5.

**Step 4: the webhook**
1. Open Webhooks in the app (under the use case's settings, or Products → Webhooks).
2. Object: **Page** → "Subscribe to this object".
3. Callback URL and Verify token: the values above. Click "Verify and save". It must succeed: the CRM answers Meta's check.
4. In the Page fields, find **leadgen** and click Subscribe.

**Step 5: Railway variables**
1. Go to https://railway.com, open Meitar's project, then the web service (not Postgres), then Variables.
2. Add these variables:
   - `META_APP_ID`: the App ID (App settings → Basic).
   - `META_APP_SECRET`: the App Secret (App settings → Basic → Show). Meta may ask for my password; ask me to type it. Copy the value straight into the variable, and don't show or repeat it.
   - `META_LOGIN_CONFIG_ID`: the Configuration ID from step 3. Skip this one if there was no Login for Business configuration.
3. Check that `BETTER_AUTH_URL` is `https://crm.meitargroup.co.il`. If it isn't, tell me before changing it.
4. Apply the changes (Deploy) and wait until the deployment finishes.

**Step 6: publish the app**
1. In the app dashboard, switch it from Development to **Live** (Publish).
2. If Meta asks for anything first (privacy URL, category, icon, business verification), tell me what it asks for.

**Step 7: leads access in the Business portfolio**
1. Go to https://business.facebook.com/settings, then Integrations, then **Leads access**.
2. Choose Meitar's page. Under "CRMs", assign the app `Meitar CRM`.
3. If leads access is limited to specific people, make sure I am on the list.

**Step 8: connect the page in the CRM**
1. Go to https://crm.meitargroup.co.il/intake. In the section "פייסבוק ואינסטגרם", click "חיבור לפייסבוק".
2. In Facebook's window, choose Meitar's page(s) and allow everything asked.
3. Back in the CRM, a green message should say the connection succeeded, and the page should be listed.
4. If the page shows a red message, copy its text into your report.

**Step 9: test**
1. Open https://developers.facebook.com/tools/lead-ads-testing.
2. Choose Meitar's page and a form, and click "Create lead". If there is an old test lead, delete it first.
3. Within a minute the test lead should appear in the CRM's clients list (https://crm.meitargroup.co.il/leads) with source פייסבוק.
4. In the CRM, under the page, each form is listed. Tell me the form names, so I can choose each form's project.
5. Click "משיכת לידים מ-90 הימים האחרונים" to bring in leads that came in before the connection.

**Step 10: only if real leads don't arrive, or for lead suppliers' pages**
Pages of lead suppliers (people who are not users of our app), and in some accounts real leads from our own page too, need **Advanced Access** from Meta's review.
1. App Review → Permissions and features: request Advanced Access for `leads_retrieval`, `pages_manage_ads`, `pages_manage_metadata`, `pages_read_engagement`, `pages_show_list`.
2. Use-case description: "Meitar Group's CRM receives leads from Facebook and Instagram Lead Ads forms on pages that Meitar Group or its lead suppliers manage. A page admin connects the page once with Facebook Login; new leads arrive through the leadgen webhook and are read with leads_retrieval, only to contact the people who asked about Meitar's real-estate projects."
3. Meta asks for a screen recording. It should show:
   - signing in to the CRM,
   - "חיבור לפייסבוק",
   - choosing a page,
   - a test lead arriving in the clients list.
   Ask me to record it, or record it if you can.
4. Business verification (https://business.facebook.com → Security center): ask me for the company documents.
5. Submit, and tell me the status.

---

## After the setup

- **Choose a project per form:** קליטת לידים → פייסבוק ואינסטגרם → the "לאיזה פרויקט" select next to each form.
- **A lead supplier:** "קישור חיבור לספק" → supplier name, source, project → send the link by WhatsApp or email. The link is valid for 30 days and can be cancelled.
- **Safety net:** every 10 minutes the CRM also checks each connected page for leads the webhook missed. A lead is never taken twice.
- **Disconnecting a page:** "ניתוק" next to the page.

---

# Part 2: campaigns, and the results of handling leads back to Meta

Under **שיווק → קמפיינים**, the CRM builds Meta lead campaigns from start to finish, runs them, and tells Meta what happened to each lead. It needs part 1 first: the leads of these campaigns come in through the page connection.

- **Building:** a wizard of six steps (basics, lead form, audience, budget, ads, summary). The CRM creates the lead form on the page, then the campaign, the ad set and the ads in the ad account. Everything is created **paused**: nothing spends until someone clicks "לפרסם".
- **Running:** publishing, pausing, changing the daily budget and ending a campaign are all done from the CRM. Spend, impressions, clicks and Meta's lead count are synced every hour, next to what only the CRM knows: the leads that came in, meetings scheduled and held, deals, and what each held meeting cost.
- **The leads** come in through the webhook of part 1, straight into the campaign's project, with the campaign and the ad written on the inquiry.
- **Results back to Meta (the Conversions API for CRM):** whenever a lead from a Facebook or Instagram form moves forward, the CRM sends Meta the stage it reached, by the lead's Meta id. A campaign that optimizes for **conversion leads** ("לידים שמגיעים לפגישות" in the wizard) then looks for more people like the leads who got to meetings.

| The client's status in the CRM | The event Meta gets |
|---|---|
| a new lead from the form | `Lead` |
| בתהליך | `Contacted` |
| אין מענה | `No Answer` |
| נקבעה פגישה, or נקבעה מחדש | `Meeting Scheduled` |
| התקיימה פגישה | `Meeting Held` |
| המשך טיפול לאחר פגישה | `Negotiation` |
| נחתמה עסקה | `Deal Won` |
| לא רלוונטי | `Disqualified`, or `Junk Lead` when the reason is marked as "not a real lead" in רשימות והגדרות |

- Each stage of a lead is sent once. A stage that was skipped is sent too: a held meeting means a meeting was scheduled.
- A change waits two and a half minutes from when it is saved before it is sent, so the "ביטול" that follows every change (for two minutes) also takes it back. That holds for changes to many clients at once too.
- What is sent: the Meta lead id, the event and its time, and the phone and email hashed (SHA-256). No names, notes, calls or messages. The privacy policy (`/privacy`) says so.
- Meta accepts events up to 7 days old; anything older is dropped. Until then nothing is given up:
  - Facebook not answering: each event is tried again later, with growing waits.
  - The token, its permissions or the dataset refused (an expired connection, a wrong dataset ID, a dataset not shared with the system user): sending stops for 15 minutes at a time and the settings say why. Saving the settings or connecting the ad account again resumes it at once.
  - Only an event Meta refuses for itself fails. It is listed under "אירועים שנכשלו" in the settings.
- Each event carries an id made of the lead and the stage, so an event that reaches Meta twice is counted once.
- A client who was already in the CRM and then filled a form: only the stages beyond the one they had already reached are sent.

## Prompt for the browser agent: campaigns (copy everything below)

You are connecting Meitar Group's CRM (https://crm.meitargroup.co.il) to Meitar's Meta ad account, so the CRM can build and run lead campaigns and send the results of handling each lead back to Meta. Part 1 (the Meta app `Meitar CRM`, its webhook, and Meitar's page connected in the CRM) is already done. Work in the open browser tabs; I am signed in to Facebook (as an admin of Meitar's Business portfolio, ad account and page) and to the CRM as a system administrator.

**Rules**
- Never write the access token, passwords or codes in the chat or in any note. Copy the token from Meta straight into the CRM's token field, and nothing else.
- When Meta asks for my password, a 2-factor code, identity or business documents, stop and ask me to do that step.
- Don't create campaigns, change budgets or touch existing ads, campaigns or pixels. If a screen looks different from what's described, choose the closest option and tell me what you chose.
- At the end, report what you did in each step, and anything that failed with its exact error text.

**Step 1: the app can manage ads**
1. Go to https://developers.facebook.com/apps and open the app `Meitar CRM`.
2. Add the use case "Create & manage ads with Marketing API". In an older dashboard: Add product → **Marketing API**.
3. Check that the app belongs to Meitar's Business portfolio (App settings → Basic → Business portfolio). If it doesn't, tell me; don't change it.

**Step 2: a system user and its token**
1. Go to https://business.facebook.com/settings, then Users → **System users** → Add. Name: `Meitar CRM`. Role: **Admin**.
2. "Assign assets" for this system user:
   - Ad accounts: Meitar's ad account, **Full control** (manage campaigns).
   - Pages: Meitar's page, **Full control**.
3. Go to Accounts → Apps, and check that `Meitar CRM` is listed. If it isn't, tell me.
4. Back on the system user: **Generate new token**. App: `Meitar CRM`. Token expiration: **Never**. Permissions: `ads_management`, `ads_read`, `business_management`, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads`, `pages_manage_metadata`, `leads_retrieval`. Generate.
5. In the CRM, open https://crm.meitargroup.co.il/campaigns/settings. Under "טוקן של משתמש מערכת", paste the token into the field and click "חיבור". Don't show or repeat it.
6. The screen should now list Meitar's ad account as "פעיל". If there is more than one ad account, tell me their names; I'll choose where new campaigns are built ("לבנות כאן קמפיינים חדשים").

**Step 3: the CRM dataset**
1. Go to https://business.facebook.com/events_manager2 → **Connect data sources** → **CRM**. Name: `Meitar CRM`. If it asks how to connect, choose the **Conversions API** set up manually, not a partner integration.
2. Note the new dataset's ID (the dataset's Settings tab). It isn't secret.
3. In https://business.facebook.com/settings → Data sources → **Datasets** → `Meitar CRM`:
   - Assign the system user `Meitar CRM` (Full control / manage).
   - Connect it to Meitar's ad account (Connected assets → Add assets).
4. In the CRM settings, section "שליחת תוצאות הטיפול לפייסבוק":
   - Paste the dataset ID.
   - Leave "טוקן של מערך הנתונים" empty: the system user's token from step 2 is used.
   - Turn on "לשלוח את תוצאות הטיפול לפייסבוק" and click "שמירה".
   - The screen should show the dataset's name. A red message instead: copy its text into your report.

**Step 4: a test event**
1. In Events Manager, open the dataset `Meitar CRM` → **Test events**, and copy the test code shown there (like `TEST12345`).
2. In the CRM settings, under "אירוע בדיקה", paste the code and click "שליחת אירוע בדיקה".
3. Within a minute a `Lead` event should appear in Test events. Tell me if it did.

**Step 5: tell me where things stand**
- Which ad account(s) the CRM lists, and their status.
- Whether the test event arrived.
- Anything Meta showed about the dataset: warnings, or a "Conversion leads" / CRM funnel setup it suggests.

---

## After the setup: campaigns

- **Who can use it:** system administrators. The permission "קמפיינים בפייסבוק ובאינסטגרם" (הרשאות screen) can be given to other roles.
- **A new campaign:** קמפיינים → "קמפיין חדש". The six steps are kept in the browser until the campaign is built, so a page refresh doesn't lose them. The summary step says exactly what will be built; "בניית הקמפיין" builds it paused, and "לפרסם" on the campaign's page starts it. Meta reviews new ads, usually within a day.
- **The budget is the campaign's** (Advantage campaign budget), per day. On a given day Meta may spend up to 75% more, and over a week no more than the budget on average.
- **Choosing "לידים שמגיעים לפגישות" (conversion leads):** it needs the dataset of step 3 and real events going to it. In Events Manager, the dataset's CRM funnel shows the stages Meta received; choose the stage to optimize for there (for example `Meeting Scheduled`). Meta needs enough leads and stages before this works well; until then, build campaigns with "כמה שיותר לידים". The stages are sent either way.
- **The numbers:** every hour, and on "עדכון מפייסבוק". "פייסבוק ספרו" is Meta's lead count; "לידים שנכנסו" counts what actually came into the CRM. The cost per lead and per held meeting are by the CRM's numbers.
- **A system user's token doesn't expire.** A connection made with "התחברות עם פייסבוק" lasts about 60 days; the settings show when, and it can be renewed there. Facebook Login for Business can also get its own configuration for ads (Assets: ad accounts and pages; the permissions of step 2): put its ID in `META_ADS_CONFIG_ID`.

## Working on the campaign screens locally

A stand-in for Meta's Graph API answers on this machine, with an ad account, a page with Instagram, a city search, uploads, building, publishing, insights and the dataset:

```bash
META_APP_ID=1234 node tests/e2e/graph-standin.mjs
```

Then run the CRM with `META_APP_ID=1234 META_APP_SECRET=anything META_GRAPH_URL=http://localhost:4599 npm run dev`. `META_GRAPH_URL` only takes effect for `http://localhost` or `http://127.0.0.1`; in production it is ignored. Connect with any made-up token of 20 letters or digits or more.

The end-to-end check runs the whole flow in a real browser against the stand-in (it starts its own, so stop the one above first): connecting, the dataset and a test event, the six steps, building (with each request to Meta checked), publishing, the budget, the list and the phone layout:

```bash
DEVLOG=/path/to/dev.log META_APP_ID=1234 npm run e2e:campaigns
```

`DEVLOG` is the dev server's log, where the sign-in codes are written (`ALLOW_CONSOLE_OTP=1`). The admin's phone and password are `ADMIN_PHONE` and `ADMIN_PASS`.
