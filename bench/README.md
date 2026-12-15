# Agent benchmark

Measures what a user of this extension actually pays for: how long a real model
takes to finish a browser task through the MCP tools, and how many tokens it
spends. Tool latency alone is not the metric. In the baseline a 44 s task spent
1 s inside tools and the rest in model turns.

## Run it

```bash
npm run dev:verify -- --no-e2e                                         # build, start the dev Chrome
npm run bench -- --arms classic,lean --models sonnet --reps 5 --name my-run
npm run bench:report -- bench/results/my-run.jsonl
node bench/trace.mjs bench/results/my-run.trace.ndjson wizard lean 1   # read one run turn by turn
```

`--arms` are tool surfaces (the server's `YOLO_TOOLSET`); the first is the
baseline. `--scenarios a,b` runs a subset, `--set holdout` runs the sites that
were kept out of tool tuning, and `--background` opens each task in a tab that
is not the visible one (how it runs while you work elsewhere). Each run costs real model usage:
one full pass over all scenarios is roughly $1 on Sonnet with the classic tools.

## What one run is

1. Reset the fixture server, or clear the real site's storage and cookies.
2. Open the scenario's start URL in a fresh foreground tab of the dev Chrome.
3. Start `claude -p` with only this repo's MCP server attached: no user
   settings, no CLAUDE.md, no built-in tools, a fixed system prompt.
4. Record wall time, time inside tools, turns, tokens, cost, and every call.
5. Decide success by machine: the fixture server's recorded state, the final
   URL, live ground truth from the site's API, or DOM state read at the end.

Arms are interleaved inside each repetition, so drift in a real site or in
model latency hits every arm alike. The report takes medians over successful
runs only and prints the success rate next to them.

The safety overlay is switched off for the run and restored afterwards: an
unattended run cannot answer it.

## Scenarios

Local fixtures (`bench/fixtures`, deterministic):

| id | what it exercises |
| --- | --- |
| `wizard` | 3-step form: native select, custom combobox, date, conditional fields, validation |
| `shop` | pushState SPA: search, variants, cart, coupon, checkout form |
| `admin` | server-rendered pages: 500-row table, search, pagination, edit form |

Real sites (`bench/scenarios/real*.mjs`). All are public and need no login.
Tasks only search, filter, configure or read; the one form submission goes to
httpbin.org, a public echo service.

| id | site | what it exercises |
| --- | --- | --- |
| `books` | books.toscrape.com | category → detail → pagination |
| `httpbin-form` | httpbin.org | plain HTML form |
| `wikipedia` | en.wikipedia.org | site search, a page with 2,000+ links |
| `yahoo-transit` | transit.yahoo.co.jp | suggest dropdowns, date/time selects, ad-heavy results |
| `airbnb-filters` | airbnb.jp | React SPA: range calendar, guest counters, filter modal |
| `gitlab-issues` | gitlab.com | Vue app: token-based filter bar, sort popover |
| `grafana-variables` | play.grafana.org | React SPA: command palette, multi-select variables, time picker |
| `aws-calculator` | calculator.aws | multi-step configurator, grouped selects |
| `ag-grid-demo` | ag-grid.com | virtualized 10k × 100 grid, set filter, header sort |

Tasks on the dynamic sites carry one extra rule: use the page's own controls,
do not build a results URL. Without it a model skips the widgets by guessing
query parameters, which a logged-in business app never allows; a run that
navigates by URL fails.

Held-out sites (`bench/scenarios/holdout.mjs`, `--set holdout`): Mercari,
SUUMO, Plausible, Google Flights, Our World in Data. They were chosen and
written without looking at the lean tools, and the tools are not to be tuned
against them. If you do tune against one, move it to the main set.

Real sites change. Their checks compare against values read live at check
time, so a price or a result count may move without breaking the scenario.
A site redesign can still break one; rerun the baseline arm when comparing.

## Adding a scenario

Add an object to `bench/scenarios/real-dynamic.mjs` (or `local.mjs` with a
fixture): `id`, `title`, `startUrl`, `prompt`, `check()`, and optionally
`probe` (a JS expression evaluated in the tab after the run), `resetOrigins`,
`uiOnly: true`, `siteDown()` to mark runs where the site itself failed, and
`guard: true` to block form submission on the start page.
