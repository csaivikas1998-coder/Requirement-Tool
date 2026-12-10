# Tutorial part 3: workflow, signatures, reviews, baseline sets and saved views

This continues parts 1 and 2. You need a project with a few requirements (and ideally a baseline) already in it.

## Getting the new version

Stop both Terminal windows (Ctrl+C), then in the `Requirement-Tool` folder run:

```bash
git pull
pnpm install
```

Start `pnpm demo:api` and `pnpm demo:web` again as before. The server upgrades your database on start; nothing you already wrote changes.

## 1. Configurable workflow: states that need to earn their way in

Every item type now has a list of allowed status transitions and, optionally, rules for entering a particular status. Out of the box, Stakeholder/System/Software Requirements go `Draft → In Review → Approved → Implemented → Verified`, with `Draft` and `Deprecated` reachable as escape hatches; Test Cases have their own 4-status flow.

Open an item's **Details** tab. Below the title and text there is now a **Move to…** control listing only the statuses reachable from the current one (not every status, like before). Some targets are plain buttons; others say *(needs an Approved signature)* and show a **Move to X & sign** button instead, because that status has an entry rule.

Entry rules you'll run into on requirements:

- **Approved** requires: the title and body are not empty, every link to or from the item is clear of suspect flags, and an **Approved** signature.
- **Verified** requires a **Verified** signature.

If a rule isn't met, the move is refused with a message saying which one (empty text, suspect links, or a missing/wrong-meaning signature) — nothing is half-applied.

An item type with no transitions configured (anything you add yourself, unless you set them) still allows any status to any other, exactly like before.

## 2. Electronic signatures

Signing is built into the same transition described above — there's no separate "sign" screen to visit first.

1. Press **Move to Approved & sign** (or whichever status needs one).
2. You're asked to **re-authenticate**: the app re-checks that your sign-in is still valid and gives you a one-time, 5-minute token behind the scenes. You don't type anything for this beyond confirming.
3. Pick the signature's meaning (it's usually pre-filled to match the status, e.g. *Approved*), optionally add a comment, and press **Sign**.

The signature is recorded with your identity, a UTC timestamp, the meaning, and a hash binding it to the exact version you just created (or to the baseline/baseline set's exact snapshot — it can never silently point at a later edit). You can see every signature on an item under its **Evidence** tab, and on a baseline or baseline set under their own pages.

Signatures, like the audit log, are append-only: nothing can edit or delete one after the fact.

## 3. Comments

Open an item's new **Comments** tab to discuss it in place, instead of over email or chat. Write a comment, and **Resolve**/**Reopen** it once the point is settled. Comments are never edited after posting — only resolved, reopened, or removed (with a reason) by their author or a project admin, so the record of what was actually said is never rewritten.

## 4. Baseline Sets: freeze a whole set of documents together

A single baseline covers one document. A **Baseline Set** groups one baseline per document into a single, signable configuration — useful when several specifications need to be released together.

1. Go to **Reviews & baseline sets** in the left menu.
2. Under **Baseline sets**, give it a name, then pick one existing baseline per document you want in it.
3. Press **Create**. The set's membership is fixed the moment you create it — there's no "add one more document later"; make a new set instead.
4. Open the set and press **Sign** to apply an Approved signature to the whole configuration at once.

## 5. Review packages

A review package bundles a set of documents (or a baseline set) with a list of reviewers, so you can track sign-off as a single unit instead of chasing people individually.

1. Still on **Reviews & baseline sets**, under **Review packages**, name the package, tick the documents, and tick the reviewers (project members).
2. Press **Create**. Each reviewer starts out **pending**.
3. Each reviewer opens the package and either **Request changes** (with a comment) or **Approve & sign** (a *Reviewed* signature, with the same re-authenticate-then-sign flow as above).
4. Once nobody is left pending, whoever has permission can **Close** the package.

## 6. Evidence links: point at external documents without storing them

Large supporting documents — design descriptions, ICDs, test reports, procedures — don't belong inside the tool, so items, baselines and baseline sets only ever hold a **link** (a URL) to where the real document lives.

Open an item's **Evidence** tab (next to Comments) to add or remove links, each with an optional label and document type.

If your project has a Google Drive or SharePoint folder configured in **Settings** (admins only — see below), each evidence link shows whether it falls inside that folder or not, so stray links to the wrong place stand out. This is a lightweight check against the folder's URL, not a file browser: it doesn't log into Drive/SharePoint or list its contents, it just compares URLs.

To configure the folder: **Settings** (bottom of the left menu, admins only) → **Evidence folder** → pick Google Drive or SharePoint, paste the folder's URL, and save.

## 7. Saved views: a small query language over your artifacts

On **All artifacts**, a new **Saved view** bar lets you save and reuse a filter instead of retyping it. Queries support:

- Fields: `key`, `itemType`, `title`, `text`, `status`, `priority`, `locked`, `suspect`, `deleted`, and `attr.<name>` for any attribute (e.g. `attr.asil`).
- Operators: `=`, `!=`, `<`, `<=`, `>`, `>=`, `~` (contains), `IN (...)`, combined with `AND`, `OR`, `NOT` and parentheses.

Example: `status = "In Review" AND attr.priority = "High"`, or `itemType IN ("SystemReq", "SoftwareReq") AND NOT suspect`.

Press **+ New saved view**, name it, write the query (it's checked before saving), and choose **Just me** or **Whole project** (sharing with the project needs the same permission as managing it). Pick it from the drop-down any time to apply it; **Delete view** removes it.

## Cheat sheet

| I want to… | Where |
| --- | --- |
| Move an item to a status that needs sign-off | Item panel → Details → Move to … & sign |
| Discuss an item in place | Item panel → Comments |
| Point at a design doc / ICD / test report | Item panel → Evidence → Add link |
| Configure the evidence folder | Settings → Evidence folder |
| Freeze several documents together | Reviews & baseline sets → Baseline sets → Create |
| Collect reviewer sign-off | Reviews & baseline sets → Review packages → Create |
| Save a filter for reuse | All artifacts → Saved view → + New saved view |

## Two implementation notes

- **Re-authentication** is implemented as a short-lived (5 minute), single-use token minted by a fresh check of your existing sign-in, rather than a separate password or MFA prompt. It satisfies "prove you're still you, right now" without requiring deeper changes to the sign-in provider.
- **The evidence connector** is intentionally a lightweight URL-prefix check against a folder you paste in, not a real Google Drive/SharePoint browser or picker. That keeps Phase 3 simple; a fuller integration (browsing the folder, validating it actually exists, picking files from it) is a reasonable next step if it turns out to be worth the extra connector work.
