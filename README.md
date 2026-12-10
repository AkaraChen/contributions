# contributions

A daily, deterministic spotlight over my public GitHub repositories, plus a permanent
archive of their activity.

- **Spotlight** — each 14-day cycle is seeded by the cycle index alone. The seed never
  touches repository data, so the same day always yields the same slice of repositories.
  Every public, non-archived repository shows up exactly once per cycle. When a slice comes
  up, I look at it and decide whether the repository is worth maintaining or should be
  archived.
- **Activity archive** — a daily GitHub Action crawls every public repository through the
  GitHub API and commits the result under `data/`. Because the data lands in git, the
  history of when I was actively working on what is kept permanently.
- **Site** — Astro, built and deployed to GitHub Pages by a GitHub Action after each crawl.
  Design: simple, close to antfu.me.

## Layout

```
data/          crawled activity + spotlight state (committed daily)
scripts/       crawler and spotlight derivation
src/           Astro site
```

## Local development

```
bun install
bun run crawl      # needs `gh` authenticated, or GITHUB_TOKEN
bun run dev
```
