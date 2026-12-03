# Security demo: typed-input attacks (one page)

Run these live as the General Manager (web). Automated proof: `npm test` in `backend`, file
`test/panelAttacks.test.js` (all pass).

| # | Attack | Type this | Where | What the panel sees |
| --- | --- | --- | --- | --- |
| 1 | Script tag | `<ScRIPt>alert(1)</ScRIPt>` | Project name, then save | Saved. The name shows as **plain text** in the project list, the project page, the bell notification and the PDF report. No pop-up ever appears. |
| 2 | Same, in a ticket | Same text as the request subject | New request (PM or Site Manager) | Plain text in the queue and on the card. |
| 3 | Long paste | Paste 4,000 characters (copy a long paragraph repeatedly) | Client name | The field stops at 150 characters while typing. Sending it straight to the API gets: *Client name must be 150 characters or fewer*. |
| 4 | Blank value | Press the space bar 10 times | Project name | *Project name is required*: spaces are not a name. |
| 5 | Repeated spaces | `Juan          Cruz` (10 spaces) | Project name or client name | Saved as `Juan Cruz`. |
| 6 | SQL injection | `' OR 1=1 --` | Login: "Email or username" field, any password | The normal red message *Invalid email, username or password*. Same message and same response time as a wrong password. |
| 7 | SQL in a field | `'; DROP TABLE users; --` | Any name field | Saved as harmless text. Every query uses parameters, so typed text is never part of the SQL. |

## Why they fail

- **Script / HTML:** the web and phone apps draw typed text as text (no `innerHTML` anywhere,
  checked by a test), and PDF reports are drawn text, not HTML.
- **Long and blank input:** one server rule (`inputRules.text`) trims, drops control characters,
  collapses spaces, refuses blank and over-length values. The limits equal the database
  columns. The web and phone apps only warn earlier; the server decides.
- **SQL:** all database calls pass values as parameters (`$1`, `$2`).

## If asked

- "Spreadsheet formula injection (`=CMD(...)`)?" There is no CSV or Excel export; reports are PDF.
- "Can someone skip the web form?" Yes, by calling the API directly, which is why the checks
  live on the server (demo 3 and 4 show the server's own message).
