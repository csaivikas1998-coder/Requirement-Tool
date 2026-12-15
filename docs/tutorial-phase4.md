# Tutorial part 4: ReqIF, Word and Excel, test runs, integrations and variants

This continues parts 1 to 3. Use a project that has a document with a few requirements and a test case or two.

## Getting the new version

Stop both Terminal windows (Ctrl+C), then in the `Requirement-Tool` folder run:

```bash
git pull
pnpm install
```

Start `pnpm demo:api` and `pnpm demo:web` again. The server upgrades your database when it starts (migrations `0005` and `0006`). Nothing you already wrote changes.

## 1. Export a document to ReqIF, Word or Excel

Open a document and click **Export**. Pick a format:

- **ReqIF 1.2 (.reqif)**: the standard exchange format for DOORS, Polarion, Jama, Codebeamer and similar tools. It contains every item, the document's hierarchy and the links.
- **ReqIF archive (.reqifz)**: the same, zipped, with any embedded files.
- **Word (.docx)**: headings become Word headings, and each requirement becomes a paragraph that starts with `[SYS-0001]`, followed by its text and a grey line with its status and attributes. You can choose your own `.docx` as a **template**. Its styles, headers, footers and page setup are kept, and its body is replaced.
- **Excel (.xlsx)**: one row per item with the columns ID, Level, Type, Title, Text, Status, Priority and one column per attribute.

Exporting the same document twice gives byte-identical files, so a diff of two exports shows only real changes.

## 2. Edit outside, import back

Edit the exported file somewhere else: change a title in Excel, reword a paragraph in Word, or send the ReqIF to a supplier and receive it back. Then click **Import** on the document and choose the file.

1. Click **Preview changes** first. You see what would be created, updated, placed or moved. Nothing changes yet.
2. Click **Import** to apply it.

The rules an import follows:

- **Items are matched by ID, never duplicated.** Matching uses the `[SYS-0001]` in Word, the ID column in Excel, and in ReqIF the identifier the item was exported with (or the other tool's own identifier, remembered from its first import).
- **New rows or paragraphs without an ID become new items**, placed where they are in the file.
- **Nothing is deleted.** Items that are in the document but not in the file are listed as "not in the file" and kept.
- **Status is never changed by an import.** Status changes go through the workflow and its signatures. A different status in the file shows as a warning.
- **All or nothing.** If any item has an error (for example the same ID twice), nothing changes and the report lists the problems.
- **Nothing is lost.** Values from another tool that this project has no field for (for example an `ASIL` attribute from DOORS) are kept with the item and written back out on the next export.

To make a **new** document from a file, use **Import from ReqIF, Word or Excel…** in the left sidebar. Word files from elsewhere work too: Heading 1 to 9 build the tree, paragraphs styled *Requirement* (or starting with `[ID]`) become requirements, and other text becomes Information items. Under **Options** you can map the other tool's type names to your item types, for example `{"Requirement": "SystemReq"}`.

## 3. Test runs (verification and validation)

Open **Test runs** in the sidebar and click **+ New test run**. Give it a name and choose what it covers: every test case in a document, specific test case IDs, or both.

In the run, record a result per test case with **P** (Pass), **F** (Fail), **B** (Blocked) or **–** (Not Run), with optional notes.

- Each result is pinned to the exact version of the test case that was executed. If someone edits the test case later, the result shows **⚠ out of date**.
- Results are never edited or deleted. Running a test again adds a newer result, and the history stays visible (click the row).
- **Close run** freezes the run.
- **Traceability → Coverage** now uses the latest result, and a requirement's side panel has a **Tests** tab showing the tests linked to it and how they went.

**From CI:** click **Upload JUnit results** and choose the XML report your test runner produced. Each test is matched to a test case by an ID in its name (`test_TC_0012_latency` or `TC-0012 brake latency`). A pipeline can post the same file itself (see the next section).

## 4. Integrations (project admins)

Open **Integrations** in the sidebar.

- **API tokens.** Create one per pipeline or script and pick its role. The secret is shown once. Send it as `Authorization: Bearer rmpat_…`. For example, from CI:

  ```bash
  curl -X POST "$RM_URL/api/v1/projects/AEB/test-runs/import/junit?name=nightly&close=true" \
    -H "Authorization: Bearer $RM_TOKEN" -H "Content-Type: application/xml" \
    --data-binary @build/test-results.xml
  ```

- **Webhooks.** Every audited change (artifact updated, baseline created, test run closed and so on) is sent as JSON to your URL. Each request is signed with the secret in the `X-RM-Signature-256` header. Use **ping** to test it.
- **Git.** Enter the repository URL and click **Set up**. Copy the webhook URL and the secret into GitHub (Settings → Webhooks, content type JSON, push and pull request events) or GitLab. A commit such as "Shorten brake delay, SYS-0042" then appears in SYS-0042's **Code & CI** tab. You can also add links there by hand.
- **OSLC.** OSLC RM tools can discover the requirements at `/oslc/rootservices`, using an API token to sign in.

## 5. Variants: one specification, several products

Open **Features & variants**.

1. **Build the feature model.** Add features with a short key and a name, for example `Sensor` (mandatory), `Radar` and `Camera` under it (alternative, so exactly one), and `ACC` (optional).
2. **Define variants.** A variant is a named set of features, for example *Basic* = Camera, and *Premium* = Radar + ACC. Mandatory features and parents are added for you. An impossible combination (both Radar and Camera) is refused with the reason.
3. **Say which items belong to which variants.** In an item's side panel, **Details → Variants → edit**, enter a rule such as `ACC`, `Radar OR Camera` or `ACC AND NOT Trailer`. An item with no rule is in every variant. The rule is versioned with the item, but it doesn't change the content hash, so it doesn't make links suspect.
4. **Look at one variant.** On the document, choose the variant in the **Variant** drop-down. You see a read-only, renumbered view of what that variant includes. Leaving out a heading leaves out its whole section.
5. **Export or baseline one variant.** Export has a **Variant** choice. A baseline taken for a variant stores the feature selection as it was at that moment.

## 6. Branching for reuse

On a document, click **Branch**. Name the new document and choose to copy every item or only what one variant includes.

- The copies get new IDs, keep their links, and start in the first workflow status. An approval of the original is not an approval of the copy.
- On the branch, **Compare with origin** lists each item as *Same as origin*, *Changed here*, *Origin changed* or *Changed on both sides*.
- Tick items marked *Origin changed* and click **Pull changes from origin** to bring them up to date. Items changed on both sides are never overwritten, so you merge those by hand.

## Cheat sheet

| I want to… | Where |
| --- | --- |
| Send a spec to a supplier | Document → Export → ReqIF |
| Review in Word, then bring the edits back | Export → Word, edit, then Import → Preview → Import |
| Bulk-edit titles or attributes | Export → Excel, edit, then Import |
| Record test results | Test runs → New test run, then P / F / B |
| Feed CI results in | Integrations → API token, then post JUnit XML |
| See tests for a requirement | Side panel → Tests |
| Link commits to requirements | Integrations → Git |
| Make product variants | Features & variants, then a rule on each item |
| Start a product-specific copy | Document → Branch |
