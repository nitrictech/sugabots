/**
 * The HTML page Researcher makes in the showcase: a one-page comparison of
 * three Postgres job queues. Colored with the app's CSS variables and with a
 * transparent background, as the file tool asks of a bot's pages.
 */
export const QUEUE_REPORT_TITLE = "Postgres job queues for exports";

export const QUEUE_REPORT = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; padding: clamp(12px, 4vw, 24px); background: transparent; overflow-wrap: anywhere; color: var(--body-foreground); font: 15px/1.55 var(--font-sans); }
  h1 { margin: 0 0 4px; color: var(--foreground); font-size: 22px; letter-spacing: -0.01em; }
  .lede { margin: 0 0 20px; color: var(--muted-foreground); }
  .pick { display: flex; gap: 12px; align-items: flex-start; padding: 14px 16px; margin-bottom: 20px; border-radius: 12px; background: var(--chip); }
  .pick strong { color: var(--foreground); }
  .badge { flex: none; padding: 2px 8px; border-radius: 6px; background: var(--primary); color: var(--primary-foreground); font-size: 12px; font-weight: 600; }
  .table { overflow-x: auto; border: 1px solid var(--border); border-radius: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { padding: 10px 14px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--border); }
  thead th { color: var(--muted-foreground); font-weight: 500; font-size: 13px; }
  tbody th { color: var(--foreground); font-weight: 600; white-space: nowrap; }
  tbody tr:last-child th, tbody tr:last-child td { border-bottom: 0; }
  .yes { color: var(--success-text); }
  .no { color: var(--subtle-foreground); }
  h2 { margin: 24px 0 8px; color: var(--foreground); font-size: 16px; }
  ul { margin: 0; padding-left: 20px; }
  li { margin: 4px 0; }
  code { font: 13px var(--font-mono); background: var(--chip); padding: 1px 5px; border-radius: 5px; }
  @media (max-width: 38rem) {
    .pick { flex-direction: column; gap: 6px; padding: 12px; }
    .table { border: 0; border-radius: 0; }
    table, tbody { display: block; }
    /* Keep the column headers for screen readers. Each value repeats its queue on the left. */
    thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    tbody tr { display: block; padding: 12px 0; border-top: 1px solid var(--border); }
    tbody th, tbody td { padding: 0; border: 0; }
    tbody th { display: block; margin-bottom: 6px; white-space: normal; }
    tbody td { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 12px; padding: 4px 0; }
    td::before { color: var(--muted-foreground); font-size: 13px; }
    td:nth-child(2)::before { content: "Graphile Worker" / ""; }
    td:nth-child(3)::before { content: "pg-boss" / ""; }
    td:nth-child(4)::before { content: "pgmq" / ""; }
  }
</style>
</head>
<body>
  <h1>Postgres job queues for exports</h1>
  <p class="lede">Three ways to move the export job off cron and onto a queue in the database we already run.</p>

  <div class="pick">
    <span class="badge">Pick</span>
    <span><strong>Graphile Worker.</strong> It wakes on <code>LISTEN/NOTIFY</code> instead of polling, has cron built in, and retries with backoff, so it covers the export job with no new infrastructure.</span>
  </div>

  <div class="table">
    <table aria-label="Queue comparison">
      <thead>
        <tr><th scope="col">Feature</th><th scope="col">Graphile Worker</th><th scope="col">pg-boss</th><th scope="col">pgmq</th></tr>
      </thead>
      <tbody>
        <tr><th scope="row">Runs as</th><td>Node library</td><td>Node library</td><td>Postgres extension</td></tr>
        <tr><th scope="row">Picks up new jobs</th><td>LISTEN/NOTIFY</td><td>Polling</td><td>Polling, from any language</td></tr>
        <tr><th scope="row">Scheduled jobs</th><td class="yes">Built-in crontab</td><td class="yes">Built-in cron</td><td class="no">Needs pg_cron</td></tr>
        <tr><th scope="row">Retries and backoff</th><td class="yes">Built in</td><td class="yes">Built in</td><td class="no">Visibility timeout only</td></tr>
        <tr><th scope="row">Fits the export job</th><td class="yes">Yes</td><td class="yes">Yes</td><td class="no">Needs more around it</td></tr>
      </tbody>
    </table>
  </div>

  <h2>Next steps</h2>
  <ul>
    <li>Move <code>ExportJob</code> into a Graphile Worker task, keeping its retries at 5.</li>
    <li>Replace the nightly cron entry with a crontab line in the worker.</li>
    <li>Give each export a timeout, as Code Reviewer flagged on #482.</li>
  </ul>
</body>
</html>
`;
