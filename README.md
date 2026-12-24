# CheersAI

Social media tool for hospitality venues: write a post once, schedule it for Facebook, Instagram, LinkedIn, Pinterest and Google, and run paid Meta campaigns. Next.js, TypeScript, Tailwind CSS, Supabase and Vercel.

## Run it

Needs Node 24 (`.nvmrc`).

```bash
npm ci
cp .env.example .env.local   # then fill in the values
npm run dev                  # http://localhost:3000
```

A local database needs Docker and the Supabase CLI: `npm run db:rebuild`.

## Check it

```bash
npm run ci:verify            # lint, column check, typecheck, tests in two time zones, build
npm run test:e2e             # browser journeys, local database only
```

## Read next

- [CLAUDE.md](CLAUDE.md): how this repository works and its rules.
- [docs/agent-reference.md](docs/agent-reference.md): layers, routes, cron schedule, environment variables, ops scripts.
- [docs/runbooks/](docs/runbooks/): what to do when something stops.
- [tasks/README.md](tasks/README.md): live specs and plans.
