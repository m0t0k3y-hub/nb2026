---
name: github-flow
description: Develop changes with GitHub Flow - branch from main, open a pull request, review, merge, deploy. Use when starting a feature, fixing a bug, or preparing a pull request.
---

# GitHub Flow

1. Make sure `main` is up to date: `git switch main && git pull`.
2. Create a descriptive branch from `main`, such as `feature/add-search-tool` or `fix/null-uri`.
3. Commit small, focused changes and push the branch often.
4. Open a pull request against `main`. Before requesting review, go through `references/pr-checklist.md`.
5. Address review comments with new commits; do not force-push over a branch under review.
6. Merge once review and CI pass, then deploy `main` and delete the branch.

Never push directly to `main`.
