// A stand-in for Facebook's Graph API, for the campaign screens: an ad account, a page with an Instagram account,
// a city search, picture uploads, building a campaign (form, campaign, ad set, ads), publishing, the numbers, and the
// CRM dataset's events. It keeps every request, so a test can check exactly what was asked of Facebook.
// The creative is refused once when it names an Instagram account, as Facebook does when the account isn't open to
// the ad account, so the fallback is exercised too.
//   Alone, for working on the screens: node tests/e2e/graph-standin.mjs   (then META_GRAPH_URL=http://localhost:4599)
// The dev server must use META_APP_ID equal to this stand-in's (META_APP_ID, default 1234): debug_token says the
// token is the app's own, so every request carries appsecret_proof, as with a real system user token.
import http from "node:http";
import { pathToFileURL } from "node:url";

export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export async function startGraph(port = Number(process.env.GRAPH_PORT || 4599), appId = process.env.META_APP_ID || "1234") {
  const IMG = `http://localhost:${port}/img.png`;
  const seen = [];
  // new ids each run, so the test can run again on the same database
  const RUN = String(Date.now()).slice(-8);
  const camp = { id: `12033${RUN}01`, status: "PAUSED", daily_budget: "0", name: "" };
  const ids = { form: `80${RUN}`, adset: `12033${RUN}02`, creative: `12033${RUN}03`, ad: `12033${RUN}04` };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());

  const graph = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/img.png") {
        res.writeHead(200, { "content-type": "image/png" });
        return res.end(PNG);
      }
      const raw = Buffer.concat(chunks);
      const type = req.headers["content-type"] || "";
      const params = Object.fromEntries(url.searchParams);
      if (type.includes("application/x-www-form-urlencoded")) Object.assign(params, Object.fromEntries(new URLSearchParams(raw.toString("utf8"))));
      if (type.includes("multipart/form-data")) Object.assign(params, { multipart: true, bytes: raw.length, proof: raw.includes("appsecret_proof") });
      const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
      seen.push({ method: req.method, path, params });
      const send = (body, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const fail = (message, code = 100) => send({ error: { message, type: "OAuthException", code, fbtrace_id: "E2E-TRACE" } }, 400);
      // everything but debug_token (asked with the app's own token) carries the token's proof
      if (path !== "debug_token" && params.access_token && !params.appsecret_proof && !params.proof) return fail("appsecret_proof is required", 100);
      const fields = params.fields || "";
      switch (`${req.method} ${path}`) {
        case "GET debug_token":
          return send({
            data: {
              is_valid: true,
              app_id: appId,
              type: "SYSTEM_USER",
              user_id: "10001",
              scopes: ["ads_management", "ads_read", "business_management", "pages_show_list", "pages_read_engagement", "pages_manage_ads", "pages_manage_metadata", "leads_retrieval"],
            },
          });
        case "GET me":
          return send({ id: "10001", name: "משתמש מערכת מיתר" });
        case "GET me/adaccounts":
          return send({ data: [{ id: "act_101", name: "מיתר - מודעות", currency: "ILS", timezone_name: "Asia/Jerusalem", account_status: 1, business: { id: "5", name: "מיתר" } }] });
        case "GET me/accounts":
          return send({ data: [{ id: "7001", name: "מיתר נדל״ן" }] });
        case "GET 7001":
          if (fields.includes("access_token")) return send({ id: "7001", name: "מיתר נדל״ן", access_token: "PAGE-7001-TOKEN" });
          if (fields.includes("leadgen_tos_accepted")) return send({ id: "7001", leadgen_tos_accepted: true });
          if (fields.includes("instagram_business_account")) return send({ id: "7001", instagram_business_account: { id: "17841400000000001", username: "meitar.nadlan" } });
          return send({ id: "7001", name: "מיתר נדל״ן" });
        case "GET 7001/leadgen_forms":
          return send({ data: [{ id: "8001", name: "טופס קיים", status: "ACTIVE" }] });
        case "POST 7001/leadgen_forms":
          return send({ id: ids.form });
        case "POST 7001/subscribed_apps":
          return send({ success: true });
        case "GET search":
          return send({ data: (params.q || "").includes("רענ") ? [{ key: "2459133", name: "רעננה", type: "city", region: "מחוז המרכז", country_code: "IL" }] : [] });
        case "POST act_101/adimages":
          return send({ images: { "pic.png": { hash: "0123456789abcdef0123456789abcdef", url: IMG } } });
        case "POST act_101/campaigns":
          Object.assign(camp, { status: params.status, daily_budget: params.daily_budget, name: params.name });
          return send({ id: camp.id });
        case "GET act_101/campaigns":
          return send({ data: camp.name ? [{ id: camp.id, name: camp.name, objective: "OUTCOME_LEADS", status: camp.status, effective_status: camp.status, daily_budget: camp.daily_budget, created_time: new Date().toISOString() }] : [] });
        case "POST act_101/adsets":
          return send({ id: ids.adset });
        case "POST act_101/adcreatives":
          // the page's Instagram account is not open to this ad account: the ads go without it
          if ((params.object_story_spec || "").includes("instagram_user_id")) return fail("Param instagram_user_id must be a valid Instagram account id", 100);
          return send({ id: ids.creative });
        case "POST act_101/ads":
          return send({ id: ids.ad });
        case "GET act_101/ads":
          return send({ data: camp.name ? [{ id: ids.ad, name: `${camp.name} | מודעה`, campaign_id: camp.id, adset_id: ids.adset, status: "ACTIVE", effective_status: camp.status === "ACTIVE" ? "ACTIVE" : "CAMPAIGN_PAUSED", creative: { id: ids.creative, image_url: IMG, body: "דירות 4-5 חדרים ברעננה", title: "מטרו רעננה" } }] : [] });
        case "GET act_101/insights":
          return send({ data: camp.name ? [{ ad_id: ids.ad, campaign_id: camp.id, date_start: today, spend: "123.45", impressions: "4000", clicks: "52", actions: [{ action_type: "lead", value: "4" }] }] : [] });
        case `POST ${camp.id}`:
          if (params.status) camp.status = params.status;
          if (params.daily_budget) camp.daily_budget = params.daily_budget;
          return send({ success: true });
        case `GET ${camp.id}`:
          return send({ id: camp.id, status: camp.status, effective_status: camp.status === "ACTIVE" ? "IN_PROCESS" : camp.status });
        case `DELETE ${camp.id}`:
          return send({ success: true });
        case "GET 9900001":
          return send({ id: "9900001", name: "מיתר CRM" });
        case "POST 9900001/events":
          return send({ events_received: JSON.parse(params.data || "[]").length, fbtrace_id: "E2E-EVENTS" });
        default:
          return fail(`unknown ${req.method} ${path}`);
      }
    });
  });
  await new Promise((r) => graph.listen(port, r));
  const asked = (method, path) => seen.filter((s) => s.method === method && s.path === path);
  return { seen, asked, camp, ids, RUN, close: () => graph.close() };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.GRAPH_PORT || 4599);
  const g = await startGraph(port);
  console.log(`Graph API stand-in on http://localhost:${port} (Ctrl+C to stop)`);
  process.on("SIGINT", () => {
    g.close();
    process.exit(0);
  });
}
