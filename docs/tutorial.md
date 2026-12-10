# Tutorial: writing your first requirements specification

This tutorial walks you through the Requirements tool from a fresh install to a small, finished specification. You do not need to be an engineer. Every screenshot comes from the real app, and by the end you will have built the same example yourself.

**The example:** a short *System Requirements Specification* for a "Smart coffee machine", with an introduction, two sections and four requirements.

**What you will learn**

1. [Install and start the app on a Mac](#1-install-and-start-the-app-on-a-mac)
2. [Sign in](#2-sign-in)
3. [Create a project](#3-create-a-project)
4. [Understand item types and attributes](#4-item-types-and-attributes)
5. [Create a document](#5-create-a-document)
6. [Add headings, text and requirements](#6-add-headings-text-and-requirements)
7. [Edit a requirement and see its versions](#7-edit-a-requirement)
8. [Work in the grid view](#8-the-grid-view)
9. [Look at an item's details and history](#9-details-and-history)
10. [Invite people and give them roles](#10-members-and-roles)
11. [Check the audit log](#11-the-audit-log)
12. [Coming next: links, suspect links and baselines](#12-coming-next-links-suspect-links-and-baselines)

At the end there is a short [glossary](#glossary) and a [cheat sheet](#cheat-sheet).

---

## 1. Install and start the app on a Mac

You only do the setup once. It uses Homebrew, the standard installer for Mac tools. If you don't have Homebrew yet, install it from https://brew.sh first.

Open the **Terminal** app and paste these lines one block at a time:

```bash
brew install node pnpm postgresql@16
brew services start postgresql@16
"$(brew --prefix postgresql@16)/bin/psql" postgres -c "CREATE ROLE rm LOGIN PASSWORD 'rm' CREATEDB;"
"$(brew --prefix postgresql@16)/bin/createdb" -O rm rm_dev
```

This installs the database (PostgreSQL) and creates an empty database called `rm_dev` where your requirements will be stored.

Then download the app and prepare it:

```bash
git clone https://github.com/csaivikas1998-coder/Requirement-Tool.git
cd Requirement-Tool
pnpm install
```

The repository is private, so `git clone` asks you to sign in to GitHub. Running `gh auth login` first, or using GitHub Desktop, is the easiest way.

### Starting the app (every time)

The app has two parts, a server and a web page, so you open **two Terminal windows**.

Window 1, the server:

```bash
cd ~/Requirement-Tool && pnpm demo:api
```

Window 2, the web page:

```bash
cd ~/Requirement-Tool && pnpm demo:web
```

Now open **http://localhost:5173** in your browser.

To stop the app, press **Ctrl+C** in both windows. Your data stays in the database, so it is all still there next time you start.

> **Tip:** If the page says it cannot connect, check that both Terminal windows are still running and show no red error text.

---

## 2. Sign in

![Sign-in screen with the username "coca" typed in](tutorial-images/01-sign-in.png)

On your own Mac the app runs in **development sign-in** mode: you type any username and click **Sign in**. There is no password, which is why the yellow warning says never to use this mode on a real server. (A real installation signs people in through Keycloak, a proper login service.)

Use the same username each time, because the app remembers who did what under that name.

---

## 3. Create a project

A **project** is a container for one product or system. Everything you write, every person you invite and the whole history live inside a project.

![The Projects page with the "New project" form filled in: key COFFEE, name Smart coffee machine](tutorial-images/02-new-project.png)

Under **New project**, fill in:

- **Key:** a short code in capital letters, for example `COFFEE`. The key is permanent and can never be changed, so pick something you are happy with.
- **Name:** a readable name, for example `Smart coffee machine`. You can change this later.

Click **Create**. You become the project's **admin** (you can see the little *admin* badge in the sidebar).

The left sidebar of a project always has the same parts:

- **Documents:** your specifications.
- **All artifacts:** a searchable list of every item in the project, whichever document it is in.
- **Item types**, **Members**, **Audit log:** explained below.

---

## 4. Item types and attributes

Before writing, it helps to know what kinds of things you can write. Click **Item types** in the sidebar.

![The Item types page listing Heading, Information, Stakeholder Requirement, System Requirement and others, with their statuses and attributes](tutorial-images/03-item-types.png)

Every item you add to a document has an **item type**. New projects start with these:

| Item type | ID prefix | What it is for |
| --- | --- | --- |
| Heading | `HDG` | Section titles such as "Introduction" |
| Information | `INF` | Explanatory text that is not a requirement |
| Stakeholder Requirement | `STK` | What a customer or user needs |
| System Requirement | `SYS` | What the whole system must do |
| Software Requirement | `SW` | What the software must do |
| Test Case | `TC` | How a requirement will be checked |
| Risk | `RSK` | Something that could go wrong |
| Change Request | `CR` | A request to change something |

Three ideas are worth knowing:

- **IDs.** Each new item gets an ID made from its type's prefix and a number, like `SYS-0001`. The tool gives it; you never type it. Moving an item never changes its ID. The numbers are counted **per project and per prefix**, so every new project starts at `SYS-0001`, `STK-0001` and so on, no matter what other projects contain. The add form shows which ID the new item will get before you click **Add**.

  IDs work in two stages:

  - **Before the project is published** (published = the project's first baseline, see the Phase 2 tutorial), IDs can still be corrected. A deleted item does not keep its ID: as soon as you delete it, for example a stakeholder need you created as a *System Requirement* by mistake, its number is free again. New items get the number after the highest one still in use, and an admin can give any free number to an item with **Change ID**. A project **admin** can also change any ID: click the item's blue ID to open the side panel, then **Details → Change ID**, type the new number (for example `SYS-0001`) and a reason. The prefix stays the same, the new ID must not belong to another item that still exists (if it does, the message names that item with a link to open it), and the change goes into the audit log. *Removing* an item from a document does not delete it: it keeps its ID until you delete it from its side panel. Links, history and places in documents follow the item.
  - **From the first baseline on, IDs are frozen.** Nobody can change them, not even an admin. New items continue the numbering after the highest number ever used, and when an item is deleted its ID is **retired**: it is never given to another item, and the other items are not renumbered. So "SYS-0004" in an email, test report or contract always means the same requirement. **All artifacts** lists the retired IDs.

- **Statuses.** Each type has a list of statuses. Requirements go *Draft → In Review → Approved → Implemented → Verified → Deprecated*. A status marked with a 🔒 (normally **Approved**) **locks** the item: after that, only an admin can change it.
- **Attributes.** Extra fields for a type. For example, a System Requirement has *Verification method* (Test, Analysis, Inspection or Demonstration) and *Safety relevant* (yes or no). Every item also has a **priority** (low, medium, high or critical).

Admins can add their own item types or new attributes with **New item type** or **Edit schema**. Types can only grow: you can add attributes and statuses but never remove them, so old versions of your requirements always stay valid. Most people never need to change the standard types.

---

## 5. Create a document

A **document** is one specification: an ordered outline of headings, text and requirements, like a Word document whose paragraphs are individually tracked.

In the sidebar, under **Documents**, type `System Requirements Specification` in the **New document title** box and click **Add**. The new document opens, and it is empty.

---

## 6. Add headings, text and requirements

### The first heading

An empty document shows the "add item" form straight away.

![The add form in an empty document, with Heading selected and the title "Introduction"](tutorial-images/04-first-heading.png)

The form has three parts:

1. **New item** or **Reuse existing artifact.** Leave it on *New item* for now.
2. **Item type.** Choose **Heading (HDG)**.
3. **Title.** Type `Introduction`.

Click **Add**. The heading appears with the outline number **1**.

### The buttons that appear when you hover

Move your mouse over any item in the document and a row of buttons appears under it:

![Hover buttons under requirement SYS-0003: Edit, + After, up and down arrows, right and left arrows, Remove, Details, v1](tutorial-images/06b-hover-actions.png)

| Button | What it does |
| --- | --- |
| **Edit** | Change the title, text and status (double-clicking the item does the same) |
| **+ After** | Add a new item right after this one, at the same level |
| **+ Child** | (headings only) Add an item inside this section, at the end |
| **↑ ↓** | Move the item up or down |
| **→ ←** | Indent the item under the one above it, or move it back out a level |
| **Remove** | Take the item out of this document (you must give a reason) |
| **Details** | Open the side panel with everything about the item |
| **v1, v2…** | The item's current version number |

Moving and indenting never changes an item's ID. Only its outline number (1, 1.1, 2.3…) changes.

### Add the rest of the example

Now build the specification. For each step, hover over the item named, click the button, fill in the form and click **Add**.

1. On **Introduction**, click **+ Child**. Choose **Information (INF)**, title `Purpose`, and in the large text box write:
   *This document lists the system requirements for the Smart coffee machine, a connected espresso maker for home use.*
2. On **Introduction**, click **+ After**. Choose **Heading**, title `Brewing`.
3. On **Brewing**, click **+ Child**. Choose **System Requirement (SYS)**.

![Adding a System Requirement under Brewing, with title "Brew temperature" and its text in the editor](tutorial-images/05-add-requirement.png)

   For requirements the form has a text editor. Give the requirement a short **title** and write the actual statement in the editor below. A good requirement statement says what the system *shall* do and can be checked:

   - Title: `Brew temperature`
   - Text: *The machine shall heat water to between 90 °C and 96 °C before brewing.*

   The editor toolbar has bold, italic, code, bullet and numbered lists, and quotes.

4. On **Brewing**, click **+ Child** again: System Requirement, title `Brew time`, text *The machine shall finish a single espresso shot in 30 seconds or less.*
5. On **Brewing**, click **+ After**: Heading, title `Safety`.
6. On **Safety**, click **+ Child**: System Requirement, title `Auto shut-off`, text *The machine shall switch off its heater after 30 minutes without use.*
7. On **Safety**, click **+ Child**: System Requirement, title `Dry-run protection`, text *The machine shall stop the pump when the water tank is empty.*

Your document now looks like this:

![The finished document view with sections 1 Introduction, 2 Brewing and 3 Safety, and requirements SYS-0001 to SYS-0004 in Draft](tutorial-images/06-document-view.png)

Notice:

- The outline numbers (1, 2, 3) are worked out automatically.
- Each requirement shows its permanent ID in blue (`SYS-0001`…) and its status on the right (**Draft**).
- Headings and information text have IDs too (`HDG-0001`, `INF-0001`); you can see them in the grid view.

> **Reusing an item:** in the add form, choosing **Reuse existing artifact** and typing an ID such as `SYS-0003` places that *same* item in another document. It is not a copy: edit it once and every document that uses it shows the change. A "reused ×2" badge tells you an item appears in more than one document.

---

## 7. Edit a requirement

A barista tells you shots can also be *too fast*. Let's update **Brew time**.

Hover over **Brew time** and click **Edit** (or double-click it).

![Editing SYS-0002: the text changed to "25 to 30 seconds", status set to In Review, change reason "Barista feedback: add a lower limit", and a "Save as v2" button](tutorial-images/07-edit-requirement.png)

1. Change the text to *The machine shall finish a single espresso shot in 25 to 30 seconds.*
2. Use the status menu on the right to set it to **In Review**.
3. In **Change reason**, write why: `Barista feedback: add a lower limit`. This is optional, but it is what auditors and colleagues will read later.
4. Click **Save as v2**.

Nothing is ever overwritten. The old wording is kept as **version 1** and the new one becomes **version 2**. Section 9 shows how to see both.

> **If someone else edited it first:** when two people edit the same item at once, the second person to save gets a message that the item changed, and the app reloads the latest version so nobody's work is silently lost. Make your change again on top of theirs.

---

## 8. The grid view

The same document can be shown as a table. Click **Grid** in the top right (click **Document** to go back). Both views show the same data, so a change in one appears in the other immediately.

![The grid view: a table with columns #, ID, Title, Type, Status, Priority and Text for all eight items](tutorial-images/08-grid-view.png)

The grid is the quickest way to review or update many items at once.

- **Filter:** type in the *Filter* box under any column heading to show only matching rows. For example, type `Draft` under Status.
- **Choose columns:** click **Columns** and tick the ones you want. Every attribute (such as *Verification method*) is available as a column. Your choice is remembered for this document in your browser.

![The Columns picker open, listing the available columns with checkboxes](tutorial-images/09-grid-columns.png)

- **Freeze columns:** when the grid is wider than the screen, you can keep any columns on the left while you scroll right. Hover a column heading and click its 📌. Frozen columns move to the left edge, in their usual order, and a line marks where the frozen part ends. Click the 📌 again (or **Unfreeze all** in the toolbar) to undo it. Like your column choice, it is remembered for this document in your browser.

- **Column widths:** drag the right edge of a column heading to make the column wider or narrower (the edge turns blue under the mouse). Double-click the edge to go back to the normal width. Widths are remembered for this document in your browser.

![Dragging the right edge of the Title heading to make the column narrower](tutorial-images/09c-grid-resize.png)

![The grid scrolled to the right with ID and Title frozen on the left](tutorial-images/09d-grid-frozen.png)

- **Edit in a cell:** double-click a cell, pick or type the new value, and it saves straight away as a new version of that item.
- **Select cells:** click a cell to select it (a blue frame). Shift-click, or drag, to select more cells in the same column. The arrow keys move the selection, **Enter** opens the selected cell for editing, **Esc** clears it.
- **Copy a value down (fill handle):** select a cell and drag the small blue square at its bottom-right corner down (or up) over the rows that should get the same value, as in Excel. Let go and every row you covered is updated. If you selected several cells first, their values repeat over the rows. **⌘D** (Ctrl+D on Windows) does the same for a selection: it copies the top value into the rest.

![Dragging the fill handle from STK-0001 down to STK-0005 in the Source column](tutorial-images/09e-grid-fill-drag.png)

![All five stakeholder requirements now have the same Source](tutorial-images/09f-grid-fill-done.png)

- **Copy and paste:** **⌘C** copies the selected cells, **⌘V** pastes into the selected cell (Ctrl on Windows). One value pasted onto several selected cells goes into all of them. Several values (for example a column copied from Excel) go one per row from the selected cell down, skipping heading rows; values copied from several Excel columns fill neighbouring grid columns.

![Test copied from SYS-0001 and pasted into SYS-0002 to SYS-0004](tutorial-images/09g-grid-paste.png)

Fill and paste follow the same rules as editing one cell. Each changed item gets its own new version and audit entry, with the reason *Filled in the grid* or *Pasted in the grid*. Cells you may not change are skipped and named in the message at the bottom right: heading rows, locked items (unless you are an admin), items whose type has no such field, and values the field does not accept (for example `Maybe` in a list of options). The changes are saved together: if someone else changed one of the items in the meantime, nothing is saved and the grid reloads so you can try again.

- **Heading rows** are solid gray. Only their title (and their text, in the side panel) can be changed; cells such as Status, Priority or attributes are empty and do not open when you double-click them.

For the example, open **Columns**, untick *Type* and *Text*, and tick *Verification method* and *Safety relevant*. Then double-click cells to fill in:

| ID | Priority | Verification method | Safety relevant | Status |
| --- | --- | --- | --- | --- |
| SYS-0001 Brew temperature | high | Test | | **Approved** |
| SYS-0002 Brew time | medium | Test | | In Review |
| SYS-0003 Auto shut-off | high | Demonstration | Yes | Draft |
| SYS-0004 Dry-run protection | high | Test | Yes | Draft |

![The grid with Priority, Verification method and Safety relevant filled in; SYS-0001 shows Approved with a lock icon, and a status dropdown is open on SYS-0004](tutorial-images/09b-grid-editing.png)

Setting **Brew temperature** to **Approved** puts a 🔒 next to it. It is now locked: authors can no longer change it, only admins can. That protects requirements that have been agreed.

---

## 9. Details and history

Click any blue ID (for example **SYS-0002**) in either view, or the **Details** button, to open the side panel.

![The details panel for SYS-0002 Brew time: type, status, priority, version, content hash, URI, verification method, text, and "Used in" the System Requirements Specification](tutorial-images/10-details.png)

The **Details** tab shows the item's current state:

- **Type, Status, Priority** and its attributes.
- **Version:** which version this is, who made it and when.
- **Content hash:** a fingerprint of the title, text and key attributes. You can ignore it for now. In the next release it is what lets the tool notice that a requirement's meaning changed.
- **URI:** the item's permanent web address, for other tools to link to.
- **Used in:** every document that contains this item.

The **History** tab lists every version, newest first. Click a version number to see exactly what the item said at that time.

![The History tab: v2 by coca, In Review, with the reason "Barista feedback: add a lower limit" and its text; v1 by coca, Draft](tutorial-images/11-history.png)

Here you can see version 2 with its change reason, and version 1 underneath with the original wording. (After the grid edits in section 8 there are more versions, one per change, which is why the details panel above says v4.)

The **Audit** tab shows the audit-log entries for just this item.

Close the panel with the **✕** in its top right corner.

---

## 10. Members and roles

To work with others, they first sign in once (so the app knows their username), and then a project admin adds them. Click **Members** in the sidebar.

![The Members page with coca as admin and dana as reviewer, and the add form below](tutorial-images/12-members.png)

Type their username, choose a role, and click **Add**. You can change someone's role later with the menu in the table, or take them out of the project with **Remove**.

| Role | Can do |
| --- | --- |
| **admin** | Everything: write and edit, change locked (Approved) items, manage item types and members |
| **author** | Create and edit documents and items that are not locked |
| **reviewer** | Read everything (reviewing and sign-off arrive in a later release) |
| **viewer** | Read everything |

People who are not members cannot see the project at all. A project always keeps at least one admin.

Here is the same document seen by `dana`, who is a reviewer. The sidebar shows the *reviewer* badge, there is no "New document" box, and hovering over an item shows only **Details**, because reviewers can read but not change anything.

![The document as seen by dana, a reviewer: same content, with high/medium priority badges, the Approved lock on SYS-0001 and no editing controls](tutorial-images/14-reviewer-view.png)

> **Trying it on one Mac:** sign in as a second user in a private browser window (in Safari: File → New Private Window), then add that username under Members from your normal window.

---

## 11. The audit log

Click **Audit log** in the sidebar. It lists every change ever made in the project: who did it, when (in your local time), what kind of change it was, which item it affected, and the reason if one was given.

![The audit log with 29 entries and a green message "Intact: 29 entries verified." next to the Verify chain button](tutorial-images/13-audit.png)

- Click any row to see exactly what the item looked like **before** and **after** that change.
- Click **Verify chain**. Each entry contains a fingerprint of the entry before it, so if anyone edited or deleted an entry directly in the database, the chain would break. A green **Intact** message means the log has not been tampered with.

Nobody can edit or delete audit entries or old versions, not even an admin. The database itself refuses. That is what makes the history trustworthy for safety and regulatory work.

---

## 12. Coming next: links, suspect links and baselines

> 🚧 **Placeholder.** These features are being built in Phase 2 and are not in the app yet. This section will be filled in when they are released.

- **Links** — connecting items to each other, for example a System Requirement to the Stakeholder Requirement it satisfies, or to the Test Case that verifies it.
- **Suspect links** — a warning on a link when the item at the other end has changed in meaning since the link was last checked.
- **Impact analysis and the traceability matrix** — seeing what else is affected by a change, and which requirements are or are not covered by tests.
- **Baselines** — freezing a snapshot of a document (for example "Release 1.0") and comparing it with a later state.

---

## Glossary

| Term | Meaning |
| --- | --- |
| **Project** | A container for one product or system, with its own members, item types and history |
| **Document** | An ordered outline of items: one specification |
| **Artifact / item** | One heading, piece of text or requirement, tracked on its own |
| **Item type** | The kind of artifact (Heading, System Requirement, Test Case…) and the fields it has |
| **Attribute** | An extra field on an item type, such as *Verification method* |
| **ID / key** | The permanent identifier of an item, such as `SYS-0004` |
| **Version** | A saved state of an item. Every change creates a new one; old ones are kept forever |
| **Locked** | An item in a locked status (normally Approved) that only admins can change |
| **Reuse** | Placing the same item in more than one document |
| **Audit log** | The tamper-evident record of every change in a project |

## Cheat sheet

| I want to… | Do this |
| --- | --- |
| Start the app | Two Terminal windows: `pnpm demo:api` and `pnpm demo:web`, then open http://localhost:5173 |
| Make a new specification | Sidebar → type a title under Documents → **Add** |
| Add a section | Hover a heading → **+ After** → choose Heading |
| Add a requirement in a section | Hover the heading → **+ Child** → choose System Requirement, write title and text |
| Change a requirement | Double-click it (or hover → **Edit**), change it, add a reason, **Save** |
| Reorder or nest | Hover → ↑ ↓ to move, → ← to indent or outdent |
| Edit many at once | **Grid** → double-click cells, or drag a cell's blue square down to copy its value |
| Keep columns visible while scrolling | **Grid** → click the 📌 in a column heading |
| Change a column's width | **Grid** → drag the right edge of the column heading |
| See old wording | Click the ID → **History** |
| Find any item | Sidebar → **All artifacts** → search by ID or text |
| Let someone in | They sign in once → you go to **Members** → add them with a role |
| Prove nothing was tampered with | **Audit log** → **Verify chain** |
