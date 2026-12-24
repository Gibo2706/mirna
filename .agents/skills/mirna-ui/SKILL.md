---
name: mirna-ui
description: How to design, build and visually verify Mirna's screens. Use when adding or changing any page, sheet, form, list, chart, label or style in src/pages, src/components, src/features or src/index.css, and when reviewing how the app looks on a phone.
---

# Mirna's interface

`PRODUCT.md` and `DESIGN.md` define the product and its tokens. This skill covers what they leave out: how to decide, and how to check.

Mirna is a calm utility opened for ten seconds, one-handed. Familiar beats novel. If a general design guide suggests being bold, expressive or delightful, that does not apply here.

## Decide first

1. Write the screen's one job in a sentence, and the one amount or action that must be seen first.
2. Look for the existing pattern: `PageHeader`, `Sheet`, `Field`, `AccountPicker`, `MoneyValue`, `TransactionSummary`, `EmptyState`, `ConfirmDialog`. Extend one before creating another.
3. Remove something. Each new control on a daily screen competes with recording an expense.

## Rules

- Divided rows, not stacks of cards. No icon tiles, eyebrow labels, gradients, decorative motion or metric grids.
- Amount inputs use `inputMode="numeric"` and at least 16px text, or iOS zooms the page.
- Filters show what is active as removable chips above the results, with the result count and one action to clear all.
- Loading, error, nothing yet and nothing found are four different states with different words. Never show "nothing" while loading.
- Prefer undo to a confirmation when the action can truly be reversed. Confirm only serious or irreversible actions, and name the item and the amount.
- Buttons name the result: `Obriši trošak`, not `Da` or `OK`.
- Meaning never depends on colour alone. Text has 4.5:1 contrast and controls 3:1, in both themes.
- Serbian Latin with correct diacritics and the formal `vi`. Check plurals: 1 transakcija, 2 transakcije, 5 transakcija, 21 transakcija.

## Look at it

```bash
node scripts/ui-review.mjs --port 4310 --routes /,/month --out screenshots/review
```

It starts the app with synthetic data, captures 320, 390, 430 and 1280px in both themes, and lists horizontal overflow and small touch targets. Use a different port in each parallel worktree.

1. Open every image. Passing tests say nothing about how it looks.
2. Check: first thing seen is the right thing, long Serbian labels wrap, amounts align, the bottom bar covers nothing, dark theme is as readable as light.
3. For a sheet, a filter or an error, capture that state too.
4. List all problems, fix them in one batch, capture once more, and stop. Report what remains.
