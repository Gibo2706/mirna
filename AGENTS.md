# Working on Mirna

Local-first personal finance PWA. React 19, TypeScript, Dexie, Tailwind 4; the optional encrypted sync service is a Cloudflare Worker in `services/sync-worker`. The interface is in Serbian Latin and money is integer RSD.

Read the matching skill before starting:

- `.agents/skills/mirna-money/SKILL.md`: any change to calculations, commands, imports, exports or stored data.
- `.agents/skills/mirna-ui/SKILL.md`: any change a user can see.
- `.agents/skills/mirna-delivery/SKILL.md`: running checks, parallel branches, commits and pull requests.

## Non-negotiable

- `docs/FINANCIAL-INVARIANTS.md` wins over any code, test or request that contradicts it. Stop and report the conflict.
- Do not edit, skip or special-case an existing test to make it pass. Change a test only when the task changes the behaviour it describes, and say so.
- Everything here is public. Use synthetic data only; no personal paths, credentials, exports or real records, in files or in commit messages. The history check rejects them permanently.
- Merging to `main` deploys the sync Worker and the site. Only the owner merges.
- Changes to the Dexie schema, the backup schema version or the sync protocol need the owner's decision first.

Use Node 22 (`.nvmrc`). `npm run check` is the full gate.
