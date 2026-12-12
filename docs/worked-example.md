# Worked example: Automatic Emergency Braking, step by step

This is a hands-on exercise. You build one complete, small requirements specification for a real-sounding system and use every main feature of the tool along the way: the document and grid views, links, suspect links, impact analysis, the traceability coverage and matrix, test results, baselines with a before/after comparison, and the audit log.

Everything below was typed into the real app on an empty database, and every "you should see" line is what the app actually showed. If you follow the steps in order, your screen should match.

It takes about 60 to 90 minutes. You can stop at any point and continue later: everything is saved as you go.

**Before you start:** the app must be running (two Terminal windows with `pnpm demo:api` and `pnpm demo:web`, then http://localhost:5173). If you have not done that yet, follow section 1 of the [main tutorial](tutorial.md). Sign in with the username `coca` (or your own name; just use the same one every time).

---

## Part 0. The system you are going to describe

**Automatic Emergency Braking (AEB)** is a feature of a modern car. A radar and a camera at the front watch the road. If the car is about to hit the vehicle in front and the driver does nothing, AEB first **warns** the driver (a sound and a red symbol), and if the driver still does not react, it **brakes on its own**. The driver can always cancel it by pressing the accelerator.

Requirements for a system like this come in levels, from "what people need" down to "how we check it":

| Level | Item type in the tool | ID prefix | Example question it answers |
| --- | --- | --- | --- |
| 1. Stakeholder needs | Stakeholder Requirement | `STK` | What does the driver need? |
| 2. System requirements | System Requirement | `SYS` | What must the car as a whole do? |
| 3. Software requirements | Software Requirement | `SW` | What must the software do? |
| 4. Tests | Test Case | `TC` | How do we prove it works? |
| (side) Risks | Risk | `RSK` | What could go wrong? |

Each lower level is **linked** to the level above it. A system requirement *satisfies* a stakeholder need, a software requirement *satisfies* a system requirement, and a test case *verifies* a software requirement. Those links are what let the tool answer questions like "if I change this, what else is affected?" and "is every need covered by a test?".

### Two kinds of "parent"

The word *parent* means two different things in this tool, and the exercise uses both:

- **Outline parent (where it sits in the document).** SYS-0003 sits inside heading 3.3 *Braking*. That is just the table of contents. You set it with the **+ Child** button.
- **Trace parent (what it depends on).** SYS-0003 *satisfies* STK-0001. That is a **link**. You create it in the item's **Links** tab. Links can cross sections and even documents.

### What you will end up with

- 1 project, `AEB`
- 1 document, *AEB Requirements Specification*, with 27 items: 9 headings, 1 information text, 3 stakeholder needs, 5 system requirements, 5 software requirements, 3 test cases and 1 risk
- 15 links
- 1 baseline, `v1.0`

Two gaps are left in on purpose so you can find them with the traceability tools:

- **SW-0005 Event recording** has no link to anything above it. It is an **orphan**.
- **SYS-0005 Limit unnecessary braking** has no software requirement below it. It is **not covered**.

And one test fails on purpose (TC-0002), so you can watch the failure travel up to the stakeholder need.

---

## Part 1. Create the project and the document

### Step 1.1: Create the project

1. On the **Projects** page, under **New project**, type:
   - **Key:** `AEB`
   - **Name:** `Automatic Emergency Braking`
2. Click **Create**.

**You should see:** the project opens. The left sidebar shows `AEB`, *Automatic Emergency Braking* and an **admin** badge, then **Documents** (empty) and **Project**: All artifacts, Traceability, Item types, Members, Audit log.

### Step 1.2: Look at the item types (just to know what you have)

Click **Item types** in the sidebar. These are the types and the extra fields (attributes) you will use:

| Item type | Attributes you will fill in | Statuses |
| --- | --- | --- |
| Heading (`HDG`) | none | Active |
| Information (`INF`) | none | Active |
| Stakeholder Requirement (`STK`) | Source | Draft, In Review, Approved 🔒, Implemented, Verified, Deprecated |
| System Requirement (`SYS`) | Verification method, Safety relevant | same as above |
| Software Requirement (`SW`) | Verification method, ASIL | same as above |
| Test Case (`TC`) | Test level, Result | Draft, In Review, Approved 🔒, Deprecated |
| Risk (`RSK`) | Severity, Probability | Identified, Assessed, Mitigated, Accepted, Closed |

Every item also has a **Priority**: low, medium, high or critical.

> **ASIL** is the car industry's safety level for software, from QM (not safety related) through A, B, C to D (most critical). You don't need to understand it; just type the values given.

You don't need to change anything here.

### Step 1.3: Create the document

In the sidebar, under **Documents**, type `AEB Requirements Specification` in the **New document title** box and click **Add**.

**You should see:** the empty document opens with the title at the top, the text *This document is empty.* and an add form.

---

## Part 2. Write the specification (document view)

### How adding works

- An **empty** document shows the add form straight away.
- Otherwise, **hover** over an item and a row of buttons appears under it. **+ Child** (only on headings) adds a new item *inside* that heading, at the end of its section. **+ After** adds a new item *after* it at the same level.
- In the add form, choose the **item type** in the second drop-down, type the **Title**, and (for everything except headings) type the statement in the big text box below. Then click **Add**.
- When you add under a heading, the form pre-selects *System Requirement*. Always check the type drop-down before you click **Add**.
- Just above the **Add** button the form tells you the ID the new item will get, for example *This system requirement will get the ID SYS-0002*. Check it against the "ID you will get" column in the tables below.

### If an ID comes out different

The IDs in this exercise assume a **fresh project** where you add the items exactly in the order given. Each type counts on its own (STK-0001, STK-0002 …, SYS-0001 …), so a mistake only shifts the numbers of that one type. You can put numbering right as long as you have **not yet created a baseline** (Part 6):

- **You created an item with the wrong type** (for example a System Requirement where you wanted a Heading): hover over it, click **Remove**, write a reason, tick **Also delete artifacts not used in any other document**, and click **Remove**. Before the first baseline a deleted item does not keep its ID, so its number is free again: if it was the highest number of that type, the next item gets it; otherwise an admin can give it to an item with **Change ID**. Then add the correct item. (Removing *without* ticking the box only takes the item out of the document; it still exists and keeps its ID.)
- **A number was skipped or is in the wrong order**: open the item (click its blue ID), and on the **Details** tab click **Change ID** (admins only) to give it the ID from the tables.

After the first baseline the IDs are frozen for good, so do this before Part 6.

### The structure you are building

```
1   Introduction                       (Heading)
1.1   Purpose                          (Information)
2   Stakeholder needs                  (Heading)
2.1   STK-0001 … STK-0003
3   System requirements                (Heading)
3.1   Detection                        (Heading)
3.1.1   SYS-0001
3.2   Warning                          (Heading)
3.2.1   SYS-0002
3.3   Braking                          (Heading)
3.3.1   SYS-0003, SYS-0004, SYS-0005
4   Software requirements              (Heading)
4.1   SW-0001 … SW-0005
5   Verification                       (Heading)
5.1   TC-0001 … TC-0003
6   Risks                              (Heading)
6.1   RSK-0001
```

### Step 2.1: Headings and the introduction

Do these in order. "On X" means: hover over X, click the button.

| # | Where | Button | Item type | Title | Text (big box) |
| --- | --- | --- | --- | --- | --- |
| 1 | empty document | (form is already open) | Heading (HDG) | `Introduction` | |
| 2 | on **Introduction** | + Child | Information (INF) | `Purpose` | `This specification describes the Automatic Emergency Braking (AEB) function of a passenger car. AEB watches the road ahead with a front radar and camera, warns the driver when a collision with the vehicle ahead is likely, and brakes automatically if the driver does not react in time.` |
| 3 | on **Introduction** | + After | Heading (HDG) | `Stakeholder needs` | |

**You should see:** *1 Introduction*, the Purpose paragraph under it, and *2 Stakeholder needs*.

### Step 2.2: The stakeholder needs

On **Stakeholder needs**, click **+ Child** three times, once for each row. Item type: **Stakeholder Requirement (STK)**.

| ID you will get | Title | Text |
| --- | --- | --- |
| STK-0001 | `Avoid collisions with vehicles ahead` | `The driver needs the car to avoid, or at least reduce the severity of, a collision with a vehicle ahead when the driver does not react in time.` |
| STK-0002 | `Warning before automatic braking` | `The driver needs a clear warning before the car brakes on its own, so that they get the chance to react first.` |
| STK-0003 | `Driver stays in control` | `The driver needs to stay in control of the car: the car must not brake without a real reason, and the driver must always be able to cancel automatic braking.` |

**You should see:** 2.1 STK-0001, 2.2 STK-0002, 2.3 STK-0003, each with a grey **Draft** badge. The ID is given by the tool; you never type it.

### Step 2.3: The system requirement headings

| # | Where | Button | Item type | Title |
| --- | --- | --- | --- | --- |
| 1 | on **Stakeholder needs** | + After | Heading | `System requirements` |
| 2 | on **System requirements** | + Child | Heading (change the type from System Requirement! The line above **Add** should now say it will get a **HDG** ID) | `Detection` |
| 3 | on **Detection** | + After | Heading | `Warning` |
| 4 | on **Warning** | + After | Heading | `Braking` |

**You should see:** *3 System requirements* with three smaller sub-headings *3.1 DETECTION*, *3.2 WARNING*, *3.3 BRAKING*.

> If *Detection* came out as a system requirement (SYS-0001) instead of a heading, see [If an ID comes out different](#if-an-id-comes-out-different) above: remove it, which frees SYS-0001 again, and add it once more as a Heading.

### Step 2.4: The system requirements

Item type: **System Requirement (SYS)**. Use **+ Child** on the heading named in the first column.

| On heading | ID you will get | Title | Text |
| --- | --- | --- | --- |
| Detection | SYS-0001 | `Detect vehicles ahead` | `The system shall detect vehicles in the driving lane up to 150 m ahead while the car drives between 10 km/h and 80 km/h.` |
| Warning | SYS-0002 | `Collision warning` | `The system shall warn the driver with a sound and a red symbol on the dashboard when a collision is predicted within 2.0 seconds.` |
| Braking | SYS-0003 | `Automatic braking` | `The system shall brake automatically with a deceleration of at least 6 m/s² when a collision is predicted within 1.2 seconds and the driver has not braked.` |
| Braking | SYS-0004 | `Driver override` | `The system shall stop automatic braking within 0.2 seconds when the driver presses the accelerator pedal more than 80 %.` |
| Braking | SYS-0005 | `Limit unnecessary braking` | `The system shall cause no more than one unnecessary automatic braking event per 100 000 km of driving.` |

> Typing `m/s²`: if your keyboard has no ² key, `m/s2` is fine. Just use the same text later in Step 7.2.

**You should see:** 3.1.1 SYS-0001, 3.2.1 SYS-0002, and 3.3.1 to 3.3.3 SYS-0003 to SYS-0005.

### Step 2.5: Software requirements

1. On **System requirements**, click **+ After**: Heading, `Software requirements`. (It lands after the whole section 3, as number 4.)
2. On **Software requirements**, click **+ Child** five times. Item type: **Software Requirement (SW)**.

| ID you will get | Title | Text |
| --- | --- | --- |
| SW-0001 | `Object tracking` | `The software shall track every detected object and update its distance and relative speed every 50 ms.` |
| SW-0002 | `Time-to-collision calculation` | `The software shall calculate the time to collision for the vehicle ahead in the driving lane as its distance divided by the closing speed.` |
| SW-0003 | `Brake request` | `The software shall send a brake request to the brake controller within 100 ms after the braking condition is met.` |
| SW-0004 | `Accelerator override` | `The software shall cancel the brake request within 50 ms when the accelerator pedal position is above 80 %.` |
| SW-0005 | `Event recording` | `The software shall record every AEB warning and braking event (time, speed and distance) in the diagnostic memory.` |

### Step 2.6: Test cases

1. On **Software requirements**, click **+ After**: Heading, `Verification`.
2. On **Verification**, click **+ Child** three times. Item type: **Test Case (TC)**.

| ID you will get | Title | Text |
| --- | --- | --- |
| TC-0001 | `Stationary target car at 50 km/h` | `Drive towards a stationary target car at 50 km/h without braking. Expected: the warning comes about 2.0 s before impact, the car then brakes on its own and stops before reaching the target.` |
| TC-0002 | `Driver override with accelerator` | `Drive towards the target car at 40 km/h. When automatic braking starts, press the accelerator fully. Expected: automatic braking stops within 0.2 s.` |
| TC-0003 | `Time-to-collision unit test` | `Feed the software 20 recorded pairs of distance and closing speed. Expected: every calculated time to collision is within 0.05 s of the reference value.` |

### Step 2.7: The risk

1. On **Verification**, click **+ After**: Heading, `Risks`.
2. On **Risks**, click **+ Child**. Item type: **Risk (RSK)**.
   - Title: `Phantom braking under a bridge`
   - Text: `The system mistakes a bridge or an overhead sign for a stopped vehicle and brakes hard on the motorway, and the car behind runs into ours.`

**You should see (check):**

- Under the title at the top: **27 items**.
- Sections 1 to 6 numbered automatically.
- Requirements and test cases show **Draft**; the risk shows **Identified**.

> **Made a mistake?** Double-click an item (or hover → **Edit**) to fix the title or text. If an item ended up in the wrong place, hover over it and use **↑ ↓** to move it, or **→ ←** to indent it under the heading above or take it back out. The ID never changes when you move things.

---

## Part 3. Fill in priorities, attributes and statuses (grid view)

The add form only takes a title and text. Everything else is quickest in the grid.

### Step 3.1: Switch to the grid and choose columns

1. Click **Grid** (top right of the document).
2. Click **Columns**. Untick **Type** and **Text**. Tick **Source**, **Verification method**, **Safety relevant**, **ASIL**, **Test level**, **Severity** and **Probability**. Click **Columns** again to close the list.

The table is wide now: **scroll sideways** inside the table to reach the attribute columns.

### Step 3.2: Fill in the values

Double-click a cell, pick or type the value, and it saves right away (press **Enter** after typing a number or text). Blank means leave it empty.

| ID | Priority | Source | Verification method | Safety relevant | ASIL | Test level | Severity | Probability |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| STK-0001 | critical | `Driver clinic, March 2026` | | | | | | |
| STK-0002 | high | `Driver clinic, March 2026` | | | | | | |
| STK-0003 | high | `Product owner` | | | | | | |
| SYS-0001 | high | | Test | Yes | | | | |
| SYS-0002 | high | | Test | Yes | | | | |
| SYS-0003 | critical | | Test | Yes | | | | |
| SYS-0004 | high | | Test | Yes | | | | |
| SYS-0005 | high | | Analysis | Yes | | | | |
| SW-0001 | high | | Test | | B | | | |
| SW-0002 | high | | Test | | C | | | |
| SW-0003 | critical | | Test | | D | | | |
| SW-0004 | high | | Test | | B | | | |
| SW-0005 | low | | Inspection | | QM | | | |
| TC-0001 | high | | | | | System | | |
| TC-0002 | high | | | | | System | | |
| TC-0003 | medium | | | | | Unit | | |
| RSK-0001 | high | | | | | | `4` | `2` |

A cell that doesn't apply to an item (for example ASIL on a stakeholder need, or anything except the title on a gray heading row) simply does not open when you double-click it.

**Shortcut for repeated values.** Many rows get the same value (*Test* in Verification method, *Yes* in Safety relevant, *Driver clinic, March 2026* in Source). Type it once, click that cell, and drag the small blue square at its bottom-right corner down over the next rows. Every covered row gets the value, each as its own new version; rows where it does not fit (headings, other item types) are skipped. You can also copy a cell with **⌘C**, select other cells (click, then Shift-click) and paste with **⌘V**.

![Source filled down from STK-0001 to STK-0005 with the fill handle](worked-example-images/c-fill.png)

**Tip:** the grid is wider than the screen with this many columns. Click the 📌 in the **ID** and **Title** headings to freeze them, so you always see which row you are on while you scroll right.

### Step 3.3: Set the statuses

Still in the grid, double-click the **Status** cell and choose:

- **STK-0001, STK-0002, STK-0003 → Approved.** The customer has agreed the needs.
- **SYS-0001 to SYS-0005 → In Review.**
- Leave the rest as they are.

**You should see:** a 🔒 next to the three stakeholder titles. Approved items are locked: only an admin can change them now (you are the admin, so you still can).

![The grid with priorities filled in and the stakeholder needs approved and locked](worked-example-images/c-grid.png)

Click **Document** to go back to the document view. Each requirement now shows a coloured priority badge (*critical*, *high*, *low*, …) next to its status.

> **Why attributes before links?** *Verification method*, *Safety relevant*, *ASIL* and *Test level* count as part of a requirement's meaning. Changing them later would mark its links as suspect (Part 7). Filling them in first keeps the exercise tidy. *Priority*, *Status*, *Source* and *Result* never make links suspect.

---

## Part 4. Create the links

### How to make one link

A link always goes **from the lower-level item to the higher-level one**. So you start on the lower item (the one in the *From* column below).

1. In the document view, click the blue ID of the *From* item (for example **SYS-0001**). A side panel opens on the right.
2. Click the **Links** tab.
3. Under **Add a link**, open the drop-down that says *choose a link type…* and pick the link type from the **first group** (*This item is the lower level*): `satisfies`, `verifies` or `mitigates`.
4. In the drop-down on the left, choose the *To* item's type (for example *Stakeholder Requirement*). The box next to it lists the IDs of that type with their titles: click the *To* item (for example `STK-0001`). You can also type part of the ID or title to narrow the list.
5. Click **Link**.

![Adding a link from SYS-0001: link type derives from, item type Stakeholder Requirement, and the list of STK IDs](worked-example-images/d-add-link.png)

The link appears under **Upstream** in the panel. You can then click the next blue ID in the document; the panel switches to that item and stays on the Links tab.

> The second group in the drop-down (*satisfied by*, *verified by* …) lets you make the same link from the other end. You don't need it for this exercise.

### The 15 links to create

| # | From (lower level) | Link type | To (higher level) | Meaning |
| --- | --- | --- | --- | --- |
| 1 | SYS-0001 | satisfies | STK-0001 | Detecting vehicles is needed to avoid collisions |
| 2 | SYS-0002 | satisfies | STK-0002 | The warning is the "warning before braking" need |
| 3 | SYS-0003 | satisfies | STK-0001 | Automatic braking avoids collisions |
| 4 | SYS-0004 | satisfies | STK-0003 | Override keeps the driver in control |
| 5 | SYS-0005 | satisfies | STK-0003 | Few false brakings keep the driver in control |
| 6 | SYS-0005 | mitigates | RSK-0001 | Limiting false braking reduces the phantom-braking risk |
| 7 | SW-0001 | satisfies | SYS-0001 | Tracking objects is how vehicles are detected |
| 8 | SW-0002 | satisfies | SYS-0002 | Time to collision decides when to warn |
| 9 | SW-0002 | satisfies | SYS-0003 | … and when to brake |
| 10 | SW-0003 | satisfies | SYS-0003 | The brake request makes the car brake |
| 11 | SW-0004 | satisfies | SYS-0004 | Cancelling the request is the override |
| 12 | TC-0001 | verifies | SW-0002 | The track test checks the time-to-collision logic |
| 13 | TC-0001 | verifies | SW-0003 | … and the brake request |
| 14 | TC-0002 | verifies | SW-0004 | The override test checks the override |
| 15 | TC-0003 | verifies | SW-0002 | The unit test checks the calculation |
SW-0005 *Event recording* gets no link at all. That is the deliberate orphan. The baseline in Part 6 will confirm the total: **15 links**.

### What you should see afterwards

Close the panel with **✕**. Every requirement now has a 🔗 badge with its number of links (upstream and downstream together):

| Item | 🔗 | Item | 🔗 | Item | 🔗 |
| --- | --- | --- | --- | --- | --- |
| STK-0001 | 2 | SYS-0003 | 3 | SW-0004 | 2 |
| STK-0002 | 1 | SYS-0004 | 2 | SW-0005 | *(no badge)* |
| STK-0003 | 2 | SYS-0005 | 2 | TC-0001 | 2 |
| SYS-0001 | 2 | SW-0001 | 1 | TC-0002 | 1 |
| SYS-0002 | 2 | SW-0002 | 4 | TC-0003 | 1 |
| | | SW-0003 | 2 | RSK-0001 | 1 |

If a number is off, click that item's 🔗 badge: the Links tab shows exactly which links it has. Remove a wrong one with **✕** (it asks for a reason).

---

## Part 5. Record test results, then explore the traceability

### Step 5.1: Record the test results

1. Click **Grid**, then **Columns**, tick **Result**, close the list.
2. Double-click the **Result** cell (far right) and set:

| Test | Result |
| --- | --- |
| TC-0001 | Pass |
| TC-0002 | **Fail** |
| TC-0003 | Pass |

Recording a result is **not** a change of meaning, so it does not make any link suspect. Go back to **Document**: no ⚠ badges anywhere.

### Step 5.2: Impact analysis ("what depends on this?")

1. Click **STK-0001** to open its panel.
2. Click the **Impact** tab. Leave it on *Downstream: what depends on this item* and Hops *5*.

**You should see: AFFECTED DOWNSTREAM (7)**, each with its number of steps and the path:

| Steps | Item | Path |
| --- | --- | --- |
| 1 | SYS-0001 Detect vehicles ahead | STK-0001 → SYS-0001 |
| 1 | SYS-0003 Automatic braking | STK-0001 → SYS-0003 |
| 2 | SW-0001 Object tracking | STK-0001 → SYS-0001 → SW-0001 |
| 2 | SW-0002 Time-to-collision calculation | STK-0001 → SYS-0003 → SW-0002 |
| 2 | SW-0003 Brake request | STK-0001 → SYS-0003 → SW-0003 |
| 3 | TC-0001 Stationary target car at 50 km/h | STK-0001 → SYS-0003 → SW-0003 → TC-0001 |
| 3 | TC-0003 Time-to-collision unit test | STK-0001 → SYS-0003 → SW-0002 → TC-0003 |

![Impact analysis of STK-0001](worked-example-images/f-impact.png)

This is the list of everything you would have to re-check if the customer changed STK-0001.

Try the other way: open **TC-0002**, **Impact** tab, choose *Upstream: what this item depends on*. You should see SW-0004 (1 step), SYS-0004 (2 steps) and STK-0003 (3 steps).

### Step 5.3: Coverage, orphans and verification

Click **Traceability** in the sidebar. The **Coverage** tab follows the chain *Stakeholder Requirement → System Requirement → Software Requirement → Test Case*.

**You should see four summary cards:**

| Level | Count | Covered | Orphans | Tests |
| --- | --- | --- | --- | --- |
| Stakeholder Requirement | 3 | 3/3 (100%) | | 2 pass · 1 fail · 0 not run |
| System Requirement | 5 | 4/5 (80%) | 0 | 2 pass · 1 fail · 0 not run |
| Software Requirement | 5 | 3/5 (60%) | **1** | 2 pass · 1 fail · 0 not run |
| Test Case | 3 | | 0 | 2 pass · 1 fail · 0 not run |

And in the tables below them:

| Item | Coverage | Verification | Why |
| --- | --- | --- | --- |
| STK-0001 | Covered | Pass | its tests (TC-0001, TC-0003) passed |
| STK-0002 | Covered | Pass | |
| STK-0003 | Covered | **Fail** | TC-0002 failed, three levels below |
| SYS-0001 | Covered | No tests | SW-0001 has no test case yet |
| SYS-0004 | Covered | **Fail** | |
| SYS-0005 | **Not covered** | No tests | the deliberate gap: no software requirement below it |
| SW-0001 | Not covered | No tests | no test case verifies it |
| SW-0005 | **Not covered, Orphan** | No tests | the deliberate orphan: nothing above or below |

![Coverage per level, with the orphan SW-0005 and the failing chain to STK-0003](worked-example-images/g-coverage.png)

Tick **Only show gaps and suspect items** to turn this into a to-do list.

> **Good to know:** coverage follows the chain one level at a time. A test case that verifies a *system* requirement directly (skipping the software level) is counted as an orphan at the test level in this version, and its result does not roll up. That is why every test in this example verifies a software requirement.

**Fix the orphan (optional):** open **SW-0005**, Links tab, `satisfies` → `SYS-0002` (the warning events are what it records), **Link**. Back on Traceability, the software orphans drop to 0. If you do this, your link count in Part 6 is 16 instead of 15.

### Step 5.4: The matrix

Click the **Matrix** tab. It shows **System Requirement** rows against **Software Requirement** columns.

**You should see:** "4/5 rows and 4/5 columns have a link · 0 suspect" (5/5 columns if you fixed the orphan), with ● in these cells:

| | SW-0001 | SW-0002 | SW-0003 | SW-0004 | SW-0005 |
| --- | --- | --- | --- | --- | --- |
| SYS-0001 | ● | | | | |
| SYS-0002 | | ● | | | |
| SYS-0003 | | ● | ● | | |
| SYS-0004 | | | | ● | |
| SYS-0005 | | | | | |

The shaded (pink) headers are the ones with no link at all: **SYS-0005** and **SW-0005**. Those are exactly your two deliberate gaps.

![System against software requirements](worked-example-images/h-matrix.png)

Change the **Rows** and **Columns** drop-downs to look at other pairs, for example Software Requirement against Test Case.

---

## Part 6. Freeze version 1.0 (baseline)

You are about to send this specification to the brake supplier, so freeze it.

> **Check the IDs first.** The first baseline of a project also **publishes** it: from then on item IDs are frozen, nobody can change them, and a deleted ID is never given out again. Compare your IDs with the [quick reference](#quick-reference-all-the-data-in-one-place) at the bottom and fix any difference now (see [If an ID comes out different](#if-an-id-comes-out-different)).

1. Open the document (sidebar → *AEB Requirements Specification*) and click **Baselines** (top right).
2. Name: `v1.0`. Description: `First complete draft, sent to the brake supplier`.
3. Click **Create baseline**.
4. In the table, click **Verify** on the v1.0 row.

**You should see:** a row *v1.0* by `coca` with **Items 27**, **Links 15** and a fingerprint followed by **✓ intact**.

![The v1.0 baseline](worked-example-images/i-baseline.png)

Click **v1.0** to read the frozen document. It stays exactly like this forever, whatever happens to the live document.

---

## Part 7. Change a requirement and handle the suspect links

The supplier reports that the car can brake harder than you asked for. You decide to raise the minimum braking from 6 to 8 m/s².

### Step 7.1: Notice what will be affected (before you change it)

Open **SYS-0003** → **Links**. Upstream: it *satisfies* STK-0001. Downstream: it is *satisfied by* SW-0002 and SW-0003. Those three links are the ones that will need a check.

### Step 7.2: Make the change

1. Click the ← link at the top of the Baselines page (or the document in the sidebar) to get back to the document.
2. Hover over **SYS-0003 Automatic braking** and click **Edit**.
3. In the text, change `6 m/s²` to `8 m/s²`.
4. In **Change reason**, type `Brake supplier test results: 8 m/s² is achievable and stops the car sooner`.
5. Click **Save as v6**. (It is version 6 because the creation plus your four grid edits made versions 1 to 5.)

![Editing SYS-0003](worked-example-images/j-edit.png)

**You should see:** SYS-0003 now has an orange **⚠ 3 suspect** badge, and so do the items at the other end of its links: **STK-0001 ⚠ 1**, **SW-0002 ⚠ 1**, **SW-0003 ⚠ 1**. No other item has one.

![SYS-0003 and its neighbours with suspect badges](worked-example-images/k-suspect-doc.png)

The tool is saying: "SYS-0003 changed. Someone should confirm that these three links still make sense."

### Step 7.3: Review two of them from the item

1. Click the **⚠ 3 suspect** badge on SYS-0003. The panel opens on the Links tab with a yellow note and three yellow rows, each saying *⚠ Suspect: SYS-0003 changed (v5 → v6)*.

![The three suspect links of SYS-0003](worked-example-images/l-suspect-panel.png)

2. On the **SW-0002** row, click **Review**, type `Checked: the time-to-collision calculation does not depend on the braking strength. Still correct.` and click **Clear suspect**.
3. On the **SW-0003** row, click **Review**, type `Checked: the 100 ms brake request timing is still enough for 8 m/s². Still correct.` and click **Clear suspect**.

![Writing the reason for clearing a suspect link](worked-example-images/m-review.png)

**You should see:** the tab title changes to *Links (3) ⚠1* and only the STK-0001 row is still yellow.

### Step 7.4: Review the last one from the suspect list

1. Click **Traceability** in the sidebar, then the **Suspect links** tab.

**You should see:** one row: *SYS-0003 Automatic braking — satisfies — STK-0001 Avoid collisions with vehicles ahead — SYS-0003 v5 → v6*, with a **Review** button.

![The project-wide list of suspect links](worked-example-images/n-queue.png)

2. Click **Review**. The panel opens on **STK-0001** (the end that did *not* change, because that is the one you need to look at).
3. On the yellow **SYS-0003** row, click **Review**, type `Checked: stronger braking still serves the need to avoid collisions. Still correct.` and click **Clear suspect**.
4. Close the panel.

**You should see:** *No suspect links. Everything has been reviewed since the last change.*

---

## Part 8. Compare v1.0 with today

1. Open the document, click **Baselines**.
2. In the **Compare** row, leave *v1.0* **with** *Current document* and click **Show differences**.

**You should see:**

- Counters: **0 added · 0 removed · 1 changed · 0 moved · 26 unchanged · 3 link changes**.
- One row for **3.3.1 SYS-0003**: v5 on the left with **6** highlighted in red, v6 on the right with **8** highlighted in green, and **CHANGED** in the middle.
- Under **Links**, three lines saying the linked item versions changed (v5→v6) for SW-0002 → SYS-0003, SW-0003 → SYS-0003 and SYS-0003 → STK-0001.

![What changed since v1.0](worked-example-images/o-compare.png)

This is the page you would send the supplier with the message "only this changed since v1.0".

---

## Part 9. Check the audit log

Click **Audit log** in the sidebar, then **Verify chain**.

**You should see:** a green **Intact: … entries verified** (about 150 if you followed the steps exactly; more if you fixed typos along the way). The newest entries at the top tell the story of Part 7, from the bottom up:

| Action | Reason column |
| --- | --- |
| baseline.created | |
| artifact.updated (SYS-0003) | Brake supplier test results: 8 m/s² is achievable … |
| link.suspect_flagged × 3 | SYS-0003 changed (v6) |
| link.suspect_cleared × 3 | your three "Checked: …" sentences |

![The audit log, verified](worked-example-images/p-audit.png)

Click the **artifact.updated** row for SYS-0003 to see the requirement before and after the change.

---

## Part 10. Workflow, signatures, comments, reviews, baseline sets and evidence (Phase 3)

Everything below continues straight on from Part 9: same project, same SYS-0003, same v1.0 baseline. [Tutorial part 3](tutorial-phase3.md) covers each feature on its own; this part walks all of them through this one requirement, end to end, the same way Parts 1–9 did for the base features.

### Step 10.1: Try an illegal move, and see why it's refused

SYS-0003's item type (System Requirement) now defines a workflow: `Draft → In Review → Approved → Implemented / Draft / Deprecated → Verified`. SYS-0003 is currently **In Review** (you set that back in Step 3.3), with 3 links, none suspect (you cleared them in Part 7).

1. Open **SYS-0003** and look at the **Move to…** control near the top of the Details tab. The drop-down only lists `Approved` and `Draft` — not `Verified` or `Implemented` — because those aren't reachable directly from *In Review*.
2. Pick **Approved**. Because Approved has an entry rule requiring a signature, the button reads **Move to Approved & sign** instead of a plain **Move to Approved**.

> **If the drop-down lists every status and the button just says _Move to Approved_:** your AEB project was created before Phase 3, so its item types had no workflow yet. Pull the latest code and restart the API (`pnpm demo:api`); on start-up it gives older projects' built-in requirement and test-case types the default workflow once (you'll see an *item_type.updated* row by *System* in the Audit log). Then reload the page.

**You should see:** the button is there and enabled — SYS-0003 already satisfies the other two guards (non-empty text, no suspect links). If you want to see a guard actually block a move, try it on **SW-0005** (orphan, no links, but no suspect-link rule on Software Requirement either) or temporarily blank out an item's text first; either way the error names exactly which rule failed (empty text, suspect links, or a missing/wrong signature), and nothing is half-applied.

### Step 10.2: Get a reviewer in place

Review packages and later steps need a second person. If you haven't already (Part 10 of the main tutorial), add one now:

1. **Members** in the sidebar → type `dana` → role **reviewer** → **Add**.

### Step 10.3: Discuss SYS-0003 before signing it

1. Open **SYS-0003** → the new **Comments** tab.
2. Write: `Brake supplier confirmed 8 m/s² deceleration is achievable — ready for approval.` and post it.
3. Sign in as `dana` in a private/incognito window, open the same item, and reply with a comment of her own, e.g. `Looks right to me.`
4. Back as `coca`, press **Resolve** on the thread once you're both satisfied.

**You should see:** both comments, oldest first, each with its author and timestamp; resolving greys the thread out but keeps it visible (nothing is ever deleted or edited here — only resolved, reopened, or removed with a reason).

### Step 10.4: Sign SYS-0003 into Approved

1. Still on SYS-0003, press **Move to Approved & sign**.
2. You're asked to re-authenticate — this re-checks that your sign-in is still valid and gets you a one-time token behind the scenes; just confirm it.
3. Meaning is pre-filled to **Approved**. Add a comment if you like (e.g. `Supplier data attached.`) and press **Sign**.

**You should see:** SYS-0003's status is now **Approved** (🔒 — only an admin can change it further), and its **Evidence** tab (next to Comments) now has a **Signatures** section showing your name, the *Approved* meaning, a UTC timestamp, and a hash tying the signature to this exact version.

### Step 10.5: Attach an evidence link

Point SYS-0003 at the (fictional) brake-supplier test report instead of uploading it.

1. Optional, once per project: **Settings** in the sidebar (admins only) → **Evidence folder** → pick *Google Drive*, paste a folder URL such as `https://drive.google.com/drive/folders/AEB-evidence`, and **Save**.
2. On SYS-0003's **Evidence** tab, add a link: URL `https://drive.google.com/drive/folders/AEB-evidence/brake-test-report.pdf`, label `Brake supplier test report`, doc type `Test Report`.

**You should see:** the link listed with a badge saying it's **inside the configured folder** (because its URL starts with the folder URL you set in step 1). A link to somewhere else, e.g. `https://example.com/report.pdf`, would show **outside the configured folder** instead — the app only compares URLs, it doesn't log into Drive or browse it.

### Step 10.6: Freeze v1.0 into a signable baseline set

The AEB document already has the **v1.0** baseline from Part 6. A baseline set lets you sign off a configuration of one or more documents together, which matters once a project has more than one specification.

1. **Reviews & baseline sets** in the sidebar → **Baseline sets** → name it `AEB release 1.0` → pick the AEB document's `v1.0` baseline → **Create**.
2. Open the set and press **Sign** (meaning *Approved*, same re-authenticate-then-sign flow as Step 10.4).

**You should see:** the set lists its one member (the AEB document at v1.0) and, after signing, a signature bound to a hash of that exact membership — add or remove a document and you'd need a new set, since membership is fixed at creation.

### Step 10.7: Run the AEB spec through a review package

1. Still on **Reviews & baseline sets**, under **Review packages**: name it `AEB v1.0 review`, tick the AEB document, tick `dana` as the reviewer, **Create**.
2. Sign in as `dana`, open the package, and press **Approve & sign** (meaning *Reviewed* — same re-authenticate step).
3. Back as `coca`, open the package: dana is no longer pending, so press **Close**.

**You should see:** the package's status is **closed**, with dana's *Reviewed* signature attached and timestamped.

### Step 10.8: Save a query instead of retyping it

1. **All artifacts** → the **Saved view** bar → **+ New saved view**.
2. Name it `Approved safety-relevant`, query `status = "Approved" AND attr.safety_relevant = true`, visibility **Whole project** (so dana sees it too).
3. Save, then pick it from the drop-down.

**You should see:** just SYS-0003 (so far the only Approved, safety-relevant item). Try `itemType IN ("SystemReq", "SoftwareReq") AND NOT suspect` for a broader one.

## What to try next

- **Change a status only:** in the grid, set SW-0001 to *In Review*. No suspect badge appears, because a status is not a change of meaning.
- **Change an attribute that does count:** set SW-0003's ASIL from D to C. Its two links (to SYS-0003 and TC-0001) turn suspect.
- **Close a gap:** add a test case `TC-0004 Object tracking accuracy` under *Verification*, link it `verifies` → `SW-0001`, set its Result to *Not Run*, and watch SW-0001 and SYS-0001 lose their *No tests* label on the Coverage page.
- **Make a second baseline** `v1.1` and compare v1.0 with v1.1.
- **Invite a reviewer:** sign in as `dana` in a private browser window, add her as *reviewer* under **Members**, and look at the document through her eyes (section 10 of the main tutorial).

## Quick reference: all the data in one place

### Items

| ID | Type | Section | Title | Status | Priority | Attributes |
| --- | --- | --- | --- | --- | --- | --- |
| HDG-0001 | Heading | 1 | Introduction | Active | | |
| INF-0001 | Information | 1.1 | Purpose | Active | | |
| HDG-0002 | Heading | 2 | Stakeholder needs | Active | | |
| STK-0001 | Stakeholder Req. | 2.1 | Avoid collisions with vehicles ahead | Approved | critical | Source: Driver clinic, March 2026 |
| STK-0002 | Stakeholder Req. | 2.2 | Warning before automatic braking | Approved | high | Source: Driver clinic, March 2026 |
| STK-0003 | Stakeholder Req. | 2.3 | Driver stays in control | Approved | high | Source: Product owner |
| HDG-0003 | Heading | 3 | System requirements | Active | | |
| HDG-0004 | Heading | 3.1 | Detection | Active | | |
| SYS-0001 | System Req. | 3.1.1 | Detect vehicles ahead | In Review | high | Test, safety relevant |
| HDG-0005 | Heading | 3.2 | Warning | Active | | |
| SYS-0002 | System Req. | 3.2.1 | Collision warning | In Review | high | Test, safety relevant |
| HDG-0006 | Heading | 3.3 | Braking | Active | | |
| SYS-0003 | System Req. | 3.3.1 | Automatic braking | In Review | critical | Test, safety relevant |
| SYS-0004 | System Req. | 3.3.2 | Driver override | In Review | high | Test, safety relevant |
| SYS-0005 | System Req. | 3.3.3 | Limit unnecessary braking | In Review | high | Analysis, safety relevant |
| HDG-0007 | Heading | 4 | Software requirements | Active | | |
| SW-0001 | Software Req. | 4.1 | Object tracking | Draft | high | Test, ASIL B |
| SW-0002 | Software Req. | 4.2 | Time-to-collision calculation | Draft | high | Test, ASIL C |
| SW-0003 | Software Req. | 4.3 | Brake request | Draft | critical | Test, ASIL D |
| SW-0004 | Software Req. | 4.4 | Accelerator override | Draft | high | Test, ASIL B |
| SW-0005 | Software Req. | 4.5 | Event recording | Draft | low | Inspection, ASIL QM |
| HDG-0008 | Heading | 5 | Verification | Active | | |
| TC-0001 | Test Case | 5.1 | Stationary target car at 50 km/h | Draft | high | System level, Result Pass |
| TC-0002 | Test Case | 5.2 | Driver override with accelerator | Draft | high | System level, Result Fail |
| TC-0003 | Test Case | 5.3 | Time-to-collision unit test | Draft | medium | Unit level, Result Pass |
| HDG-0009 | Heading | 6 | Risks | Active | | |
| RSK-0001 | Risk | 6.1 | Phantom braking under a bridge | Identified | high | Severity 4, Probability 2 |

### Trace tree (who satisfies whom)

```
STK-0001 Avoid collisions with vehicles ahead
├── SYS-0001 Detect vehicles ahead
│   └── SW-0001 Object tracking                      (no test yet)
└── SYS-0003 Automatic braking
    ├── SW-0002 Time-to-collision calculation
    │   ├── TC-0001 Stationary target car   ✔ Pass
    │   └── TC-0003 TTC unit test           ✔ Pass
    └── SW-0003 Brake request
        └── TC-0001 Stationary target car   ✔ Pass
STK-0002 Warning before automatic braking
└── SYS-0002 Collision warning
    └── SW-0002 Time-to-collision calculation (see above)
STK-0003 Driver stays in control
├── SYS-0004 Driver override
│   └── SW-0004 Accelerator override
│       └── TC-0002 Driver override test    ✘ Fail
└── SYS-0005 Limit unnecessary braking               (not covered: gap)
    └── mitigates RSK-0001 Phantom braking under a bridge
SW-0005 Event recording                              (orphan: no parent)
```
