# Tutorial part 2: links, suspect links and baselines

This continues the main tutorial. You need a project with a few requirements in it. The screenshots use a small brake-by-wire example (stakeholder needs, system requirements, software requirements and test cases), but any project works.

Want a complete exercise with every requirement, link and expected result spelled out? Follow the [worked example](worked-example.md).

## Getting the new version

If you already have the app from part 1, stop both Terminal windows (Ctrl+C), then in the `Requirement-Tool` folder run:

```bash
git pull
pnpm install
```

Start `pnpm demo:api` and `pnpm demo:web` again as before. The server upgrades your database on start and gives your existing projects the standard link types. Nothing you already wrote changes.

## 1. Link two items

Links connect a lower-level item to the higher-level one it depends on, for example *SW-0001 satisfies SYS-0001* or *TC-0001 verifies SW-0001*. The standard link types are **satisfies**, **derives from**, **verifies**, **mitigates** and **implements**. Each one reads the other way too (*satisfied by*, *derived to*, *verified by* …).

1. Open any requirement (click its blue ID) to show the side panel.
2. Go to the **Links** tab.
3. Under **Add a link**, pick a link type. The first group is for "this item depends on the other one", the second for "the other item depends on this one".
4. In the drop-down on the left, choose the item type of the other item (for example *Stakeholder Requirement*). The box next to it then lists the IDs and titles of that type: click one, or type part of an ID or title to narrow the list. (*All item types* lists everything.) Then press **Link**. Items already linked this way, and headings, are left out.

The panel lists **Upstream** links (what this item depends on) and **Downstream** links (what depends on it). In the document and grid views, a 🔗 badge shows how many links each item has.

## 2. Suspect links

When the text of an item changes (its title, its body, or an attribute that counts as content), every link to and from it becomes **suspect** ⚠. That is the tool telling you: "something this link relies on has changed, please check the other end". Changing only the status, priority or a test result does not do this.

![A requirement with two suspect links](screenshots/phase2/p2-1-document-suspect.png)

To review one:

1. Click the **⚠ suspect** badge (or open the item's **Links** tab).
2. The yellow line says which item changed and from which version to which.
3. Press **Review**, write in one sentence why the link is still correct, and press **Clear suspect**.

![Reviewing a suspect link](screenshots/phase2/p2-2-links-panel.png)

The reason is saved in the audit log with your name and the versions you checked. If the link is no longer right, remove it with **✕** instead (it also asks for a reason).

The **Traceability → Suspect links** page lists every suspect link in the project, so nothing gets forgotten.

![All suspect links in one list](screenshots/phase2/p2-6-suspect-queue.png)

## 3. Impact analysis: "what does this change affect?"

Open an item and go to the **Impact** tab. It lists every item that depends on it, directly or through other items, with the number of steps (hops) and the path. Switch to **Upstream** to see what the item depends on. If links ever go round in a circle, the tab says so instead of looping.

![Everything downstream of a stakeholder need](screenshots/phase2/p2-3-impact.png)

## 4. Traceability coverage and matrix

Open **Traceability** in the left menu.

**Coverage** follows the chain *Stakeholder → System → Software → Test case* (you can change the chain at the top). For each level it shows:

- **Covered / Not covered:** does the item have something below it?
- **Orphan:** does it have nothing above it?
- **Verification:** the combined result of all tests below it: Pass, Fail, Not Run, or No tests.

Tick **Only show gaps and suspect items** to get a to-do list.

![Coverage per level](screenshots/phase2/p2-4-coverage.png)

Test results come from the **Result** attribute on test cases (Pass, Fail, Not Run). New projects have it already. For a project created before this update, the Coverage page shows a button to add it (admins only).

**Matrix** shows one type against another (for example system against software requirements). ● is a link, ⚠ a suspect link, and pink headers have no links at all.

![Traceability matrix](screenshots/phase2/p2-5-matrix.png)

## 5. Baselines: freeze a version of a document

A baseline is a read-only snapshot of a document at one moment, for example the version you sent to a supplier. It keeps the exact version of every item, the order, and the links, even if the document is later edited or deleted.

1. Open a document and press **Baselines** (top right).
2. Type a name such as `v1.0` and press **Create baseline**.

> **The first baseline publishes the project.** From that moment item IDs are frozen: an admin can no longer change them, new items continue the numbering, and the ID of any item deleted later is retired and never reused. Tidy up the numbering (item panel → **Change ID**) *before* the first baseline. The baseline form warns you when it is the first one.

![Baselines of a document](screenshots/phase2/p2-7-baselines.png)

Click a baseline's name to read it exactly as it was. **Verify** recomputes its fingerprint to prove nothing has been altered.

![A baseline, read-only](screenshots/phase2/p2-9-baseline-view.png)

## 6. Compare versions side by side

On the Baselines page, choose two baselines (or a baseline and **Current document**) and press **Show differences**. Each row shows the old version on the left and the new one on the right: removed words in red, new words in green, and a label in the middle (Added, Removed, Changed, Moved). Changes to links are listed at the bottom.

![Comparing a baseline with the current document](screenshots/phase2/p2-8-compare.png)

## Cheat sheet

| I want to… | Where |
| --- | --- |
| Link two items | Item panel → Links → Add a link |
| See what a change affects | Item panel → Impact |
| Review a suspect link | ⚠ badge → Review → write why → Clear suspect |
| See all suspect links | Traceability → Suspect links |
| Find requirements with no tests | Traceability → Coverage → "Only show gaps" |
| Freeze a document | Document → Baselines → Create baseline |
| See what changed since a baseline | Baselines → Compare with current |

Workflow states, signatures, comments, review packages, baseline sets and saved views are covered in [part 3](tutorial-phase3.md).
