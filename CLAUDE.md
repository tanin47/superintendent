# CLAUDE.md

## Code style

- Don't add comments. Only comment something truly extraordinary: a hack, a workaround, or complex logic that can't be understood without an explanation.

## Git

- Don't use the local `main` branch. Always use `origin/main` instead (e.g. branch from `origin/main`, diff against `origin/main`, rebase onto `origin/main`). Run `git fetch origin` first so it's up to date.
