# Tasks

## Active
- [ ] Verify clickStrategy:"native" on the actual YouTube Studio Monetization-radio + modal-Submit flow → [detail](tasks/web-component-click-reliability.md) (B3 follow-up — needs Rikuto to consciously toggle a real video's monetization state, which is the only way to exercise the specific Polymer code path that exhibited the original bug)
- [ ] Lean tools: reach same-origin-only limits — cross-origin iframes, file upload, drag and drop, canvas apps and `data:` / `file:` pages are not operable through `read` / `act` yet
- [ ] Lean tools: Mercari raised Chrome's window once with no tool call in flight; find what the site triggers (suspect a browser-level sign-in prompt)
- [ ] Benchmark: `gitlab-issues` hits GitLab's unauthenticated rate limit after a few runs; space runs out or replace the scenario

