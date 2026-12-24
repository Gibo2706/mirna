---
name: mirna-delivery
description: How to verify, branch, commit and open pull requests in the Mirna repository, including several agents working in parallel worktrees. Use before running the checks or browser tests, splitting work across branches, committing, or opening a pull request.
---

# Delivering a change

## Checks

| When                   | Command                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| While working          | `npx vitest run <file>`                                                                         |
| Before every commit    | `npm run public:check && npm run format:check && npm run lint && npm run typecheck && npm test` |
| Before a pull request  | `npm run check`, then `npm run test:e2e`                                                        |
| Sync or Worker changed | also `npm run sync:test:e2e`                                                                    |

`npm run check` runs its steps one after another. While iterating, start lint, typecheck and tests at the same time, each with its own log. When several agents share a machine, cap tests with `npx vitest run --maxWorkers=3`.

Report the command with its result, including failures. "Should pass" is not a result.

## Parallel work

- One branch and one worktree per concern, started from the current `origin/main`. Run `npm ci` in each.
- Two writers never share a file. `src/db/commands.ts`, `src/app/App.tsx`, `src/pages/DashboardPage.tsx` and `src/index.css` are the usual collisions; give each to one branch.
- `npm run test:e2e` claims port 4173 and refuses to reuse a server, so two runs collide. In a worktree, build, start `npm run preview -- --host 127.0.0.1 --port <free port> --strictPort`, and run the tests with `PLAYWRIGHT_BASE_URL=http://127.0.0.1:<free port>`. Build with `VITE_MIRNA_SYNC_ENABLED=false`, as `playwright.config.ts` does.
- Before finishing, merge all sibling branches into a throwaway branch and run the full gate there. Branches that pass alone can fail together.

## Review

Someone who did not write the change reviews it against the request and the invariants, looking for wrong money, lost data and broken flows, not style. Reproduce a finding before fixing it.

## Commit and pull request

- Conventional commits: `feat(transactions): …`, `fix(finance): …`. One concern each. Explain why, not which lines.
- Stage files by name. Check `git status` for generated output first.
- Fill in the pull request template: the visible outcome, the financial and privacy impact, what was run and what was not.
- Do not merge.
