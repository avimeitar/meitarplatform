/**
 * The script that goes in the Google Sheet (Extensions → Apps Script): every five minutes it sends the rows added
 * since last time to the tax refunds. The sheet stays private; nothing in Google has to be opened to anyone.
 */
export function sheetScript(url: string, sheetName = ""): string {
  return `// מיתר · החזרי מס: שולח לכאן כל שורה חדשה בגיליון, כל 5 דקות.
// אחרי ההדבקה: שומרים, בוחרים למעלה את setup ולוחצים Run (הפעלה) פעם אחת, ומאשרים את ההרשאות.
const CRM_URL = ${JSON.stringify(url + (url.includes("?") ? "&" : "?") + "from=sheet")};
const SHEET_NAME = ${JSON.stringify(sheetName)}; // שם הלשונית עם הלידים. ריק = הלשונית הראשונה

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("sendNewRows").timeBased().everyMinutes(5).create();
  sendNewRows();
}

function sendNewRows() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = SHEET_NAME ? book.getSheetByName(SHEET_NAME) : book.getSheets()[0];
  if (!sheet) throw new Error("לא נמצאה לשונית בשם " + SHEET_NAME);
  const props = PropertiesService.getScriptProperties();
  const done = Number(props.getProperty("sentUpTo") || 1); // the first row is the column names
  const last = sheet.getLastRow();
  if (last <= done) return;
  const cols = sheet.getLastColumn();
  const head = sheet.getRange(1, 1, 1, cols).getValues()[0];
  const rows = sheet.getRange(done + 1, 1, last - done, cols).getValues();
  let sent = done;
  for (let i = 0; i < rows.length; i++) {
    const body = {};
    let any = false;
    head.forEach(function (h, j) {
      const v = rows[i][j];
      const text = v instanceof Date ? v.toISOString() : String(v === null || v === undefined ? "" : v).trim();
      if (text) any = true;
      body[String(h || "col" + j)] = text;
    });
    if (any) {
      const res = UrlFetchApp.fetch(CRM_URL, { method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true });
      const code = res.getResponseCode();
      // the system is not answering, or the address changed: stop here and try these rows again next time
      if (code >= 500 || code === 429 || code === 401) break;
    }
    sent = done + i + 1;
  }
  props.setProperty("sentUpTo", String(sent));
}

// לשלוח שוב את כל הגיליון מההתחלה (מי שכבר נמצא במערכת לא ייפתח פעמיים)
function resendAll() {
  PropertiesService.getScriptProperties().deleteProperty("sentUpTo");
  sendNewRows();
}
`;
}
